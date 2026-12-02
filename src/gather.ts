/**
 * 把用户开启的数据来源整理成一段给模型看的纯文本。
 * 只读取、不修改；没拿到授权的来源记入 skipped，不让整块面板失败。
 */
import { PluginPermissionError, type PluginContext } from "@tau/plugins";
import { SOURCE_KEYS, type SourceKey, type TodayBlockSettings } from "./settings";

export interface GatheredContext {
  text: string;
  skipped: SourceKey[];
  /** 每个来源实际取到的条数，用于在设置页与面板上说明 */
  counts: Partial<Record<SourceKey, number>>;
}

function dateWindow(daysBack: number, daysForward: number): { start: string; end: string } {
  const now = new Date();
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate() - daysBack);
  const end = new Date(now.getFullYear(), now.getMonth(), now.getDate() + daysForward + 1);
  const format = (value: Date) =>
    `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, "0")}-${String(value.getDate()).padStart(2, "0")}`;
  return { start: format(start), end: format(end) };
}

function formatTime(value: string | null): string {
  if (!value) return "无时间";
  const parsed = Date.parse(value);
  if (Number.isNaN(parsed)) return value;
  const date = new Date(parsed);
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

function formatDue(value: string | null): string {
  if (!value) return "无截止";
  const parsed = Date.parse(value);
  if (Number.isNaN(parsed)) return value;
  const date = new Date(parsed);
  const today = new Date();
  const startOfToday = new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime();
  const startOfDue = new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  const diffDays = Math.round((startOfDue - startOfToday) / 86_400_000);
  const clock = `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
  if (diffDays === 0) return `今天 ${clock}`;
  if (diffDays === 1) return `明天 ${clock}`;
  if (diffDays === -1) return `昨天 ${clock}（已逾期）`;
  if (diffDays < -1) return `${Math.abs(diffDays)} 天前（已逾期）`;
  return `${diffDays} 天后`;
}

async function ensurePermission(context: PluginContext, permission: Parameters<PluginContext["permissions"]["query"]>[0]): Promise<boolean> {
  const state = await context.permissions.query(permission);
  if (state === "granted") return true;
  if (state !== "prompt") return false;
  return context.permissions.request([permission]);
}

async function gatherTodos(context: PluginContext, skipped: SourceKey[], counts: Partial<Record<SourceKey, number>>): Promise<string | null> {
  if (!(await ensurePermission(context, "todos:read"))) {
    skipped.push("todos");
    return null;
  }
  const page = await context.data.todos.query({ completed: false, source: "all", limit: 40 });
  counts.todos = page.items.length;
  if (page.items.length === 0) return "## 未完成的待办\n（没有未完成的待办）";
  const lines = page.items.map(todo => {
    const bits = [`- ${todo.title}`];
    if (todo.dueAt) bits.push(`截止：${formatDue(todo.dueAt)}`);
    if (todo.priority && todo.priority !== "none") bits.push(`优先级：${todo.priority}`);
    if (todo.tags && todo.tags.length > 0) bits.push(`标签：${todo.tags.join("、")}`);
    return bits.join("｜");
  });
  return `## 未完成的待办（共 ${page.items.length} 项）\n${lines.join("\n")}`;
}

async function gatherCalendar(context: PluginContext, skipped: SourceKey[], counts: Partial<Record<SourceKey, number>>): Promise<string | null> {
  if (!(await ensurePermission(context, "calendar:read"))) {
    skipped.push("calendar");
    return null;
  }
  const { start, end } = dateWindow(0, 0);
  const page = await context.data.calendar.query({ view: "display", start, end, limit: 40 });
  counts.calendar = page.items.length;
  if (page.items.length === 0) return "## 今天的日程\n（今天没有日程）";
  const lines = page.items
    .slice()
    .sort((a, b) => String(a.start).localeCompare(String(b.start)))
    .map(event => {
      const time = /^\d{4}-\d{2}-\d{2}$/.test(event.start)
        ? "全天"
        : `${formatTime(event.start)}–${formatTime(event.end)}`;
      return `- ${time} ${event.title}`;
    });
  return `## 今天的日程（共 ${page.items.length} 项）\n${lines.join("\n")}`;
}

async function gatherCards(context: PluginContext, skipped: SourceKey[], counts: Partial<Record<SourceKey, number>>): Promise<string | null> {
  if (!(await ensurePermission(context, "cards:read"))) {
    skipped.push("cards");
    return null;
  }
  const weekAgo = Date.now() - 7 * 86_400_000;
  const page = await context.data.cards.query({ updatedAfter: weekAgo, limit: 15 });
  counts.cards = page.items.length;
  if (page.items.length === 0) return "## 最近一周的卡片\n（最近一周没有更新过的卡片）";
  const lines = page.items.map(card => {
    const tags = card.tags.length > 0 ? `（${card.tags.join("、")}）` : "";
    return `- ${card.title}${tags}`;
  });
  return `## 最近一周的卡片（共 ${page.items.length} 张）\n${lines.join("\n")}`;
}

const GATHERERS: Record<
  SourceKey,
  (context: PluginContext, skipped: SourceKey[], counts: Partial<Record<SourceKey, number>>) => Promise<string | null>
> = {
  todos: gatherTodos,
  calendar: gatherCalendar,
  cards: gatherCards,
};

export async function gatherContext(
  context: PluginContext,
  settings: TodayBlockSettings,
): Promise<GatheredContext> {
  const sections: string[] = [];
  const skipped: SourceKey[] = [];
  const counts: Partial<Record<SourceKey, number>> = {};

  for (const key of SOURCE_KEYS) {
    if (!settings.sources[key]) continue;
    try {
      const section = await GATHERERS[key](context, skipped, counts);
      if (section) sections.push(section);
    } catch (error) {
      // 用户可能在插件详情页撤销了授权；其他错误交给上层显示，不要静默吞掉
      if (error instanceof PluginPermissionError) skipped.push(key);
      else throw error;
    }
  }

  return { text: sections.join("\n\n"), skipped: [...new Set(skipped)], counts };
}
