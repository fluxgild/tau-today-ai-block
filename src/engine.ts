/**
 * 生成引擎。「每天首次打开时生成」= 打开面板时比较 storage 里的日期与本地今天；
 * 不一致就生成一次并存回去。设置变化（prompt / 数据来源）也视为需要重新生成。
 *
 * 引擎放在 activate 的闭包里，不缓存 context；所有异步写回前检查 context.signal.aborted。
 */
import type { PluginContext } from "@tau/plugins";
import { toJsonValue } from "./storage-json";
import { gatherContext } from "./gather";
import {
  parseDaily,
  parseSettings,
  todayKey,
  type DailyBriefing,
  type HistoryEntry,
  type TodayBlockSettings,
} from "./settings";

const STORAGE = {
  settings: "settings",
  daily: "daily",
  history: "history",
  signature: "signature",
} as const;

/** 设置签名：prompt 或数据来源变了，即使同一天也要重做。 */
function signatureOf(settings: TodayBlockSettings): string {
  return JSON.stringify({
    prompt: settings.prompt,
    sources: settings.sources,
    maxOutputTokens: settings.maxOutputTokens,
  });
}

export function buildSystemPrompt(): string {
  return [
    "你是用户每日简报的撰写者。用户会给你一段他自己的提示词，以及（可能）他当天的数据。",
    "严格按用户提示词的要求作答，不要添加与它无关的内容。",
    "直接输出给用户看的正文，不要解释你自己在做什么，不要复述提供给你的原始数据。",
    "使用简短的分点或短句，整体控制在 200 字以内；除非用户要求，不要使用 Markdown 标题。",
  ].join("\n");
}

export function buildUserMessage(settings: TodayBlockSettings, contextText: string): string {
  const parts = [`## 用户的要求\n${settings.prompt.trim()}`];
  if (contextText.trim().length > 0) {
    parts.push(`## 用户今天的数据\n${contextText}`);
  }
  return parts.join("\n\n");
}

export interface TodayEngine {
  loadSettings(): Promise<TodayBlockSettings>;
  saveSettings(settings: TodayBlockSettings): Promise<void>;
  loadToday(): Promise<DailyBriefing | null>;
  loadHistory(): Promise<HistoryEntry[]>;
  /** 今天的缓存是否还有效（日期与设置签名都一致） */
  isFresh(): Promise<boolean>;
  /** 生成一次并写回 storage；并发调用共用同一次生成 */
  generate(): Promise<DailyBriefing>;
  /** 面板打开时调用：当天没有结果才生成，失败时返回 null 交给界面提示 */
  ensureToday(): Promise<DailyBriefing | null>;
  /** 设置保存后收到通知，用来同步面板标题等由宿主固定的字段；返回取消订阅函数 */
  subscribe(listener: (settings: TodayBlockSettings) => void): () => void;
}

export function createEngine(context: PluginContext): TodayEngine {
  let inFlight: Promise<DailyBriefing> | null = null;
  const listeners = new Set<(settings: TodayBlockSettings) => void>();

  async function loadSettings(): Promise<TodayBlockSettings> {
    return parseSettings(await context.storage.get(STORAGE.settings));
  }

  async function saveSettings(settings: TodayBlockSettings): Promise<void> {
    await context.storage.set(STORAGE.settings, toJsonValue(settings));
    for (const listener of listeners) {
      if (context.signal.aborted) break;
      try {
        listener(settings);
      } catch {
        // 单个订阅者出错不影响保存结果
      }
    }
  }

  function subscribe(listener: (settings: TodayBlockSettings) => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
  }

  async function loadToday(): Promise<DailyBriefing | null> {
    return parseDaily(await context.storage.get(STORAGE.daily));
  }

  async function loadHistory(): Promise<HistoryEntry[]> {
    return parseHistoryList(await context.storage.get(STORAGE.history));
  }

  async function storedSignature(): Promise<string | null> {
    const value = await context.storage.get(STORAGE.signature);
    return typeof value === "string" ? value : null;
  }

  async function isFresh(): Promise<boolean> {
    const [daily, settings, signature] = await Promise.all([
      loadToday(),
      loadSettings(),
      storedSignature(),
    ]);
    if (!daily || !signature) return false;
    return daily.date === todayKey() && signature === signatureOf(settings);
  }

  async function run(): Promise<DailyBriefing> {
    const settings = await loadSettings();
    if (settings.prompt.trim().length === 0) {
      throw new Error("还没有填写提示词，请先在插件设置的「今日方块」里写一段。");
    }

    const gathered = await gatherContext(context, settings);
    const client = await context.ai.requestCapability("chat");
    const result = await client.chat({
      messages: [
        { role: "system", content: buildSystemPrompt() },
        { role: "user", content: buildUserMessage(settings, gathered.text) },
      ],
      maxOutputTokens: settings.maxOutputTokens,
      signal: context.signal,
    });

    const text = result.text.trim();
    if (text.length === 0) throw new Error("模型没有返回内容，可以再试一次。");

    const briefing: DailyBriefing = {
      date: todayKey(),
      text,
      generatedAt: Date.now(),
      skipped: gathered.skipped,
      totalTokens: result.usage?.totalTokens ?? null,
    };

    if (context.signal.aborted) return briefing;

    await context.storage.set(STORAGE.daily, toJsonValue(briefing));
    await context.storage.set(STORAGE.signature, signatureOf(settings));

    // 历史最多留 20 条，供设置页查看
    const existing = await loadHistory();
    const next: HistoryEntry[] = [
      { date: briefing.date, text: briefing.text, generatedAt: briefing.generatedAt },
      ...existing.filter(item => item.date !== briefing.date),
    ].slice(0, 20);
    await context.storage.set(STORAGE.history, toJsonValue(next));

    return briefing;
  }

  function generate(): Promise<DailyBriefing> {
    // 同一时刻只跑一个生成，避免面板与设置页各发一次
    if (!inFlight) {
      inFlight = run().finally(() => {
        inFlight = null;
      });
    }
    return inFlight;
  }

  async function ensureToday(): Promise<DailyBriefing | null> {
    if (await isFresh()) return loadToday();
    try {
      return await generate();
    } catch {
      // 自动生成失败不打扰用户：面板会显示按钮让用户手动重试
      return null;
    }
  }

  return {
    loadSettings,
    saveSettings,
    loadToday,
    loadHistory,
    isFresh,
    generate,
    ensureToday,
    subscribe,
  };
}

function parseHistoryList(raw: unknown): HistoryEntry[] {
  if (!Array.isArray(raw)) return [];
  const entries: HistoryEntry[] = [];
  for (const item of raw) {
    if (typeof item !== "object" || item === null) continue;
    const record = item as { date?: unknown; text?: unknown; generatedAt?: unknown };
    if (typeof record.date !== "string" || typeof record.text !== "string") continue;
    if (record.text.trim().length === 0) continue;
    entries.push({
      date: record.date,
      text: record.text,
      generatedAt: typeof record.generatedAt === "number" ? record.generatedAt : 0,
    });
  }
  return entries
    .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0))
    .slice(0, 20);
}
