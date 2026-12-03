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

/** 单次读取的上限，同时也是判断「可能还有更多」的依据。 */
export const SOURCE_LIMITS = { todos: 40, calendar: 40, cards: 15 } as const;

/** 提示词长度上限（字符）与交给模型的输入上限（UTF-8 字节）。 */
export const MAX_PROMPT_CHARS = 4000;
export const MAX_INPUT_BYTES = 18_000;

/** AI 请求的超时，避免网络卡住时面板一直转圈。 */
export const AI_TIMEOUT_MS = 90_000;

/**
 * 数据来源的授权版本。
 * 早期版本默认把待办和日程交给 AI；改成默认关闭后，只有带这个版本号的设置才会保留来源选择，
 * 旧数据一律回到「全部关闭」，需要用户重新同意。
 */
export const CONSENT_VERSION = 1;

export interface TodayBlockSettings {
  /** 面板标题 */
  title: string;
  /** 用户自己的提示词 */
  prompt: string;
  /** 要不要把对应数据一起交给 AI */
  sources: Record<SourceKey, boolean>;
  /** 这份设置是在哪一版授权规则下保存的 */
  consentVersion: number;
  /** 单次生成的最大输出 Token */
  maxOutputTokens: number;
}

/** 某个数据来源这次的实际可用情况，用来向用户和模型说明「资料不完整」。 */
export type SourceStatus =
  | "fetched"
  | "possibly_truncated"
  | "budget_truncated"
  | "not_authorized"
  | "read_failed";

export interface SourceCoverage {
  status: SourceStatus;
  /** 读到的条数；没读成时为 0 */
  fetched: number;
  /** 实际交给模型的条数 */
  included: number;
}

export type Coverage = Partial<Record<SourceKey, SourceCoverage>>;

export const DEFAULT_PROMPT =
  "根据我今天的待办和日程，用三行告诉我今天最该先做的一件事、最容易忽略的一件事，以及一条具体建议。";

export const DEFAULT_SETTINGS: TodayBlockSettings = {
  /** 留空表示用界面语言的默认标题 */
  title: "",
  prompt: DEFAULT_PROMPT,
  sources: { todos: false, calendar: false, cards: false },
  consentVersion: CONSENT_VERSION,
  maxOutputTokens: 700,
};

export const MAX_OUTPUT_TOKENS = { min: 200, max: 4000 };

/** 一天的结果。date 是本地日期 YYYY-MM-DD。 */
export interface DailyBriefing {
  date: string;
  text: string;
  generatedAt: number;
  /** 用户开启了、但没有拿到授权的数据来源 */
  skipped: SourceKey[];
  /** 模型报告的 Token 数；供应商没报告时为 null */
  totalTokens: number | null;
  /** 有任一来源没完整取到 */
  partial: boolean;
  coverage: Coverage;
  /** 生成时的设置签名，用来判断结果是否已经过期 */
  signature: string;
  /** 生成时各来源的授权状态，撤销授权后旧结果不再显示 */
  permissions: Partial<Record<SourceKey, string>>;
  /** 这次实际交给模型的来源 */
  sources: SourceKey[];
}

export interface HistoryEntry {
  date: string;
  text: string;
  generatedAt: number;
  sources: SourceKey[];
  skipped: SourceKey[];
  partial: boolean;
}

export type GeneratePhase =
  | { status: "idle" }
  | { status: "generating" }
  | { status: "ready" }
  | { status: "error"; message: string; code: string | null };

/** 面板与设置页之间同步状态用的事件。 */
export type EngineEvent = "ready" | "invalidate" | "clear";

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

export function isSourceKey(value: unknown): value is SourceKey {
  return typeof value === "string" && SOURCE_KEYS.includes(value as SourceKey);
}

export function parseSettings(raw: unknown, defaultPrompt = DEFAULT_PROMPT): TodayBlockSettings {
  if (!isRecord(raw)) return { ...DEFAULT_SETTINGS, prompt: defaultPrompt, sources: { ...DEFAULT_SETTINGS.sources } };

  // 只有带当前授权版本的设置才沿用来源选择；旧数据回到全关闭，等于重新征求同意。
  const sources: Record<SourceKey, boolean> = { ...DEFAULT_SETTINGS.sources };
  if (raw.consentVersion === CONSENT_VERSION && isRecord(raw.sources)) {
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
    prompt: readString(raw.prompt, defaultPrompt),
    sources,
    // 写回时带上版本号，否则下一次读取会把来源选择当成旧数据丢掉。
    consentVersion: CONSENT_VERSION,
    maxOutputTokens,
  };
}

function parseCoverage(raw: unknown): Coverage {
  const out: Coverage = {};
  if (!isRecord(raw)) return out;
  const statuses: readonly SourceStatus[] = [
    "fetched",
    "possibly_truncated",
    "budget_truncated",
    "not_authorized",
    "read_failed",
  ];
  for (const key of SOURCE_KEYS) {
    const entry = raw[key];
    if (!isRecord(entry)) continue;
    const status = statuses.includes(entry.status as SourceStatus) ? (entry.status as SourceStatus) : "fetched";
    out[key] = {
      status,
      fetched: typeof entry.fetched === "number" ? entry.fetched : 0,
      included: typeof entry.included === "number" ? entry.included : 0,
    };
  }
  return out;
}

export function parseDaily(raw: unknown): DailyBriefing | null {
  if (!isRecord(raw)) return null;
  const date = raw.date;
  const text = raw.text;
  if (typeof date !== "string" || typeof text !== "string" || text.trim().length === 0) return null;
  const generatedAt = typeof raw.generatedAt === "number" ? raw.generatedAt : Date.now();
  const skipped = Array.isArray(raw.skipped) ? raw.skipped.filter(isSourceKey) : [];
  const totalTokens = typeof raw.totalTokens === "number" ? raw.totalTokens : null;
  const sources = Array.isArray(raw.sources) ? raw.sources.filter(isSourceKey) : [];
  const permissions: Partial<Record<SourceKey, string>> = {};
  if (isRecord(raw.permissions)) {
    for (const key of SOURCE_KEYS) {
      const value = raw.permissions[key];
      if (typeof value === "string") permissions[key] = value;
    }
  }
  return {
    date,
    text,
    generatedAt,
    skipped,
    totalTokens,
    partial: raw.partial === true,
    coverage: parseCoverage(raw.coverage),
    signature: typeof raw.signature === "string" ? raw.signature : "",
    permissions,
    sources,
  };
}

export function parseHistoryList(raw: unknown): HistoryEntry[] {
  if (!Array.isArray(raw)) return [];
  const entries: HistoryEntry[] = [];
  for (const item of raw) {
    if (!isRecord(item)) continue;
    const { date, text } = item;
    if (typeof date !== "string" || typeof text !== "string" || text.trim().length === 0) continue;
    entries.push({
      date,
      text,
      generatedAt: typeof item.generatedAt === "number" ? item.generatedAt : 0,
      sources: Array.isArray(item.sources) ? item.sources.filter(isSourceKey) : [],
      skipped: Array.isArray(item.skipped) ? item.skipped.filter(isSourceKey) : [],
      partial: item.partial === true,
    });
  }
  return entries
    .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0))
    .slice(0, 20);
}
