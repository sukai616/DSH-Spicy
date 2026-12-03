# Windows 从零搭建图像

> **来源说明**：本文及其中的 Windows 实测记录继承自上游（上游包名 `dsh-qwen-studio`），本分叉（`dsh-qwen-mlx-studio`，主线为 Apple Silicon 本机 MLX + Turbo）**没有在 Windows 上复测**。命令与目录结构供参考，遇到与实际不符时以现场检查为准；安装插件本身的步骤已按本分叉改写。

目标是在同一台 Windows NVIDIA 电脑上，从 DSH 左栏「图像工坊」生成一张 PNG。模型在这台机器推理。Qwen 的设置项叫「远程服务器」，同机使用回环地址。下面均在 PowerShell 中操作。路径变量需要换成你选择的位置。

## 1. 确认设备，安装 DSH

运行 `nvidia-smi`、`py -0p`、`Get-PSDrive -PSProvider FileSystem`。记录显卡、驱动、显存、Python 和剩余空间。按实际模型仓库的文件大小计算预算。基础质量档图像权重约 57.4 GB 量级，另留环境、缓存、临时文件和输出空间。Turbo 与 ControlNet 需要额外权重。

**选择部署位置。** 先检查当前工作区以及 `$env:DSH_HOME` 所在的卷。工作区空间足够时在其中新建专用目录。若系统盘空间紧张而 DSH 数据卷充足，优先在用户管理的 DSH 数据目录下新建 `models-runtime`，将 ComfyUI、venv、权重和下载缓存放在同一卷。可用 PowerShell 的 `Get-Item env:DSH_HOME` 和 `Get-PSDrive -PSProvider FileSystem` 定位，实际创建、写入并删除一个小文件验证权限。宿主对工作区外写入弹出确认时，只申请本次所需目录。已有模型目录无法读取或无法写入时，跳过该目录，改用上述专用子目录。已有安装先核对内容，缺少可用目录、空间不足或会改动其他人的文件时再请用户选择。

安装完成后先生成一张图验收。在工具回执中记录生成文件和任务 ID。除非用户要求特定模型或下载预算，各阶段可沿用同一个安装决定。

