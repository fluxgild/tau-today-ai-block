/**
 * 设置页：标题、提示词、数据来源开关、输出长度、预览、清除结果与历史。
 *
 * 面板与设置共用同一个引擎：保存后签名变了，面板会自动重做。
 * 所有会写数据的操作都串行执行，避免连点造成两次保存互相覆盖。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { useI18n, useSettingsDraft, type PluginSettingsProps } from "@tau/plugins";
import { Button, ConfirmDialog, Input, Loading, NumberInput, SettingRow, Switch, Textarea } from "@tau/ui";
import { promptError, type TodayEngine } from "./engine";
import { messages } from "./i18n";
import {
  MAX_OUTPUT_TOKENS,
  MAX_PROMPT_CHARS,
  parseSettings,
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
    const [committed, setCommitted] = useState<TodayBlockSettings | null>(null);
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
          setCommitted(value);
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
    };

    const toggleSource = (key: SourceKey, value: boolean) => {
      if (!draftRef.current) return;
      update({ sources: { ...draftRef.current.sources, [key]: value } });
    };

    /** 同一时间只允许一个操作；宿主保存遇到错误时需要收到拒绝而不是成功。 */
    const execute = async (task: () => Promise<void>, propagate = false) => {
      if (actionRef.current) {
        if (propagate) throw new Error(t("errorBusy"));
        return;
      }
      actionRef.current = true;
      setWorking(true);
      setError(null);
      try {
        await task();
      } catch (value) {
        showError(value);
        if (propagate) throw value;
      } finally {
        actionRef.current = false;
        if (!context.signal.aborted) setWorking(false);
      }
    };

    const persist = async () => {
      const draftNow = draftRef.current;
      if (!draftNow) return false;
      const changed = await engine.saveSettings(draftNow);
      if (!context.signal.aborted) {
        const normalized = parseSettings(draftNow);
        draftRef.current = normalized;
        setDraft(normalized);
        setCommitted(normalized);
      }
      return changed;
    };

    const save = (propagate = false) =>
      execute(async () => {
        const changed = await persist();
        // 設定已寫入。後續產生失敗不應讓宿主誤以為設定沒有儲存。
        if (changed) void engine.ensureToday().catch(showError);
      }, propagate);

    const changes = draft && committed ? [
      ...(draft.title !== committed.title ? [{ label: t("titleLabel") }] : []),
      ...(draft.prompt !== committed.prompt ? [{ label: t("prompt") }] : []),
      ...SOURCE_KEYS.filter(key => draft.sources[key] !== committed.sources[key])
        .map(key => ({ label: t(`source_${key}`) })),
      ...(draft.maxOutputTokens !== committed.maxOutputTokens ? [{ label: t("maxTokens") }] : []),
    ] : [];
    const invalidPrompt = draft ? promptError(draft) : null;
    const hostDraft = useSettingsDraft({
      dirty: changes.length > 0,
      changes,
      errors: invalidPrompt ? 1 : 0,
      onInvalid: () => {
        if (invalidPrompt) setError(t(invalidPrompt, { limit: String(MAX_PROMPT_CHARS) }));
      },
      save: () => save(true),
      reset: () => {
        if (!committed) return;
        draftRef.current = committed;
        setDraft(committed);
        setPreview(null);
        setError(null);
      },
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
        const changed = changes.length > 0 ? await persist() : false;
        // 设置变了就共享自动生成；没变就是用户主动要重新生成。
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
      }, true);

    const showPreview = () =>
      execute(async () => {
        setPreview(null);
        if (!draftRef.current) return;
        setPreview(await engine.preview(draftRef.current));
        await refreshPermissions();
      });

    if (!draft) {
      return error
        ? <p className="today-ai-settings__error" role="alert">{error}</p>
        : <Loading label={t("loading")} minHeight={80} />;
    }

    return (
      <div className="today-ai-settings">
        <label className="today-ai-settings__field">
          <span className="today-ai-settings__label">{t("titleLabel")}</span>
          <Input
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
            aria-invalid={Boolean(invalidPrompt)}
            maxLength={MAX_PROMPT_CHARS}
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
          <div>
            {SOURCE_KEYS.map(key => (
              <SettingRow key={key} title={t(`source_${key}`)}>
                <div className="today-ai-settings__controls">
                  {draft.sources[key] && permissions !== null && permissions[key] !== "granted" ? (
                    <Button size="sm" variant="ghost" disabled={working} onClick={() => void grant(key)}>
                      {t("grant")}
                    </Button>
                  ) : null}
                  <Switch
                    aria-label={t(`source_${key}`)}
                    checked={draft.sources[key]}
                    disabled={working}
                    onCheckedChange={value => toggleSource(key, value)}
                  />
                </div>
              </SettingRow>
            ))}
            <SettingRow title={t("maxTokens")} description={t("maxTokensHint")}>
              <NumberInput
                aria-label={t("maxTokens")}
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
            </SettingRow>
          </div>
        </div>

        {error ? (
          <p className="today-ai-settings__error" role="alert">
            {error}
          </p>
        ) : null}

        <div className="today-ai-settings__actions">
          {!hostDraft && (
            <Button onClick={() => void save()} disabled={working || changes.length === 0 || Boolean(invalidPrompt)}>
              {t("save")}
            </Button>
          )}
          <Button variant="secondary" disabled={working || Boolean(invalidPrompt)} onClick={() => void regenerate()}>
            {t("generateNow")}
          </Button>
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
          <ConfirmDialog
            open={clearConfirm}
            onOpenChange={setClearConfirm}
            title={t("clearConfirm")}
            description={t("historyPrivacy")}
            confirmText={t("clearHistory")}
            cancelText={t("cancel")}
            danger
            onConfirm={clear}
          />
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
