/**
 * 把用户开启的数据来源整理成一个结构化的 payload。
 *
 * 三个原则：
 * 1. 只读取、不修改；没拿到授权的来源记入 skipped，不让整块面板失败。
 * 2. 标题、标签这些内容都是「不可信数据」，只放进 data 里，绝不拼进提示词。
 * 3. 有任何来源没完整取到，都要如实记进 coverage，让模型知道资料不完整。
 */
import { PluginPermissionError, type PluginContext } from "@tau/plugins";
import {
  MAX_INPUT_BYTES,
  SOURCE_KEYS,
  SOURCE_LIMITS,
  SOURCE_PERMISSIONS,
  type Coverage,
  type SourceKey,
  todayKey,
  tomorrowKey,
  type TodayBlockSettings,
} from "./settings";

/** 交给模型的一条记录。字段名保持稳定，方便模型理解。 */
export interface TodoRecord {
  title: string;
  dueAt: string;
  priority: string;
  tags: string[];
}

export interface CalendarRecord {
  title: string;
  start: string;
  end: string;
}

export interface CardRecord {
  title: string;
  tags: string[];
}

export interface GatheredPayload {
  date: string;
  localTime: string;
  utcOffsetMinutes: number;
  coverage: Coverage;
  data: {
    todos?: TodoRecord[];
    calendar?: CalendarRecord[];
    cards?: CardRecord[];
  };
}

export interface GatheredContext {
  payload: GatheredPayload;
  skipped: SourceKey[];
  partial: boolean;
}

const encoder = new TextEncoder();

/** UTF-8 字节数；模型输入上限按字节算比按字符算保守。 */
export function byteSize(value: string): number {
  return encoder.encode(value).length;
}

export function shortText(value: unknown, max: number): string {
  return typeof value === "string" ? value.slice(0, max) : "";
}

function readTags(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .slice(0, 8)
    .map(item => shortText(item, 60))
    .filter(item => item.length > 0);
}

/** 截止时间越早越靠前；没有截止时间的排最后。 */
function dueRank(value: unknown): number {
  if (typeof value !== "string" || value.length === 0) return Number.POSITIVE_INFINITY;
  const parsed = /^\d{4}-\d{2}-\d{2}$/.test(value) ? Date.parse(`${value}T00:00:00`) : Date.parse(value);
  return Number.isFinite(parsed) ? parsed : Number.POSITIVE_INFINITY;
}

const PRIORITY_RANK: Record<string, number> = {
  urgent: 0,
  high: 1,
  medium: 2,
  normal: 2,
  low: 3,
  none: 4,
};

function priorityRank(value: unknown): number {
  return PRIORITY_RANK[String(value ?? "").toLowerCase()] ?? 4;
}

export interface PermissionStates {
  [key: string]: string;
}

/** 只查询当前已开启的来源，避免为没用到的东西弹授权。 */
export async function permissionStates(
  context: PluginContext,
  settings: TodayBlockSettings,
): Promise<Partial<Record<SourceKey, string>>> {
  const states: Partial<Record<SourceKey, string>> = {};
  for (const key of SOURCE_KEYS) {
    if (!settings.sources[key]) continue;
    states[key] = await context.permissions.query(SOURCE_PERMISSIONS[key]);
  }
  return states;
}

async function ensurePermission(
  context: PluginContext,
  permission: Parameters<PluginContext["permissions"]["query"]>[0],
): Promise<boolean> {
  let state: string = await context.permissions.query(permission);
  if (state === "prompt") {
    await context.permissions.request([permission]);
    state = await context.permissions.query(permission);
  }
  return state === "granted";
}

function startOfTomorrow(now: Date): number {
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1).getTime();
}

async function gatherTodos(context: PluginContext, now: Date): Promise<TodoRecord[]> {
  // 多取一条，用来判断「是不是真的还有更多」；否则刚好等于上限时会误报被截断
  const page = await context.data.todos.query({
    completed: false,
    source: "all",
    limit: SOURCE_LIMITS.todos + 1,
  });
  const rows = page.items.slice();
  // 先按「是否逾期/今天到期」分组，再按优先级和截止时间排，让模型先看到最急的。
  const tomorrow = startOfTomorrow(now);
  const group = (todo: (typeof rows)[number]) => (dueRank(todo.dueAt) < tomorrow ? 0 : 1);
  rows.sort(
    (a, b) =>
      group(a) - group(b) ||
      priorityRank(a.priority) - priorityRank(b.priority) ||
      dueRank(a.dueAt) - dueRank(b.dueAt),
  );
  return rows.slice(0, SOURCE_LIMITS.todos + 1).map(todo => ({
    title: shortText(todo.title, 240),
    dueAt: shortText(todo.dueAt, 80),
    priority: shortText(todo.priority, 20),
    tags: readTags(todo.tags),
  }));
}