安装 [DeepSeek Harness Desktop](https://github.com/deepseek-ai/deepseek-harness/tree/master/apps/desktop)。本分叉没有公开市场条目和 Release：克隆 `sukai616/DSH-Spicy` 后执行 `npm ci --ignore-scripts` 与 `npm run build`，在 profile 的 `package.json` 里用 `link:<源码目录>` 依赖；或 `npm pack` 出自己的 tgz，再用 `file:<tgz 路径>` 依赖并 `pnpm install`，以 `Get-FileHash -Algorithm SHA256` 核对自己记录的哈希。**不要使用上游的市场索引**（会装进另一个包）。手动从侧栏创作时，可以在欢迎页选择「稍后配置」。在插件详情确认版本，在侧栏找「创作」。包内文档、网关和工作流位于当前 profile 的 node_modules/dsh-qwen-mlx-studio。

若 `install_bundle` 返回 `EPERM`，先查看错误里的实际路径。若失败的是盘符根目录下的 pnpm store，保留共享 store 的权限。在当前 desktop profile 备份已有 `pnpm-workspace.yaml`，只设置或更新顶层 `storeDir`，指向当前用户可写的专用目录，例如 DSH 数据目录内的 `.pnpm-store`。保留其他 YAML 字段。创建目录、写入并删除测试文件后，再通过宿主安装同一份已校验的 TGZ。Windows 普通账户实测中，该做法使插件成功注册并加载部署技能。

### 让自己的 AI 代装

首次打开 Windows DSH 时，先登录可用账户，或在欢迎页 /「模型」设置中配置自己的对话模型。新建会话，点输入框旁的模型选择器，选择能调用工具的模型，再发送「帮我装 DSH-Spicy，在本机生图」。如果选择器显示「暂无可用模型」，或会话提示 `no API key for provider route`，先完成该服务商的凭据配置，再新建会话重试。密钥填在 DSH 的凭据设置里。

在普通 Windows 账户登录的交互式桌面里启动 DSH。首次终端调用可运行 `Get-Location` 和 `nvidia-smi`，确认命令实际执行。若 DSH 报 `grantWrite` / Win32 5，检查当前账户的工作区与 TEMP 权限，优先沿用该账户的系统默认临时目录。若后台计划任务中连最简单的命令都返回 `0xC0000142`（3221225794），回到该账户的交互式桌面打开 DSH，重试同一条只读命令。本次在非交互任务和交互桌面的对照测试复现了这两种现象。

安装前，Agent 可以按名字在 GitHub 查找 DSH-Spicy，在仓库根目录打开 AGENTS.md，再从源码读取部署技能。安装后同一技能由插件注册。完成的依据是该会话实际取得的 PNG；只给出命令、链接或建议时，安装仍未验收。

已有同名 TGZ 时，先从本次选定的官方 Release 获取校验清单，按包名、版本及哈希核对。桌面 Agent 可以调用 `plugin_manager` 的 `install_bundle`，将 `target` 设为 `file:<已核验的本地绝对路径>`。安装后在当前会话检查 `qwen_generate_image` 是否可用；已热加载就直接继续。宿主的插件安装和写配置确认会显示给用户。

检验首次部署时要分别记录 DSH profile、推理环境和权重的初始状态。新建会话或 profile 后，Windows 仍能找到同一账户的旧 TGZ、服务、缓存和权重。全新验收应在无法读取这些资源的 GPU 环境中开始，记录下载来源、实际文件大小与校验结果。在普通安装中复用已有后端时，记录复用项，并用当前会话的新任务验收。

## 2. 创建独立的 GPU 环境

准备 Git、64 位 Python（本流程使用 3.12）和 NVIDIA 驱动。先查 [PyTorch 官方选择器](https://pytorch.org/get-started/locally/) 与 [ComfyUI 手动安装](https://docs.comfy.org/installation/manual_install)。根据当前驱动、GPU 与系统选择 CUDA wheel。以下目录同时存放网关、模型和软件。

```powershell
$Data = if ($env:DSH_HOME) { $env:DSH_HOME } else { Join-Path $env:USERPROFILE '.dsh' }
# 此示例假设上一步已确认 DSH 数据卷空间充足。工作区更合适时改用工作区内的新目录。
$Root = Join-Path $Data 'models-runtime'
$Pkg = Join-Path $Data 'profiles\desktop\node_modules\dsh-qwen-mlx-studio'
New-Item -ItemType Directory -Force $Root | Out-Null
Set-Location $Root
git clone https://github.com/Comfy-Org/ComfyUI.git ComfyUI
py -3.12 -m venv venv
$Py = Join-Path $Root 'venv\Scripts\python.exe'
```

用上一步选择器的命令安装 torch、torchvision、torchaudio，将命令开头的 pip 改成 `& $Py -m pip`。如果系统的 venv/ensurepip 失败，可在空目录用 `uv venv --seed --python 3.12 gpu-env`，然后令 `$Py` 指向它的 Scripts/python.exe，并用 `uv pip install --python $Py` 安装依赖。

```powershell
& $Py -m pip install -r ComfyUI/requirements.txt psutil huggingface_hub "Pillow>=11,<13"
& $Py -c "import torch; print(torch.__version__,torch.version.cuda,torch.cuda.is_available()); print(torch.cuda.get_device_name(0))"
git -C ComfyUI rev-parse HEAD
```

如果 pip 解析或下载缓慢，可用 uv 同步同一 requirements；使用所在地区可访问的 PyPI 镜像时仍核对包名和版本。CUDA 检查应返回 True 和预期显卡名。已有其他服务时先检查队列和端口，避免争用显存。

## 3. 只下载所选工作流用到的文件

在 $Root 下执行。下面用当前环境的 Python 调用 Hugging Face，不依赖系统 PATH。打开两个模型仓库的 Files 页核对精确文件名、许可和版本，可以给下载调用加 revision 固定已核对的提交。下载中断可重试同一命令。

```powershell
& $Py -c "from huggingface_hub import snapshot_download; snapshot_download('Comfy-Org/Qwen-Image-2.1',local_dir='ComfyUI/models',allow_patterns=['diffusion_models/qwen_image_2.1_int8_convrot.safetensors','text_encoders/qwen3vl_8b_int8_convrot.safetensors','vae/qwen_image_2.1_vae_bf16.safetensors'])"
```

[Qwen 文件清单](https://huggingface.co/Comfy-Org/Qwen-Image-2.1/tree/main)。网络缓慢时可从 [ModelScope 的 Comfy-Org](https://modelscope.cn/organization/Comfy-Org) 找同名仓库。按 Hugging Face 对应 revision 的 LFS SHA-256 和大小逐文件校验，哈希不符应重新下载该文件。先验收基础质量档；需要 Turbo 或 ControlNet 时再装对应权重。Agent 应按使用者的目标选择这些文件。

## 4. 设置图像并生成第一张图

复制包内脚本。下例只为新环境创建网关配置。密钥只填在本机 DSH 的密钥字段，保留在用户账户内。

```powershell
Copy-Item "$Pkg/backend/qwen_gateway.py","$Pkg/backend/qwen_workflow.py" $Root
Copy-Item "$Pkg/backend/comfy_nodes/dsh_qwen" "$Root/ComfyUI/custom_nodes" -Recurse
& $Py -c "import json,secrets,sys,pathlib; p=pathlib.Path('gateway-config.json'); f=p.open('x',encoding='utf-8'); json.dump(dict(api_key=secrets.token_urlsafe(32),comfy_root=str(pathlib.Path('ComfyUI').resolve()),python_executable=sys.executable,conserve_memory=True),f); f.close()"
& $Py qwen_gateway.py
```

保留网关窗口。在 DSH 插件设置选「远程服务器」，填 `http://127.0.0.1:19488/v1`、模型 `qwen-image-2.1-int8`、网关配置中的密钥，SSH 主机留空。把「Python 可执行文件」设为上面的 $Py，供图片导入和评分使用。若运行多套部署，可在启动网关的终端通过 QWEN_GATEWAY_PORT 和 QWEN_COMFY_PORT 指定两枚空闲端口，并相应修改 DSH 接口地址。同卡同时运行多套服务时，先核对每个队列和显存。

保存并检查连接。进入「创作 → 图像」，选择质量档，从 512×512、8 步和简单的静物提示词开始。等待任务完成，打开实际 PNG。仅出现模型名或健康检查成功，还需完成这一步。

## 5. 用实测核对部署

**只发仓库链接的 Windows 验收（2026-11-14）。** 在独立普通账户中隔离原有权重、插件包和服务。使用可调用工具的对话模型、大容量数据盘上的空工作区及标准 DSH 审批。会话唯一的用户输入是首页的安装请求和仓库链接。Agent 安装插件，加载部署技能，自行下载所需权重，完成 CUDA 检查，用独立端口部署 Qwen。权重文件的 SHA-256 与发布者 LFS 摘要一致。DSH 生成了 512×512 陶杯图。测试中人工确认了宿主权限弹窗，没有在聊天中提供路径、命令或额外提示。

若系统盘只余约 70 GiB，可先把新的 DSH 工作区建在大容量可写数据盘，再发首页的请求。此前同机测试中，Agent 曾停下来询问安装位置，或选中了受隔离的旧目录。

本次在 Windows 11、RTX 4090 D 24 GB 上使用官方桌面 0.2.2-rc.3、独立 DSH_HOME、空白 desktop profile、Python 3.12 和全新 GPU venv。通过桌面自带的 dsh.cmd 安装编译包，Qwen 走同机回环网关。模型清单使用 Comfy-Org 官方的 SHA-256。

| 实际操作 | 结果 |
| --- | --- |
| 用 DSH 图像任务接口提交 512×512、4 步的纸船图 | 返回 PNG。网关、CUDA 与 DSH 客户端全部在 Windows 上。 |

Apple Silicon 128 GB 另用干净 DSH profile、新 Python 环境和完整 Qwen 官方 checkpoint 实际生成 512×512 PNG。其他显存档位及 Linux 推理需要分别验收。

## 6. 按症状定位

- GPU 返回 False：核对所选 Python、PyTorch wheel、驱动和 GPU 架构，先在同一个解释器运行 CUDA 检查。
- 节点或权重不存在：在该 ComfyUI 的 /object_info 核对工作流节点和加载器返回的文件名；查发布说明、补齐对应档位并重启该服务。
- 显存占满：等待别的任务完成，释放已完成的图像模型，先用较低分辨率验收。
- 网关能连但没有成图：检查 ComfyUI 的启动日志和本次任务错误，确认自定义节点已放入实际运行目录。按原任务 ID 查询，返回 PNG 后再判定端到端成功。
