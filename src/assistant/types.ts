export const assistantTitle = "Ask Opus";
export const assistantInputLabel = `给 ${assistantTitle} 发消息`;

export const assistants = {
  codex: { name: "Codex", command: "codex" },
  claude: { name: "Claude Code", command: "claude" },
  antigravity: { name: "Antigravity", command: "agy" },
  kimi: { name: "Kimi Code", command: "kimi" },
  gemini: { name: "Gemini CLI", command: "gemini" },
  opencode: { name: "OpenCode", command: "opencode" },
} as const;

export type Provider = keyof typeof assistants;
export const providers = Object.keys(assistants) as Provider[];

export interface ModelChoice {
  model: string;
  effort?: string;
}

export interface ModelOption {
  id: string;
  name: string;
  efforts: readonly { id: string; name: string }[];
  defaultEffort?: string | null;
  /** Projected by the native Codex adapter from the model's service tiers. */
  supportsFast?: boolean;
  /** The CLI publishes levels only after switching the current session. */
  dynamic?: boolean;
}

export interface ModelCatalog {
  currentModel: string;
  models: readonly ModelOption[];
}

export interface AssistantSkill {
  id: string;
  name: string;
  description: string;
  global: boolean;
}

export interface ModelQuery {
  provider: Provider;
  model?: string;
  signal: AbortSignal;
}

/** One provider-reported context snapshot, never a billing total. */
export interface ContextUsage {
  usedTokens: number;
  contextWindow?: number;
}

export function contextUsage(value: unknown): ContextUsage | undefined {
  if (!value || typeof value !== "object") return;
  const { usedTokens, contextWindow } = value as Partial<ContextUsage>;
  if (typeof usedTokens !== "number" || !Number.isSafeInteger(usedTokens) || usedTokens < 0) return;
  return typeof contextWindow === "number" && Number.isSafeInteger(contextWindow) && contextWindow > 0
    ? { usedTokens, contextWindow } : { usedTokens };
}

/** Local chat identity only. The CLI's own session identifier stays in Rust. */
export interface SavedChat {
  id: string;
  provider: Provider;
  turns: SavedTurn[];
}

export interface SavedTurn {
  question: string;
  answer: string;
  modelName: string;
  modelId?: string;
  caption?: string;
  status: "done" | "applied";
  scope: "none" | "selection" | "document";
  usage?: ContextUsage;
  previousUsage?: ContextUsage;
}

export interface AssistantRequest extends ModelQuery {
  conversationId: string;
  referenceFollowup?: boolean;
  onRestored?: () => void;
  skillIds?: readonly string[];
  effort?: string;
  fast?: boolean;
  prompt: string;
  onDelta: (text: string) => void;
  onUsage?: (usage: ContextUsage) => void;
}

export interface AssistantPreferences {
  width: number;
  provider: Provider;
  selections?: Partial<Record<Provider, ModelChoice>>;
}

export const ASSISTANT_MIN = 288;
export const defaultAssistant: AssistantPreferences = { width: 368, provider: "codex" };

function identifier(value: unknown, limit: number): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= limit &&
    value === value.trim() && !/^[-./]/.test(value) && !value.includes("..") &&
    /^[\p{L}\p{N} _./:@+[\]()#,-]+$/u.test(value);
}

export function normalizeAssistantPreferences(value: unknown): AssistantPreferences {
  const fields = (value && typeof value === "object" ? value : {}) as Partial<AssistantPreferences>;
  const selections: AssistantPreferences["selections"] = {};
  for (const provider of providers) {
    const choice = fields.selections?.[provider];
    if (!identifier(choice?.model, 256)) continue;
    selections[provider] = {
      model: choice.model,
      ...(identifier(choice.effort, 64) && { effort: choice.effort }),
    };
  }
  return {
    provider: fields.provider && providers.includes(fields.provider) ? fields.provider : defaultAssistant.provider,
    width: typeof fields.width === "number" && Number.isFinite(fields.width)
      ? Math.max(ASSISTANT_MIN, Math.min(1200, Math.round(fields.width)))
      : defaultAssistant.width,
    ...(Object.keys(selections).length && { selections }),
  };
}

const strength = [
  "default", "auto", "off", "none", "minimal", "low", "medium",
  "high", "xhigh", "max", "ultra", "on", "persistent",
];
const aliases: Record<string, string> = { "": "default", disabled: "off", enabled: "on", extrahigh: "xhigh" };

// Only the display label changes. Preserve the agent's original ID on the wire.
export function effortName(level: { id: string; name: string }) {
  const key = level.id.toLowerCase().replace(/[ _-]/g, "");
  if (Object.hasOwn(aliases, key)) return aliases[key];
  if (strength.includes(key)) return key;
  const source = /^[ -~]+$/.test(level.name) ? level.name : level.id;
  const label = source.toLowerCase().replace(/[_-]+/g, " ").trim();
  return label === "extra high" ? "xhigh" : label;
}

export function assistantError(error: unknown) {
  switch (error) {
    case "invalidProposal": return "改稿格式不完整或超出当前范围，请确认范围后重新生成。";
    case "skillUnavailable": return "选中的技能已更改或不可用，请移除后用 / 重新选择。";
    case "unavailable": return `无法启动「设置 → ${assistantTitle}」中选择的 Agent。请确认已安装对应的命令行工具。`;
    case "auth": return `请先在终端登录「设置 → ${assistantTitle}」中选择的命令行工具，再重试。`;
    case "limit": return "暂时达到用量或速率限制，请稍后重试。";
    case "contextTooLong": return "内容超出当前模型的输入上限。请缩小正文或引用范围，也可以新建对话减少历史内容。";
    case "referenceRequest": return "Agent 请求的引用无效。请重新选择需要的文件再试。";
    case "referenceRead": return "无法读取引用，请确认文件仍在当前工作区中。";
    case "selection": return "当前模型或思考程度已不可用，请刷新模型列表并重新选择。";
    case "fastUnavailable": return "当前模型未能启用 Fast 模式，请关闭 Fast 或刷新模型列表后重试。";
    case "busy": return "正在处理的请求较多，请先停止一个任务。";
    case "timeout": return "等待回复超时，请重试。";
    case "empty": return "没有收到正文，请换个问法重试。";
    case "tooLarge": case "truncated": return "回复过长或不完整，请选一小段再试。";
    case "storage": return "无法读写本机对话记录，请检查磁盘空间和访问权限后重试。";
    case "resumeUnavailable": return "暂时无法恢复原会话。请检查所选 Agent 的登录状态和版本后重试，或点击「新对话」。";
    case "recoveryTooLong": return "无法恢复原会话，完整历史也超过了单次恢复上限。请检查所选 Agent 的版本或点击「新对话」。";
    case "protocol": return "连接意外中断，请检查本机命令行工具的版本。";
    case "cancelled": return "本次请求已停止。";
    default: return "请求未完成，请检查本机命令行工具的配置后重试。";
  }
}

// Some CLIs return the current level first. Reorder only well-known scales.
// Leave provider-specific scales in the CLI's own order.
export function effortStops(model: ModelOption | undefined) {
  if (!model?.efforts.length) return [];
  const stops = [...model.efforts];
  const rank = (item: typeof stops[number]) => strength.indexOf(effortName(item));
  if (stops.every(item => rank(item) >= 0)) stops.sort((a, b) => rank(a) - rank(b));
  if (!stops.some(item => item.id === model.defaultEffort || effortName(item) === "default")) {
    stops.unshift({ id: "", name: "default" });
  }
  return stops;
}
