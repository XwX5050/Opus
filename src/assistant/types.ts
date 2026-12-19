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
  /** The CLI publishes levels only after switching the current session. */
  dynamic?: boolean;
}

export interface ModelCatalog {
  currentModel: string;
  models: readonly ModelOption[];
}

export interface ModelQuery {
  provider: Provider;
  model?: string;
  signal: AbortSignal;
}

export interface AssistantRequest extends ModelQuery {
  effort?: string;
  prompt: string;
  onDelta: (text: string) => void;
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

const levels: Record<string, string> = {
  "": "Default", default: "Default", auto: "Auto", none: "None",
  disabled: "Off", off: "Off", enabled: "On", on: "On", minimal: "Minimal",
  low: "Low", medium: "Medium", high: "High", xhigh: "XHigh", extrahigh: "XHigh",
  max: "Max", ultra: "Ultra",
};

// Only the display label changes. Preserve the agent's original ID on the wire.
export function effortName(level: { id: string; name: string }) {
  const key = level.id.toLowerCase().replace(/[ _-]/g, "");
  if (Object.hasOwn(levels, key)) return levels[key];
  const source = /^[ -~]+$/.test(level.name) ? level.name : level.id;
  return source.replace(/[_-]+/g, " ").replace(/\b[a-z]/g, char => char.toUpperCase());
}

export function assistantError(error: unknown) {
  switch (error) {
    case "unavailable": return "未能启动助手。请在「设置 → 侧边聊天」中确认所选工具已安装。";
    case "auth": return "请先在终端登录「设置 → 侧边聊天」中选用的工具，再重试。";
    case "limit": return "暂时达到用量或速率限制，请稍后重试。";
    case "selection": return "当前模型或思考程度已不可用，请刷新模型列表并重新选择。";
    case "busy": return "正在处理的请求较多，请先停止一个任务。";
    case "timeout": return "等待回复超时，请重试。";
    case "empty": return "没有收到正文，请换个问法重试。";
    case "tooLarge": case "truncated": return "回复过长或不完整，请选一小段再试。";
    case "protocol": return "连接意外中断，请检查本机命令行工具的版本。";
    case "cancelled": return "本次请求已停止。";
    default: return "请求未完成，请检查本机命令行工具的配置后重试。";
  }
}

// Some CLIs return the current level first. Reorder only well-known scales.
// Leave provider-specific scales in the CLI's own order.
const strength = [
  "Default", "Auto", "Off", "None", "Minimal", "Low", "Medium",
  "High", "XHigh", "Max", "Ultra", "On", "Persistent",
];

export function effortStops(model: ModelOption | undefined) {
  if (!model?.efforts.length) return [];
  const stops = [...model.efforts];
  const rank = (item: typeof stops[number]) => strength.indexOf(effortName(item));
  if (stops.every(item => rank(item) >= 0)) stops.sort((a, b) => rank(a) - rank(b));
  if (!stops.some(item => item.id === model.defaultEffort || effortName(item) === "Default")) {
    stops.unshift({ id: "", name: "Default" });
  }
  return stops;
}