async function gatherCalendar(
  context: PluginContext,
  start: string,
  end: string,
): Promise<CalendarRecord[]> {
  const page = await context.data.calendar.query({
    view: "display",
    start,
    end,
    limit: SOURCE_LIMITS.calendar + 1,
  });
  const rows = page.items
    .slice()
    .sort((a, b) => String(a.start ?? "").localeCompare(String(b.start ?? "")))
    .slice(0, SOURCE_LIMITS.calendar + 1);
  return rows.map(event => ({
    title: shortText(event.title, 240),
    start: shortText(event.start, 80),
    end: shortText(event.end, 80),
  }));
}

async function gatherCards(context: PluginContext, now: Date): Promise<CardRecord[]> {
  const page = await context.data.cards.query({
    updatedAfter: now.getTime() - 7 * 86_400_000,
    limit: SOURCE_LIMITS.cards + 1,
  });
  return page.items.slice(0, SOURCE_LIMITS.cards + 1).map(card => ({
    title: shortText(card.title, 240),
    tags: readTags(card.tags),
  }));
}

/**
 * 超出输入预算时从最大的那一组末尾逐条丢弃，绝不在一条记录中间截断。
 * 每丢一条都同步更新 coverage，让模型知道「有内容因为预算被省略」。
 */
function trimToBudget(payload: GatheredPayload, budget: number): void {
  let guard = 0;
  while (byteSize(JSON.stringify(payload)) > budget && guard < 500) {
    guard += 1;
    const candidates = SOURCE_KEYS.filter(key => (payload.data[key]?.length ?? 0) > 0).sort(
      (a, b) =>
        byteSize(JSON.stringify(payload.data[b])) - byteSize(JSON.stringify(payload.data[a])),
    );
    const key = candidates[0];
    if (!key) break;
    payload.data[key]?.pop();
    const coverage = payload.coverage[key];
    if (coverage) {
      coverage.included = payload.data[key]?.length ?? 0;
      coverage.status = "budget_truncated";
    }
  }
}

export async function gatherContext(
  context: PluginContext,
  settings: TodayBlockSettings,
  now: Date = new Date(),
): Promise<GatheredContext> {
  const date = todayKey(now);
  const end = tomorrowKey(now);

  const payload: GatheredPayload = {
    date,
    localTime: now.toLocaleString(),
    utcOffsetMinutes: -now.getTimezoneOffset(),
    coverage: {},
    data: {},
  };
  const skipped: SourceKey[] = [];

  const readers: Record<SourceKey, () => Promise<unknown[]>> = {
    todos: async () => {
      payload.data.todos = await gatherTodos(context, now);
      return payload.data.todos;
    },
    calendar: async () => {
      payload.data.calendar = await gatherCalendar(context, date, end);
      return payload.data.calendar;
    },
    cards: async () => {
      payload.data.cards = await gatherCards(context, now);
      return payload.data.cards;
    },
  };

  for (const key of SOURCE_KEYS) {
    if (!settings.sources[key]) continue;
    if (!(await ensurePermission(context, SOURCE_PERMISSIONS[key]))) {
      skipped.push(key);
      payload.coverage[key] = { status: "not_authorized", fetched: 0, included: 0 };
      continue;
    }
    try {
      const rows = await readers[key]();
      // 多取的那一条说明确实还有更多；它本身不进 payload
      // readers 已把数组写进 payload.data，pop 会就地改同一个数组
      const hasMore = rows.length > SOURCE_LIMITS[key];
      if (hasMore) rows.pop();
      const taken = rows.length;
      payload.coverage[key] = {
        // fetched 表示「至少读到这么多」，多取的那条只用于判断，不计入
        status: hasMore ? "possibly_truncated" : "fetched",
        fetched: taken,
        included: taken,
      };
    } catch (error) {
      if (error instanceof PluginPermissionError) {
        skipped.push(key);
        payload.coverage[key] = { status: "not_authorized", fetched: 0, included: 0 };
        continue;
      }
      // 单个来源读取失败不影响其他来源，但要如实告诉模型「这块没取到」
      skipped.push(key);
      payload.coverage[key] = { status: "read_failed", fetched: 0, included: 0 };
    }
  }

  const budget = Math.max(1000, MAX_INPUT_BYTES - byteSize(JSON.stringify(settings.prompt)) - 1800);
  trimToBudget(payload, budget);

  const partial = Object.values(payload.coverage).some(entry => entry && entry.status !== "fetched");
  return { payload, skipped: [...new Set(skipped)], partial };
}
