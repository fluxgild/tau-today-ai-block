/**
 * 每日 AI 方块的设置与数据结构。
 * 读取 storage 后一律校验类型：数据可能来自旧版本，也可能在其他设备上被改过。
 */

export type SourceKey = "todos" | "calendar" | "cards";

export const SOURCE_KEYS: readonly SourceKey[] = ["todos", "calendar", "cards"];

/** 每个数据来源需要的权限，也用于设置页显示授权状态。 */
export const SOURCE_PERMISSIONS = {
  todos: "todos:read",
  calendar: "calendar:read",
  cards: "cards:read",
} as const;

export interface TodayBlockSettings {
  /** 面板标题 */
  title: string;
  /** 用户自己的提示词 */
  prompt: string;
  /** 要不要把对应数据一起交给 AI */
  sources: Record<SourceKey, boolean>;
  /** 单次生成的最大输出 Token */
  maxOutputTokens: number;
}

export const DEFAULT_PROMPT =
  "根据我今天的待办和日程，用三行告诉我今天最该先做的一件事、最容易忽略的一件事，以及一条具体建议。";

export const DEFAULT_SETTINGS: TodayBlockSettings = {
  /** 留空表示用界面语言的默认标题 */
  title: "",
  prompt: DEFAULT_PROMPT,
  sources: { todos: true, calendar: true, cards: false },
  maxOutputTokens: 700,
};

export const MAX_OUTPUT_TOKENS = { min: 200, max: 4000 };

/** 一天的结果。date 是本地日期 YYYY-MM-DD。 */
export interface DailyBriefing {
  date: string;
  text: string;
  generatedAt: number;
  /** 用户开启了、但当时没拿到授权的数据来源 */
  skipped: SourceKey[];
  /** 模型报告的 Token 数；供应商没报告时为 null */
  totalTokens: number | null;
}

export interface HistoryEntry {
  date: string;
  text: string;
  generatedAt: number;
}

export type GeneratePhase =
  | { status: "idle" }
  | { status: "generating" }
  | { status: "ready" }
  | { status: "error"; message: string; code: string | null };

export function todayKey(date = new Date()): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export function tomorrowKey(date = new Date()): string {
  const next = new Date(date.getFullYear(), date.getMonth(), date.getDate() + 1);
  return todayKey(next);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readString(value: unknown, fallback: string): string {
  return typeof value === "string" ? value : fallback;
}

export function parseSettings(raw: unknown): TodayBlockSettings {
  if (!isRecord(raw)) return { ...DEFAULT_SETTINGS, sources: { ...DEFAULT_SETTINGS.sources } };
  const sources: Record<SourceKey, boolean> = { ...DEFAULT_SETTINGS.sources };
  if (isRecord(raw.sources)) {
    for (const key of SOURCE_KEYS) {
      if (typeof raw.sources[key] === "boolean") sources[key] = raw.sources[key] as boolean;
    }
  }
  const tokens = raw.maxOutputTokens;
  const maxOutputTokens =
    typeof tokens === "number" && Number.isFinite(tokens)
      ? Math.min(MAX_OUTPUT_TOKENS.max, Math.max(MAX_OUTPUT_TOKENS.min, Math.round(tokens)))
      : DEFAULT_SETTINGS.maxOutputTokens;
  return {
    title: readString(raw.title, "").trim().slice(0, 40),
    prompt: readString(raw.prompt, DEFAULT_SETTINGS.prompt),
    sources,
    maxOutputTokens,
  };
}

export function parseDaily(raw: unknown): DailyBriefing | null {
  if (!isRecord(raw)) return null;
  const date = raw.date;
  const text = raw.text;
  if (typeof date !== "string" || typeof text !== "string" || text.trim().length === 0) return null;
  const generatedAt = typeof raw.generatedAt === "number" ? raw.generatedAt : Date.now();
  const skipped = Array.isArray(raw.skipped)
    ? raw.skipped.filter((item): item is SourceKey => SOURCE_KEYS.includes(item as SourceKey))
    : [];
  const totalTokens = typeof raw.totalTokens === "number" ? raw.totalTokens : null;
  return { date, text, generatedAt, skipped, totalTokens };
}
