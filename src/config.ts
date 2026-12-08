import z from "@deepseek-ai/schemastery";
export interface Config {
  localMfluxDirectory?: string;
  localMfluxIdleMinutes?: number;
  connectionMode?: "local" | "remote";
  pythonPath?: string;
  modelPath?: string;
  hfHome?: string;
  loraDirectory?: string;
  remoteBaseURL?: string;
  remoteModel?: string;
  remoteImageMode?: "quality" | "turbo";
  remoteApiKey?: string;
  remoteSshHost?: string;
  remoteSshPort?: number;
  /** 生图前确认：off 直接出图；advanced 用到 LoRA/结构控制/局部重绘等时先确认；always 每次确认。 */
  agentConfirm?: "off" | "advanced" | "always";
}
export const Config = z.object({
  localMfluxDirectory: z.string().default("").volatile(),
  localMfluxIdleMinutes: z.number().default(10).volatile(),
  connectionMode: z.union(["local", "remote"]).default("local").volatile(),
  pythonPath: z.string().default("").volatile(),
  modelPath: z.string().default("").volatile(),
  hfHome: z.string().default("").volatile(),
  loraDirectory: z.string().default("").volatile(),
  remoteBaseURL: z.string().default("").volatile(),
  remoteImageMode: z.union(["quality", "turbo"]).default("quality").volatile(),
  remoteModel: z.string().default("qwen-image").volatile(),
  remoteApiKey: z.string().default("").role("secret").volatile(),
  remoteSshHost: z.string().default("").volatile(),
  remoteSshPort: z.number().default(19488).volatile(),
  agentConfirm: z.union(["off", "advanced", "always"]).default("advanced").volatile(),
});
