#!/usr/bin/env python3
"""Qwen Image worker v8. Durable generation, variations and native reference edits."""
import base64
import concurrent.futures
import json
import math
import gc
import os
import sys
from pathlib import Path
import re
import secrets
import threading
import time
import uuid
import struct
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

ROOT = Path(os.environ.get('QWEN_DATA_DIR', Path(__file__).resolve().parent)).resolve()
MODEL_ID = 'qwen-image-2.1-mlx'
ACTIVE = {'queued', 'loading', 'running', 'saving', 'cancelling'}
TURBO_FAMILY = 'qwen-image-2.1-turbo'


def model_family():
    """当前进程使用的模型族；validate 与 load_engine 共用同一份判据。"""
    return os.environ.get('QWEN_MODEL_FAMILY', TURBO_FAMILY)


def is_turbo_family():
    """是否走 Turbo 蒸馏权重。Turbo 是 cfg1 权重，guidance 必须为 1、不能传负向词。"""
    return model_family().startswith(TURBO_FAMILY)


def reference_edit_support(model):
    """Inspect the API and checkpoint without constructing a model or downloading weights."""
    try:
        import inspect
        from importlib.metadata import version
        from mflux.models.qwen21.variants.edit.qwen_image_21_edit import QwenImage21Edit
        if not {'image_paths', 'strength', 'use_kv_cache', 'use_step_cache'} <= set(inspect.signature(QwenImage21Edit.generate_image).parameters):
            raise ValueError('请升级 MFLUX，当前原生编辑 API 不完整')
        root = Path(model)
        for component in ('text_encoder', 'transformer', 'vae'):
            if not (root/component/'config.json').is_file():
                raise ValueError('原生编辑需要完整组件配置；请选择完整 Qwen Image 2.1 模型')
        if not (root/'processor').is_dir(): raise ValueError('原生编辑缺少 processor 目录')
        visual = False
        for path in (root/'text_encoder').glob('*.safetensors'):
            with path.open('rb') as f:
                length = struct.unpack('<Q', f.read(8))[0]
                if not 0 < length <= 64*1024*1024: raise ValueError('编码器权重头无效')
                header = json.loads(f.read(length))
            visual = visual or any(key.startswith(('model.visual.', 'visual.')) for key in header)
        if not visual: raise ValueError('模型缺少视觉编码器；纯文本导出不能用于原生编辑，请使用完整原始模型或 QwenImage21Edit 导出')
        return dict(supported=True, mflux_version=version('mflux'), verification='on_generation')
    except Exception as exc:
        return dict(supported=False, reason=str(exc))


