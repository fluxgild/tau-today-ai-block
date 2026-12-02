/**
 * 「今日」首页面板。
 *
 * 打开时先读当天结果；没有就生成一次（每天首次打开）。生成期间改设置或清除结果会把这次生成作废，
 * 界面用 sequence 号丢弃过期回调，避免旧结果盖住新状态。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { useI18n, type PluginHomePanelProps } from "@tau/plugins";
import { Button } from "@tau/ui";
import type { TodayEngine } from "./engine";
import type { DailyBriefing } from "./settings";
import { messages } from "./i18n";

type PanelState =
  | { kind: "loading" }
  | { kind: "ready"; briefing: DailyBriefing }
  | { kind: "empty" }
  | { kind: "error"; message: string };

export function createTodayPanel(engine: TodayEngine, openSettings: () => void) {
  return function TodayPanel(_props: PluginHomePanelProps) {
    const { t } = useI18n(messages);
    const [state, setState] = useState<PanelState>({ kind: "loading" });
    const [busy, setBusy] = useState(false);
    const mounted = useRef(false);
    /** 每次刷新 +1；异步回来时号码对不上就说明已经过期 */
    const sequence = useRef(0);

    const refresh = useCallback(async (manual = false) => {
      const id = ++sequence.current;
      const current = () => mounted.current && sequence.current === id;
      setBusy(true);
      setState({ kind: "loading" });
      try {
        const briefing = manual ? await engine.generate() : await engine.ensureToday();
        if (current()) setState(briefing ? { kind: "ready", briefing } : { kind: "empty" });
      } catch (error) {
        if (current()) {
          setState({ kind: "error", message: error instanceof Error ? error.message : String(error) });
        }
      } finally {
        if (current()) setBusy(false);
      }
    }, []);

    const runGenerate = () => {
      void refresh(true);
    };

    useEffect(() => {
      mounted.current = true;
      const unsubscribe = engine.subscribeUpdates(event => {
        if (event === "clear") {
          // 结果被清掉了，之后不能再让旧回调把内容放回来
          sequence.current += 1;
          setBusy(false);
          setState({ kind: "empty" });
        } else if (event === "invalidate") {
          void refresh(false);
        } else if (event === "ready") {
          // 生成刚完成，另一个入口（设置页的「立即生成」）已经写好了结果
          const id = ++sequence.current;
          void engine
            .loadToday()
            .then(briefing => {
              if (mounted.current && sequence.current === id) {
                setBusy(false);
                setState(briefing ? { kind: "ready", briefing } : { kind: "empty" });
              }
            })
            .catch(error => {
              if (mounted.current && sequence.current === id) {
                setBusy(false);
                setState({ kind: "error", message: String(error) });
              }
            });
        }
      });
      // 回到前台时可能已经跨天，重新走一次「当天有没有结果」
      const onForeground = () => void refresh(false);
      window.addEventListener("tau:app-foreground", onForeground);
      void refresh(false);
      return () => {
        mounted.current = false;
        sequence.current += 1;
        unsubscribe();
        window.removeEventListener("tau:app-foreground", onForeground);
      };
    }, [refresh]);

    if (state.kind === "loading") {
      return (
        <div className="today-ai-block">
          <p className="today-ai-block__muted" role="status">
            {t("generating")}
          </p>
        </div>
      );
    }

    if (state.kind === "error") {
      return (
        <div className="today-ai-block">
          <p className="today-ai-block__error" role="alert">
            {state.message}
          </p>
          <div className="today-ai-block__actions">
            <Button size="sm" variant="secondary" onClick={runGenerate} loading={busy}>
              {t("retry")}
            </Button>
            <Button size="sm" variant="ghost" onClick={openSettings}>
              {t("openSettings")}
            </Button>
          </div>
        </div>
      );
    }

    if (state.kind === "empty") {
      return (
        <div className="today-ai-block">
          <p className="today-ai-block__muted">{t("empty")}</p>
          <div className="today-ai-block__actions">
            <Button size="sm" variant="secondary" onClick={runGenerate} loading={busy}>
              {t("generate")}
            </Button>
            <Button size="sm" variant="ghost" onClick={openSettings}>
              {t("openSettings")}
            </Button>
          </div>
        </div>
      );
    }

    const { briefing } = state;
    // 资料不完整（没授权、读取超限、被预算截断）要明确标出来，不要让人以为「今天没事」
    const incomplete = briefing.partial || briefing.skipped.length > 0;
    return (
      <div className="today-ai-block">
        <p className="today-ai-block__text">{briefing.text}</p>
        <div className="today-ai-block__footer">
          <span className="today-ai-block__meta">
            {new Date(briefing.generatedAt).toLocaleTimeString(undefined, {
              hour: "2-digit",
              minute: "2-digit",
            })}
            {incomplete ? ` · ${t("partial")}` : ""}
          </span>
          <Button
            size="sm"
            variant="ghost"
            onClick={runGenerate}
            loading={busy}
            title={t("regenerate")}
          >
            {t("regenerate")}
          </Button>
        </div>
      </div>
    );
  };
}
