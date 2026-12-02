/**
 * 「今日」首页面板。打开时检查当天有没有结果，没有就生成一次。
 * 面板本身不做设置，设置项在插件详情页的「今日方块」里，面板只提供跳转。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { useI18n, type PluginHomePanelProps } from "@tau/plugins";
import { Button } from "@tau/ui";
import type { TodayEngine } from "./engine";
import { todayKey, type DailyBriefing } from "./settings";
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
    const mounted = useRef(true);

    useEffect(() => {
      mounted.current = true;
      return () => {
        mounted.current = false;
      };
    }, []);

    /** 静默重做：不显示 loading，失败也不打扰，保留已有结果。 */
    const refreshQuietly = useCallback(async () => {
      try {
        const briefing = await engine.generate();
        if (mounted.current) setState({ kind: "ready", briefing });
      } catch {
        /* 保留原结果 */
      }
    }, []);

    const runGenerate = useCallback(async () => {
      setBusy(true);
      try {
        const briefing = await engine.generate();
        if (mounted.current) setState({ kind: "ready", briefing });
      } catch (error) {
        if (!mounted.current) return;
        const message = error instanceof Error ? error.message : String(error);
        setState({ kind: "error", message });
      } finally {
        if (mounted.current) setBusy(false);
      }
    }, []);

    // 打开面板：当天有结果就直接显示；没有就生成一次（每天首次打开）
    useEffect(() => {
      void (async () => {
        const cached = await engine.loadToday();
        if (!mounted.current) return;
        if (cached && cached.date === todayKey()) {
          setState({ kind: "ready", briefing: cached });
          // 设置改过（prompt 或数据来源）就在后台重做一次
          if (!(await engine.isFresh())) void refreshQuietly();
          return;
        }
        setState({ kind: "loading" });
        try {
          const briefing = await engine.generate();
          if (mounted.current) setState({ kind: "ready", briefing });
        } catch (error) {
          if (!mounted.current) return;
          const message = error instanceof Error ? error.message : String(error);
          setState({ kind: "error", message });
        }
      })();
    }, [refreshQuietly]);

    // 回到前台时若已跨天，自动补生成
    useEffect(() => {
      const onForeground = () => {
        void engine.loadToday().then(latest => {
          if (!mounted.current) return;
          if (!latest || latest.date !== todayKey()) void refreshQuietly();
        });
      };
      window.addEventListener("tau:app-foreground", onForeground);
      return () => window.removeEventListener("tau:app-foreground", onForeground);
    }, [refreshQuietly]);

    if (state.kind === "loading")
      return (
        <div className="today-ai-block">
          <p className="today-ai-block__muted" role="status">
            {t("generating")}
          </p>
        </div>
      );

    if (state.kind === "error")
      return (
        <div className="today-ai-block">
          <p className="today-ai-block__error" role="alert">
            {state.message}
          </p>
          <div className="today-ai-block__actions">
            <Button size="sm" variant="secondary" onClick={() => void runGenerate()} loading={busy}>
              {t("retry")}
            </Button>
            <Button size="sm" variant="ghost" onClick={openSettings}>
              {t("openSettings")}
            </Button>
          </div>
        </div>
      );

    if (state.kind === "empty")
      return (
        <div className="today-ai-block">
          <p className="today-ai-block__muted">{t("empty")}</p>
          <div className="today-ai-block__actions">
            <Button size="sm" variant="secondary" onClick={() => void runGenerate()} loading={busy}>
              {t("generate")}
            </Button>
            <Button size="sm" variant="ghost" onClick={openSettings}>
              {t("openSettings")}
            </Button>
          </div>
        </div>
      );

    const { briefing } = state;
    return (
      <div className="today-ai-block">
        <p className="today-ai-block__text">{briefing.text}</p>
        <div className="today-ai-block__footer">
          <span className="today-ai-block__meta">
            {new Date(briefing.generatedAt).toLocaleTimeString(undefined, {
              hour: "2-digit",
              minute: "2-digit",
            })}
            {briefing.skipped.length > 0 ? ` · ${t("partial")}` : ""}
          </span>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => void runGenerate()}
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
