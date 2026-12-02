/**
 * 设置页：标题、提示词、数据来源开关、输出长度，以及授权状态与历史。
 * 面板与设置共用同一个引擎，保存后回到面板即生效（签名变了会自动重做）。
 */
import { useEffect, useState } from "react";
import { PluginPermissionError, useI18n, type PluginSettingsProps } from "@tau/plugins";
import { Button, NumberInput, Switch, Textarea } from "@tau/ui";
import type { TodayEngine } from "./engine";
import { messages } from "./i18n";
import {
  MAX_OUTPUT_TOKENS,
  SOURCE_KEYS,
  SOURCE_PERMISSIONS,
  type HistoryEntry,
  type SourceKey,
  type TodayBlockSettings,
} from "./settings";

type PermissionMap = Record<SourceKey, "granted" | "prompt" | "denied">;

export function createSettingsPage(engine: TodayEngine) {
  return function SettingsPage({ context }: PluginSettingsProps) {
    const { t } = useI18n(messages);
    const [draft, setDraft] = useState<TodayBlockSettings | null>(null);
    const [saveState, setSaveState] = useState<"idle" | "saving" | "saved">("idle");
    const [permissions, setPermissions] = useState<PermissionMap | null>(null);
    const [history, setHistory] = useState<HistoryEntry[]>([]);
    const [error, setError] = useState<string | null>(null);

    useEffect(() => {
      void (async () => {
        setDraft(await engine.loadSettings());
        setHistory(await engine.loadHistory());
      })();
    }, []);

    const refreshPermissions = async () => {
      const next = {} as PermissionMap;
      for (const key of SOURCE_KEYS) {
        next[key] = await context.permissions.query(SOURCE_PERMISSIONS[key]);
      }
      setPermissions(next);
    };

    useEffect(() => {
      void refreshPermissions();
    }, []);

    const update = (patch: Partial<TodayBlockSettings>) => {
      setDraft(current => (current ? { ...current, ...patch } : current));
      setSaveState("idle");
    };

    const toggleSource = (key: SourceKey, value: boolean) => {
      setDraft(current =>
        current ? { ...current, sources: { ...current.sources, [key]: value } } : current,
      );
      setSaveState("idle");
    };

    const save = async () => {
      if (!draft) return;
      setError(null);
      setSaveState("saving");
      try {
        await engine.saveSettings(draft);
        setSaveState("saved");
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : String(cause));
        setSaveState("idle");
      }
    };

    const grant = async (key: SourceKey) => {
      const granted = await context.permissions.request([SOURCE_PERMISSIONS[key]]);
      if (!granted) {
        setError(t("permissionDenied"));
      }
      await refreshPermissions();
    };

    const regenerate = async () => {
      setError(null);
      try {
        await engine.generate();
        setHistory(await engine.loadHistory());
        await refreshPermissions();
      } catch (cause) {
        if (cause instanceof PluginPermissionError) {
          setError(t("permissionDenied"));
          await refreshPermissions();
          return;
        }
        setError(cause instanceof Error ? cause.message : String(cause));
      }
    };

    if (!draft) return <p>{t("loading")}</p>;

    return (
      <div className="today-ai-settings">
        <label className="today-ai-settings__field">
          <span className="today-ai-settings__label">{t("titleLabel")}</span>
          <Textarea
            rows={2}
            maxLength={40}
            value={draft.title}
            placeholder={t("defaultPanelTitle")}
            onChange={event => update({ title: event.target.value })}
            onBlur={() => void save()}
          />
        </label>

        <label className="today-ai-settings__field">
          <span className="today-ai-settings__label">{t("prompt")}</span>
          <Textarea
            rows={6}
            value={draft.prompt}
            placeholder={t("promptPlaceholder")}
            onChange={event => update({ prompt: event.target.value })}
          />
          <span className="today-ai-settings__hint">{t("promptHint")}</span>
        </label>

        <div className="today-ai-settings__field">
          <span className="today-ai-settings__label">{t("sources")}</span>
          <span className="today-ai-settings__hint">{t("sourcesHint")}</span>
          {SOURCE_KEYS.map(key => (
            <div key={key} className="today-ai-settings__row">
              <Switch
                checked={draft.sources[key]}
                onCheckedChange={value => toggleSource(key, value)}
                label={t(`source_${key}`)}
              />
              {permissions?.[key] === "denied" && (
                <Button size="sm" variant="ghost" onClick={() => void grant(key)}>
                  {t("grant")}
                </Button>
              )}
            </div>
          ))}
        </div>

        <label className="today-ai-settings__field">
          <span className="today-ai-settings__label">{t("maxTokens")}</span>
          <NumberInput
            value={draft.maxOutputTokens}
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

        {error && (
          <p className="today-ai-settings__error" role="alert">
            {error}
          </p>
        )}

        <div className="today-ai-settings__actions">
          <Button onClick={() => void save()} loading={saveState === "saving"}>
            {t("save")}
          </Button>
          <Button variant="secondary" onClick={() => void regenerate()}>
            {t("generateNow")}
          </Button>
          {saveState === "saved" && <span className="today-ai-settings__hint">{t("saved")}</span>}
        </div>

        {history.length > 0 && (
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
        )}
      </div>
    );
  };
}