def atomic_json(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    temp = path.with_name(path.name + '.' + uuid.uuid4().hex + '.tmp')
    with temp.open('w') as f:
        json.dump(value, f, ensure_ascii=False, indent=2)
        f.flush()
        os.fsync(f.fileno())
    os.replace(temp, path)


def validate(data):
    if not isinstance(data, dict): raise ValueError('请求格式错误')
    prompt = data.get('prompt', '')
    if not isinstance(prompt, str) or not prompt.strip() or len(prompt) > 16000: raise ValueError('提示词需为1–16000个字符')
    # 默认与面板、SKILL 文档一致：3:4 中档 896x1216（均为 32 的倍数，edit 也能直接用）
    width, height = data.get('width', 896), data.get('height', 1216)
    if any(type(v) is not int or not 256 <= v <= 4096 or v % 16 for v in [width, height]): raise ValueError('尺寸应为256–4096之间的16倍数')
    steps, seed = data.get('steps', 8), data.get('seed')
    if type(steps) is not int or not 1 <= steps <= 60: raise ValueError('步数应为1–60')
    if seed is not None and (type(seed) is not int or not 0 <= seed < 2**32): raise ValueError('种子应为0–4294967295')

    # --- 反向提示词 ---------------------------------------------------------
    # mflux 只在 guidance > 1.0 时才会计算真 CFG 的负向分支
    # (qwen_image_21.py: do_true_cfg = config.guidance > 1.0 and bool(negative_prompt))。
    # 基础权重的文生图因此可以在 guidance 留在 1.0 时自动抬到 2.5 让负向词生效。
    # 但 Turbo 是 cfg1 蒸馏权重，qwen_image_21.py 会先调
    # Qwen21TurboScheduler.check_generate，guidance != 1 直接抛
    # "Qwen-Image-2.1-Turbo runs without CFG"。所以 Turbo 下负向词和 >1 的
    # guidance 都是必错路径：在这里就拒绝并说清改法，不要等到采样前才炸。
    negative = data.get('negative_prompt')
    if negative is not None:
        if not isinstance(negative, str) or len(negative) > 8000: raise ValueError('反向提示词需为0–8000个字符')
        negative = negative.strip() or None

    guidance = data.get('guidance', 1.0)
    if type(guidance) not in (int, float) or isinstance(guidance, bool) or not 1.0 <= guidance <= 10.0:
        raise ValueError('引导强度应为1.0–10.0')
    guidance = float(guidance)

    turbo = is_turbo_family()
    guidance_auto_raised = False
    if turbo:
        if negative:
            raise ValueError(
                '本机 Turbo 权重不参与 CFG，不能传反向提示词'
                '（Qwen-Image-2.1-Turbo runs without CFG）。'
                '请把想避免的元素改写成正面描述后去掉 negative_prompt；'
                '需要负向词与真实 CFG 请切到基础权重（QWEN_MODEL_FAMILY=qwen-image-2.1）。'
            )
        if guidance != 1.0:
            raise ValueError(
                f'本机 Turbo 权重固定 guidance=1，收到 {guidance}'
                '（Qwen-Image-2.1-Turbo runs without CFG）。'
                '请去掉 guidance 或设为 1；需要 CFG 请切到基础权重（QWEN_MODEL_FAMILY=qwen-image-2.1）。'
            )
    elif negative and guidance <= 1.0:
        guidance = 2.5
        guidance_auto_raised = True

    scheduler = data.get('scheduler', 'linear')
    if scheduler not in ('linear', 'flow_match_euler_discrete', 'seedvr2_euler'):
        raise ValueError('调度器仅支持 linear / flow_match_euler_discrete / seedvr2_euler')

    # 文本编码器档位：full = 完整 Qwen3-VL-8B（中文、画面文字、定稿必须用）；
    # small = Qwen3.5-0.8B + 158M text-fusion（省内存/更快，但仅英文可靠、数字会错）。
    # auto 保留给环境变量 QWEN_SMALL_TEXT_ENCODER 的旧用法；换档要重载引擎。
    text_encoder = data.get('text_encoder', 'full')
    if text_encoder not in ('auto', 'full', 'small'):
        raise ValueError('文本编码器仅支持 auto / full / small')

    params = dict(prompt=prompt.strip(), width=width, height=height, steps=steps, seed=seed,
                  negative_prompt=negative, guidance=guidance, scheduler=scheduler, text_encoder=text_encoder)
    if guidance_auto_raised: params['guidance_auto_raised'] = True
    mode = data.get('reference_mode', 'variation')
    if mode not in ('variation', 'edit'): raise ValueError('参考图模式无效')
    source = data.get('source_image_id')
    source_ids = data.get('source_image_ids')
    # 多图编辑：source_image_ids 优先，2–8 张，每张都要是合法图库 ID
    if isinstance(source_ids, list) and source_ids:
        if not 2 <= len(source_ids) <= 8:
            # 报错直接给解法，单张不该被误判成"凑不够数量"
            raise ValueError('只有 1 张参考图时改用 source_image_id（单数）+ reference_mode=edit，不要塞进 source_image_ids 数组'
                             if len(source_ids) == 1 else
                             'source_image_ids 需要 2–8 张图片；只有 1 张时改用 source_image_id（单数）+ reference_mode=edit')
        if any(not isinstance(s, str) or not re.fullmatch('[a-f0-9]{32}', s) for s in source_ids):
            raise ValueError('参考图片ID无效')
        if len(set(source_ids)) != len(source_ids): raise ValueError('参考图片不能重复')
        source = source_ids[0]
        params.update(source_image_ids=source_ids, source_image_id=source)
    if source is not None:
        if not isinstance(source, str) or not re.fullmatch('[a-f0-9]{32}', source): raise ValueError('参考图片ID无效')
        strength = data.get('change_strength', .45)
        if type(strength) not in (int, float) or not .05 <= strength <= .95: raise ValueError('变化幅度应为0.05–0.95')
        if steps < 2: raise ValueError('图生图至少需要2步')
        params.setdefault('source_image_id', source)
        if mode == 'edit':
            if 'change_strength' in data or data.get('mask_image_id') or data.get('controlnet_image_id'):
                raise ValueError('原生参考编辑不能叠加变化幅度、蒙版或结构控制')
            if scheduler != 'linear' or width % 32 or height % 32:
                raise ValueError('原生参考编辑需要 linear 与32倍数尺寸')
            params['reference_mode'] = 'edit'
        else: params['change_strength'] = strength
    elif 'change_strength' in data:
        raise ValueError('变化幅度需要配合参考图片')
    elif mode == 'edit': raise ValueError('原生参考编辑需要参考图片')
    paths, scales = data.get('lora_paths'), data.get('lora_scales')
    if paths is not None:
        if not isinstance(paths, list) or not 1 <= len(paths) <= 8 or any(not isinstance(p, str) or not Path(p).is_absolute() or Path(p).suffix != '.safetensors' for p in paths):
            raise ValueError('LoRA 需为1–8个绝对路径的 .safetensors 文件')
        if scales is None: scales = [1.0] * len(paths)
        if not isinstance(scales, list) or len(scales) != len(paths) or any(type(v) not in (int, float) or not math.isfinite(v) or not 0 <= v <= 2 for v in scales):
            raise ValueError('LoRA 权重需与文件数量一致，范围0–2')
        params.update(lora_paths=paths, lora_scales=[float(v) for v in scales])
    elif scales is not None: raise ValueError('LoRA 权重需要配合 LoRA 文件')
    if 'lora_names' in data:
        names = data['lora_names']
        if not paths or not isinstance(names, list) or len(names) != len(paths) or any(not isinstance(n, str) or len(n) > 180 for n in names): raise ValueError('LoRA 文件名记录无效')
        params['lora_names'] = names
    for key in ('controlnet_image_id', 'mask_image_id'):
        if key in data:
            if not isinstance(data[key], str) or not re.fullmatch('[a-f0-9]{32}', data[key]): raise ValueError('控制图或蒙版ID无效')
            params[key] = data[key]
    if 'controlnet_image_id' in params:
        strength = data.get('controlnet_strength', 1.0)
        if type(strength) not in (int, float) or not math.isfinite(strength) or not 0 <= strength <= 1: raise ValueError('控制强度应为0–1')
        params['controlnet_strength'] = float(strength)
    elif 'controlnet_strength' in data: raise ValueError('控制强度需要配合控制图')
    if params.get('mask_image_id') and not source: raise ValueError('蒙版需要配合参考图片')
    controlled = params.get('controlnet_image_id') or params.get('mask_image_id')
    if controlled:
        if scheduler != 'linear': raise ValueError('ControlNet 与蒙版当前仅支持默认 linear 调度器')
        if source and not params.get('mask_image_id'): raise ValueError('控制图与参考图片同时使用时需提供蒙版，不会忽略参考图')
        if 'change_strength' in data: raise ValueError('蒙版重绘不使用变化幅度，请移除 change_strength')
        if source: params.pop('change_strength', None)
    return params


class Cancelled(Exception): pass


# 单进程只用一个 worker 线程：本机 24GB 统一内存装不下两个任务，并发会互抢内存卡在早期步数。
# 队列容量单独放开到 100，提交进来后按顺序逐个跑完。
MAX_QUEUE = 100


class JobQueue:
    def __init__(self, root, runner):
        self.root, self.runner = Path(root).resolve(), runner
        self.lock = threading.RLock()
        self.pool = concurrent.futures.ThreadPoolExecutor(max_workers=1)
        self.jobs, self.events, self.futures = {}, {}, {}
        self.pending = 0
        self.closing = False
        self.loaded = False
        self.last_finished = time.monotonic()
        self.current = None
        # Interrupted work is explicit, never silently shown as still generating.
        for path in (self.root / 'images').glob('*/job.json'):
            try:
                record = json.loads(path.read_text())
                if not re.fullmatch('[a-f0-9]{32}', record.get('id', '')): continue
                if record.get('status') in ACTIVE or record.get('status') == 'running':
                    record.update(status='failed', error='上次服务中断，请重新生成')
                    atomic_json(path, record)
                self.jobs[record['id']] = record
            except (OSError, ValueError): continue

    def write(self, job):
        atomic_json(self.root / 'images' / job['id'] / 'job.json', job)

    def submit(self, data):
        params = validate(data)
        job_id = data.get('id', uuid.uuid4().hex)
        if not isinstance(job_id, str) or not re.fullmatch('[a-f0-9]{32}', job_id): raise ValueError('任务ID无效')
        with self.lock:
            if job_id in self.jobs:
                job = self.jobs[job_id]
                request = job.get('request', {k: job.get(k) for k in params})
                if request != params: raise ValueError('任务ID已被其他参数使用')
                return dict(job)
            if self.closing or self.pending >= MAX_QUEUE: raise RuntimeError(f'队列已满（上限 {MAX_QUEUE} 个）或服务正在退出，请稍后重试')
            if params.get('lora_paths'):
                try: setting = json.loads((self.root/'state/runtime-config.json').read_text())
                except (OSError, ValueError): setting = {}
                lora_roots = [Path(setting.get('lora_directory') or self.root/'loras').resolve(), (self.root/'loras').resolve(), (self.root/'assets/loras').resolve()]
                for filename in params['lora_paths']:
                    path = Path(filename).resolve()
                    if not any(path.is_relative_to(root) for root in lora_roots) or not path.is_file(): raise ValueError('请选择插件管理的 LoRA 或设置文件夹内的权重')
            inputs = {}

            def read_source(img_id):
                """读取一张图库/生成图的 PNG 字节，校验路径、完成状态与大小。"""
                folder = self.root/'images'/img_id
                path = folder/'image.png'
                if path.resolve() != path: raise ValueError('参考图片路径无效')
                if not path.is_file():
                    folder = self.root/'assets/images'/img_id
                    path = folder/'image.png'
                    if path.resolve() != path: raise ValueError('参考图片路径无效')
                    asset = json.loads((folder/'asset.json').read_text())
                    if asset.get('id') != img_id or asset.get('kind') not in ('source','control','mask'): raise ValueError('输入图片记录无效')
                else:
                    source_job = json.loads((folder/'job.json').read_text())
                    if source_job.get('status') != 'complete': raise ValueError('参考图片尚未生成完成')
                if path.stat().st_size > 64*1024*1024: raise ValueError('参考图片过大')
                pixels = path.read_bytes()
                if not pixels.startswith(b'\x89PNG\r\n\x1a\n'): raise ValueError('参考图片不是PNG')
                return pixels

            # 多图编辑：source_image_ids[0] 作 reference，其余存 reference_1..N
            multi = params.get('source_image_ids') or []
            for index, img_id in enumerate(multi):
                name = 'reference' if index == 0 else f'reference_{index}'
                inputs[name] = read_source(img_id)
            for key, name in (('source_image_id', 'reference'), ('controlnet_image_id', 'control'), ('mask_image_id', 'mask')):
                if name in inputs: continue
                if not params.get(key): continue
                inputs[name] = read_source(params[key])
            # Snapshot all image inputs before the durable admission receipt.
            for name, pixels in inputs.items():
                folder = self.root/'images'/job_id
                folder.mkdir(parents=True, exist_ok=True)
                reference = folder/(name+'.pending.png')
                with reference.open('wb') as f:
                    f.write(pixels); f.flush(); os.fsync(f.fileno())
                os.replace(reference, folder/(name+'.png'))
            job = dict(id=job_id, status='queued', model=MODEL_ID, started_at=time.time(), **params)
            job['sampling_steps'] = params['steps'] - max(1, int(params['steps'] * (1-params['change_strength']))) if 'change_strength' in params else params['steps']
            job['request'] = dict(params)
            job['seed'] = params['seed'] if params['seed'] is not None else secrets.randbelow(2**32)
            job.update(step=0, phase='queued', worker_pid=os.getpid())
            self.write(job)  # Admission receipt is durable before HTTP 202.
            self.jobs[job_id] = job
            self.events[job_id] = threading.Event()
            self.pending += 1
            self.futures[job_id] = self.pool.submit(self.run, job_id)
            return dict(job)

    def progress(self, job_id, phase, step=0):
        with self.lock:
            job = self.jobs[job_id]
            if self.events[job_id].is_set(): raise Cancelled()
            job.update(status=phase, phase=phase, step=step)
            self.write(job)

    def run(self, job_id):
        start = time.monotonic()
        with self.lock:
            self.current = job_id
            job = self.jobs[job_id]
            event = self.events[job_id]
        try:
            if event.is_set(): raise Cancelled()
            output = self.root / 'images' / job_id / 'image.png'
            result = self.runner(job, output, lambda phase, step=0: self.progress(job_id, phase, step), event)
            with self.lock:
                # Once the output is committed, completion wins over a late cancellation.
                job.update(status='complete', phase='complete', step=job.get('sampling_steps',job['steps']), output=str(output), elapsed_seconds=round(time.monotonic()-start, 2), **(result or {}))
        except Cancelled:
            with self.lock: job.update(status='cancelled', phase='cancelled')
        except Exception as exc:
            with self.lock: job.update(status='failed', phase='failed', error=str(exc))
        finally:
            with self.lock:
                self.write(job)
                self.pending -= 1
                self.current = None
                self.last_finished = time.monotonic()
                self.events.pop(job_id, None)
                self.futures.pop(job_id, None)

    def cancel(self, job_id):
        with self.lock:
            if job_id not in self.jobs: raise ValueError('任务不存在')
            job = self.jobs[job_id]
            if job['status'] in ACTIVE:
                self.events[job_id].set()
                job.update(status='cancelling', phase='cancelling')
                self.write(job)
            return dict(job)

    def idle_seconds(self):
        try:
            value = json.loads((self.root/'state/runtime-config.json').read_text())['idle_seconds']
            if type(value) not in (int, float) or not 6 <= value <= 86400: raise ValueError()
            return float(value)
        except (OSError, ValueError, KeyError, TypeError): return 600.0

    def health(self):
        with self.lock:
            current = self.jobs.get(self.current, {})
            return dict(status='ok', version=8, runtime=dict(pythonPath=sys.executable, modelPath=os.environ.get('QWEN_MODEL_PATH', str(self.root/'models/qwen-image-2.1')), hfHome=os.environ.get('HF_HOME', '')),  pid=os.getpid(), loaded=self.loaded, busy=self.pending > 0,
                pending=self.pending, closing=self.closing, current_id=self.current, phase=current.get('phase','idle'),
                step=current.get('step',0), steps=current.get('steps',8), idle_seconds=self.idle_seconds(),
                idle_remaining_seconds=None if self.pending else max(0, round(self.idle_seconds()-(time.monotonic()-self.last_finished))))

    def stop_if_idle(self):
        with self.lock:
            if self.pending: return False
            self.closing = True
            return True


QWEN = None
ENGINE_KEY = None
QUEUE = None

def text_encoder_mode(job):
    """这台机器要加载哪一档文本编码器。

    **edit 与结构控制强制 full**：这是实测结论，不是保守选择。small 档在原生
    参考编辑下身份与细节明显劣化，多图参考尤其明显。不要放开这个限制。
    """
    if job.get('reference_mode') == 'edit': return 'full'
    if job.get('controlnet_image_id') or job.get('mask_image_id'): return 'full'
    mode = job.get('text_encoder', 'full')
    if mode in ('full', 'small'): return mode
    return 'small' if os.environ.get('QWEN_SMALL_TEXT_ENCODER', '0') != '0' else 'full'

def engine_key(job):
    paths = job.get('lora_paths', [])
    stamps = [(p, Path(p).stat().st_size, Path(p).stat().st_mtime_ns) for p in paths]
    variant = 'control' if job.get('controlnet_image_id') or job.get('mask_image_id') else job.get('reference_mode', 'variation')
    return (variant, tuple(stamps), tuple(job.get('lora_scales', [])), text_encoder_mode(job))

def load_engine(job):
    from mflux.models.common.resolution.config_resolution import ConfigResolution
    model = Path(os.environ.get('QWEN_MODEL_PATH', str(ROOT/'models/qwen-image-2.1')))
    kwargs = dict(model_path=str(model))
    # QWEN_QUANTIZE=0 关闭量化走 bf16；默认 8bit，24GB 统一内存设备必须量化
    _quantize = os.environ.get('QWEN_QUANTIZE', '8')
    if _quantize and _quantize != '0':
        kwargs['quantize'] = int(_quantize)
    # small_text_encoder 不加载 17.5GB 的 Qwen3-VL-8B，改用 Qwen3.5-0.8B + text-fusion，省约 5GB 峰值；
    # edit 要视觉编码器，text_encoder_mode() 里已强制 full。
    kwargs['small_text_encoder'] = text_encoder_mode(job) == 'small'
    if job.get('lora_paths'):
        kwargs.update(lora_paths=job['lora_paths'], lora_scales=job['lora_scales'])
    # QWEN_MODEL_FAMILY=qwen-image-2.1 切回基础权重；默认 Turbo 蒸馏权重（8 步、省显存）
    family = model_family()
    config = ConfigResolution.resolve_restricted(family, family, model_path=str(model), base_model=family)
    if job.get('reference_mode') == 'edit':
        from mflux.models.qwen21.variants.edit.qwen_image_21_edit import QwenImage21Edit
        return QwenImage21Edit(model_config=config, **kwargs)
    if job.get('controlnet_image_id') or job.get('mask_image_id'):
        from mflux.models.qwen21.variants.controlnet.qwen_image_21_controlnet import QwenImage21Controlnet
        control = ConfigResolution.resolve_restricted(None, 'qwen-image-2.1-controlnet-union', model_path=str(model))
        # This variant predates small_text_encoder and does not accept it.
        kwargs.pop('small_text_encoder', None)
        # A complete local Union checkpoint is required. No download is initiated.
        return QwenImage21Controlnet(model_config=control, **kwargs)
    from mflux.models.qwen21.variants.txt2img.qwen_image_21 import QwenImage21
    return QwenImage21(model_config=config, **kwargs)

def generation_args(job, folder):
    args = dict(prompt=job['prompt'], seed=job['seed'], width=job['width'], height=job['height'],
                num_inference_steps=job['steps'], guidance=job.get('guidance', 1.0), negative_prompt=job.get('negative_prompt'))
    controlled = job.get('controlnet_image_id') or job.get('mask_image_id')
    if job.get('reference_mode') == 'edit':
        # Exact prefix reuse only. No step skipping, prompt rewriting or hidden retries.
        if args['guidance'] > 1 and args['negative_prompt'] is None: args['negative_prompt'] = ''
        # 多图编辑：按 reference.png / reference_1.png ... 顺序全部送进 image_paths
        refs = [folder/'reference.png']
        index = 1
        while (folder/f'reference_{index}.png').is_file():
            refs.append(folder/f'reference_{index}.png'); index += 1
        args.update(image_paths=[str(p) for p in refs], scheduler='linear', strength=float(os.environ.get('QWEN_EDIT_STRENGTH', '1.0')),
                    output_resolution=int(os.environ.get('QWEN_EDIT_RESOLUTION', '1536')), use_kv_cache=True, use_step_cache=False)
    elif controlled:
        # This MFLUX variant has no scheduler or image_strength argument.
        if args['guidance'] > 1 and args['negative_prompt'] is None: args['negative_prompt'] = ''
        if job.get('controlnet_image_id'):
            args.update(controlnet_image_path=str(folder/'control.png'), controlnet_strength=job['controlnet_strength'])
        if job.get('mask_image_id'):
            args.update(image_path=str(folder/'reference.png'), mask_image=str(folder/'mask.png'))
    else:
        args['scheduler'] = job.get('scheduler', 'linear')
        if job.get('source_image_id'):
            args.update(image_path=str(folder/'reference.png'), image_strength=1-job['change_strength'])
    return args

def preserve_unmasked(output, folder):
    from PIL import Image
    with Image.open(folder/'reference.png') as source, Image.open(folder/'mask.png') as mask, Image.open(output) as result:
        source = source.convert('RGB').resize(result.size, Image.Resampling.LANCZOS)
        mask = mask.convert('L').resize(result.size, Image.Resampling.NEAREST).point(lambda v: 255 if v >= 128 else 0)
        Image.composite(result.convert('RGB'), source, mask).save(output)

def generate(job, output, progress, cancel):
    global QWEN, ENGINE_KEY
    os.environ.setdefault('HF_HUB_OFFLINE', '0')
    import mlx.core as mx
    wanted = engine_key(job)
    if QWEN is None or wanted != ENGINE_KEY:
        progress('loading')
        # Never bake the next LoRA into the previous task's model or retain two engines.
        QWEN = None; ENGINE_KEY = None
        if QUEUE: QUEUE.loaded = False
        gc.collect(); mx.clear_cache()
        QWEN = load_engine(job); ENGINE_KEY = wanted
        if QUEUE: QUEUE.loaded = True
    offset = job['steps'] - job.get('sampling_steps', job['steps'])
    class Progress:
        def call_in_loop(self, t, **kwargs): progress('running', int(t)-offset+1)
    callback = Progress()
    QWEN.callbacks.register(callback)
    try:
        progress('running')
        image = QWEN.generate_image(**generation_args(job, output.parent))
        progress('saving', job.get('sampling_steps', job['steps']))
        temp = output.with_name('image.pending.png')
        image.save(path=str(temp), export_json_metadata=True)
        if job.get('mask_image_id'): preserve_unmasked(temp, output.parent)
        os.replace(temp, output)
        metadata = temp.with_suffix('.metadata.json')
        if metadata.exists(): os.replace(metadata, output.with_suffix('.metadata.json'))
        return {'peak_mlx_gb': round(mx.get_peak_memory()/1e9, 2)}
    finally:
        QWEN.callbacks.in_loop.remove(callback)


def main():
    global QUEUE
    state = ROOT/'state'; state.mkdir(exist_ok=True)
    key = state/'api-key'
    if not key.exists():
        key.write_text(secrets.token_urlsafe(32)); key.chmod(0o600)
    token = key.read_text().strip()
    QUEUE = JobQueue(ROOT, generate)
    class Handler(BaseHTTPRequestHandler):
        def send_json(self, code, value):
            body = json.dumps(value, ensure_ascii=False).encode()
            self.send_response(code); self.send_header('Content-Type','application/json'); self.send_header('Content-Length',str(len(body))); self.end_headers()
            try: self.wfile.write(body)
            except (BrokenPipeError, ConnectionResetError): pass
        def do_GET(self):
            if self.path == '/health': return self.send_json(200, QUEUE.health())
            self.send_json(404, {'error':'Unknown route'})
        def do_POST(self):
            if self.headers.get('Authorization') != 'Bearer '+token: return self.send_json(401, {'error':'Unauthorized'})
            try:
                length = int(self.headers.get('Content-Length',0))
                if not 0 < length <= 65536: raise ValueError('请求大小无效')
                data = json.loads(self.rfile.read(length))
                if self.path == '/v1/jobs': return self.send_json(202, QUEUE.submit(data))
                if self.path == '/v1/cancel': return self.send_json(200, QUEUE.cancel(data.get('id')))
                if self.path == '/v1/unload':
                    if not QUEUE.stop_if_idle(): return self.send_json(409, {'error':'正在生成，不能卸载'})
                    self.send_json(200, {'ok':True})
                    threading.Thread(target=server.shutdown,daemon=True).start(); return
                self.send_json(404, {'error':'Unknown route'})
            except ValueError as exc: self.send_json(400, {'error':str(exc)})
            except RuntimeError as exc: self.send_json(409, {'error':str(exc)})
            except Exception as exc: self.send_json(500, {'error':str(exc)})
        def log_message(self, fmt, *args): print(time.strftime('%Y-%m-%d %H:%M:%S'),fmt%args,flush=True)
    server = ThreadingHTTPServer(('127.0.0.1',19388),Handler)
    def watch():
        while not QUEUE.closing:
            time.sleep(1)
            with QUEUE.lock:
                if not QUEUE.pending and time.monotonic()-QUEUE.last_finished >= QUEUE.idle_seconds():
                    QUEUE.closing = True
                    print('Idle timeout: unloading model and stopping backend',flush=True)
                    threading.Thread(target=server.shutdown,daemon=True).start()
    threading.Thread(target=watch,daemon=True).start()
    print('Qwen worker v8 listening on 127.0.0.1:19388',flush=True)
    try: server.serve_forever()
    finally: server.server_close(); QUEUE.pool.shutdown(wait=True)

if __name__ == '__main__':
    if len(sys.argv) == 3 and sys.argv[1] == '--check-reference-edit':
        print(json.dumps(reference_edit_support(sys.argv[2]), ensure_ascii=False))
    else: main()
