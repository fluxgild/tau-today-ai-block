/**
 * 设置页：标题、提示词、数据来源开关、输出长度、预览、清除结果与历史。
 *
 * 面板与设置共用同一个引擎：保存后签名变了，面板会自动重做。
 * 所有会写数据的操作都串行执行，避免连点造成两次保存互相覆盖。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { useI18n, type PluginSettingsProps } from "@tau/plugins";
import { Button, NumberInput, Switch, Textarea } from "@tau/ui";
import type { TodayEngine } from "./engine";
import { messages } from "./i18n";
import {
  MAX_OUTPUT_TOKENS,
  SOURCE_KEYS,
  SOURCE_LIMITS,
  SOURCE_PERMISSIONS,
  type HistoryEntry,
  type SourceKey,
  type TodayBlockSettings,
} from "./settings";

type PermissionMap = Partial<Record<SourceKey, string>>;

export function createSettingsPage(engine: TodayEngine) {
  return function SettingsPage({ context }: PluginSettingsProps) {
    const { t } = useI18n(messages);
    const [draft, setDraft] = useState<TodayBlockSettings | null>(null);
    const [saveState, setSaveState] = useState<"idle" | "saving" | "saved">("idle");
    const [permissions, setPermissions] = useState<PermissionMap | null>(null);
    const [history, setHistory] = useState<HistoryEntry[]>([]);
    const [error, setError] = useState<string | null>(null);
    const [working, setWorking] = useState(false);
    const [clearConfirm, setClearConfirm] = useState(false);
    const [preview, setPreview] = useState<string | null>(null);
    /** 用 ref 保存最新草稿，避免连续输入时拿到旧 state */
    const draftRef = useRef<TodayBlockSettings | null>(null);
    const actionRef = useRef(false);

    const showError = useCallback((value: unknown) => {
      setError(value instanceof Error ? value.message : String(value));
    }, []);

    const refreshPermissions = useCallback(async () => {
      const next: PermissionMap = {};
      for (const key of SOURCE_KEYS) {
        next[key] = await context.permissions.query(SOURCE_PERMISSIONS[key]);
      }
      setPermissions(next);
    }, [context]);

    useEffect(() => {
      let active = true;
      let historySeq = 0;

      const refreshHistory = () => {
        const id = ++historySeq;
        void engine
          .loadHistory()
          .then(entries => {
            if (active && id === historySeq) setHistory(entries);
          })
          .catch(value => {
            if (active) showError(value);
          });
      };

      const unsubscribe = engine.subscribeUpdates(event => {
        if (event === "clear" || event === "invalidate") {
          historySeq += 1;
          setHistory([]);
        }
        if (event !== "invalidate") refreshHistory();
      });

      // 回到前台时数据可能已经变化，丢掉过期的预览
      const onForeground = () => {
        setPreview(null);
        setHistory([]);
        refreshHistory();
        void refreshPermissions().catch(showError);
      };

      window.addEventListener("tau:app-foreground", onForeground);
      void engine
        .loadSettings()
        .then(value => {
          if (!active) return;
          draftRef.current = value;
          setDraft(value);
        })
        .catch(value => {
          if (active) showError(value);
        });
      refreshHistory();
      void refreshPermissions().catch(value => {
        if (active) showError(value);
      });

      return () => {
        active = false;
        unsubscribe();
        window.removeEventListener("tau:app-foreground", onForeground);
      };
    }, [engine, refreshPermissions, showError]);

    const update = (patch: Partial<TodayBlockSettings>) => {
      if (!draftRef.current || actionRef.current) return;
      // 换了提示词或来源，之前的预览就作废
      draftRef.current = { ...draftRef.current, ...patch };
      setDraft(draftRef.current);
      setPreview(null);
      setSaveState("idle");
    };

    const toggleSource = (key: SourceKey, value: boolean) => {
      if (!draftRef.current) return;
      update({ sources: { ...draftRef.current.sources, [key]: value } });
    };

    /** 同一时间只允许一个写操作，避免连点 */
    const execute = async (task: () => Promise<void>) => {
      if (actionRef.current) return;
      actionRef.current = true;
      setWorking(true);
      setError(null);
      try {
        await task();
      } catch (value) {
        showError(value);
        setSaveState("idle");
      } finally {
        actionRef.current = false;
        setWorking(false);
      }
    };

    const save = () =>
      execute(async () => {
        if (!draftRef.current) return;
        setSaveState("saving");
        const changed = await engine.saveSettings(draftRef.current);
        setSaveState("saved");
        // 只有影响生成的部分变了才重做，单纯改标题不消耗 AI
        if (changed) await engine.ensureToday();
        await refreshPermissions();
        setHistory(await engine.loadHistory());
      });

    const grant = (key: SourceKey) =>
      execute(async () => {
        await context.permissions.request([SOURCE_PERMISSIONS[key]]);
        await refreshPermissions();
        if ((await context.permissions.query(SOURCE_PERMISSIONS[key])) !== "granted") {
          setError(t("permissionDenied"));
          return;
        }
        await engine.ensureToday();
        setHistory(await engine.loadHistory());
      });

    const regenerate = () =>
      execute(async () => {
        const draftNow = draftRef.current;
        if (!draftNow) return;
        setSaveState("saving");
        const changed = await engine.saveSettings(draftNow);
        setSaveState("saved");
        // 设置变了就以新设置为准重做一次；没变就是用户主动要重新生成
        if (changed) await engine.ensureToday();
        else await engine.generate();
        await refreshPermissions();
        setHistory(await engine.loadHistory());
      });

    const clear = () =>
      execute(async () => {
        await engine.clearHistory();
        setHistory([]);
        setPreview(null);
        setClearConfirm(false);
      });

    const showPreview = () =>
      execute(async () => {
        setPreview(null);
        if (!draftRef.current) return;
        setPreview(await engine.preview(draftRef.current));
        await refreshPermissions();
      });

    if (!draft) return <p>{error ?? t("loading")}</p>;

    return (
      <div className="today-ai-settings">
        <label className="today-ai-settings__field">
          <span className="today-ai-settings__label">{t("titleLabel")}</span>
          <Textarea
            rows={2}
            maxLength={40}
            value={draft.title}
            placeholder={t("defaultPanelTitle")}
            disabled={working}
            onChange={event => update({ title: event.target.value })}
          />
        </label>

        <label className="today-ai-settings__field">
          <span className="today-ai-settings__label">{t("prompt")}</span>
          <Textarea
            rows={6}
            maxLength={4000}
            disabled={working}
            value={draft.prompt}
            placeholder={t("promptPlaceholder")}
            onChange={event => update({ prompt: event.target.value })}
          />
          <span className="today-ai-settings__hint">{t("promptHint")}</span>
        </label>

        <div className="today-ai-settings__field">
          <span className="today-ai-settings__label">{t("sources")}</span>
          <span className="today-ai-settings__hint">{t("sourcesHint")}</span>
          <span className="today-ai-settings__hint">
            {t("sourceLimitNote", {
              todos: String(SOURCE_LIMITS.todos),
              calendar: String(SOURCE_LIMITS.calendar),
              cards: String(SOURCE_LIMITS.cards),
            })}
          </span>
          {SOURCE_KEYS.map(key => (
            <div className="today-ai-settings__row" key={key}>
              <Switch
                checked={draft.sources[key]}
                disabled={working}
                onCheckedChange={value => toggleSource(key, value)}
                label={t(`source_${key}`)}
              />
              {draft.sources[key] && permissions?.[key] !== "granted" ? (
                <Button size="sm" variant="ghost" disabled={working} onClick={() => void grant(key)}>
                  {t("grant")}
                </Button>
              ) : null}
            </div>
          ))}
        </div>

        <label className="today-ai-settings__field">
          <span className="today-ai-settings__label">{t("maxTokens")}</span>
          <NumberInput
            value={draft.maxOutputTokens}
            disabled={working}
            min={MAX_OUTPUT_TOKENS.min}
            max={MAX_OUTPUT_TOKENS.max}
            onValueChange={value =>
              update({
                maxOutputTokens: Math.min(
                  MAX_OUTPUT_TOKENS.max,
                  Math.max(MAX_OUTPUT_TOKENS.min, value ?? MAX_OUTPUT_TOKENS.min),
                ),
              })
            }
          />
          <span className="today-ai-settings__hint">{t("maxTokensHint")}</span>
        </label>

        {error ? (
          <p className="today-ai-settings__error" role="alert">
            {error}
          </p>
        ) : null}

        <div className="today-ai-settings__actions">
          <Button onClick={() => void save()} disabled={working} loading={saveState === "saving"}>
            {t("save")}
          </Button>
          <Button variant="secondary" disabled={working} onClick={() => void regenerate()}>
            {t("generateNow")}
          </Button>
          {saveState === "saved" ? (
            <span className="today-ai-settings__hint">{t("saved")}</span>
          ) : null}
        </div>

        <div className="today-ai-settings__field">
          <Button
            variant="secondary"
            disabled={working}
            onClick={() => (preview === null ? void showPreview() : setPreview(null))}
          >
            {t(preview === null ? "previewInput" : "hidePreview")}
          </Button>
          {preview !== null ? (
            <div>
              <p className="today-ai-settings__hint">{t("previewHint")}</p>
              <pre className="today-ai-settings__preview">{formatPreview(preview)}</pre>
            </div>
          ) : null}
        </div>

        <div className="today-ai-settings__field">
          <span className="today-ai-settings__hint">{t("historyPrivacy")}</span>
          <Button variant="secondary" disabled={working} onClick={() => setClearConfirm(true)}>
            {t("clearHistory")}
          </Button>
          {clearConfirm ? (
            <div className="today-ai-settings__actions">
              <span>{t("clearConfirm")}</span>
              <Button disabled={working} onClick={() => void clear()}>
                {t("clearHistory")}
              </Button>
              <Button variant="ghost" disabled={working} onClick={() => setClearConfirm(false)}>
                {t("cancel")}
              </Button>
            </div>
          ) : null}
        </div>

        {history.length > 0 ? (
          <div className="today-ai-settings__field">
            <span className="today-ai-settings__label">{t("history")}</span>
            <ul className="today-ai-settings__history">
              {history.map(entry => (
                <li key={entry.date}>
                  <span className="today-ai-settings__historyDate">{entry.date}</span>
                  <p className="today-ai-settings__historyText">{entry.text}</p>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </div>
    );
  };
}

/** 预览是给模型看的 JSON，缩进后更好读；万一不是 JSON 就原样显示 */
function formatPreview(value: string): string {
  try {
    return JSON.stringify(JSON.parse(value), null, 2);
  } catch {
    return value;
  }
}
