/* eslint-disable react-refresh/only-export-components -- 插件入口默认导出插件定义。 */
import { definePlugin, type DisplayText, type Disposable } from "@tau/plugins";
import { createEngine } from "./engine";
import { createTodayPanel } from "./TodayPanel";
import { createSettingsPage } from "./SettingsPage";
import { messages } from "./i18n";
import "./styles.css";

declare const __PLUGIN_META__: { id: string; name: string; version: string };

export default definePlugin({
  ...__PLUGIN_META__,
  i18n: messages,
  create: () => ({
    activate(context) {
      // 引擎只属于这次激活：插件停用即失效，不把 context 缓存到下次启用
      const engine = createEngine(context);

      const settings = context.settings.register({
        id: "today-block",
        title: messages.ref("settingsTitle"),
        description: messages.ref("settingsDescription"),
        component: createSettingsPage(engine),
      });

      const openSettings = () => void settings.open();

      // 宿主的 title 是注册时的闭包值（get title(){return a.title}），外部改不了；
      // 设置里的标题变了就 dispose 旧的、用同一个 id 重新注册，位置由宿主保留。
      const fallbackTitle = messages.ref("defaultPanelTitle");
      let panel: Disposable | null = null;
      const mountPanel = (title: DisplayText) => {
        panel?.dispose();
        panel = context.home.registerPanel({
          id: "today-ai-block",
          title,
          component: createTodayPanel(engine, openSettings),
          size: "wide",
          action: { title: messages.ref("openSettings"), run: openSettings },
        });
      };

      mountPanel(fallbackTitle);

      // 订阅设置变更：标题改了才重挂面板，避免每次保存都重建组件。
      // 用同样的 id 重新注册，宿主的显示位置由用户偏好保留。
      let currentTitle = "";
      const applyTitle = (raw: string) => {
        const decided = raw.trim();
        if (decided === currentTitle) return;
        currentTitle = decided;
        mountPanel(decided || fallbackTitle);
      };
      const unsubscribe = engine.subscribe(next => applyTitle(next.title));

      // 激活时把已保存的标题补上，重启后不会退回默认标题
      void engine.loadSettings().then(saved => {
        if (!context.signal.aborted) applyTitle(saved.title);
      });
      context.register({
        dispose() {
          unsubscribe();
          panel?.dispose();
          panel = null;
        },
      });

      // 命令面板里的两条操作；手机没有命令面板，主要功能仍然在首页面板里
      context.commands.register({
        id: "generate-now",
        title: messages.ref("generateNow"),
        run: async () => {
          try {
            await engine.generate();
          } catch (error) {
            return error instanceof Error ? error.message : String(error);
          }
          return null;
        },
      });

      context.commands.register({
        id: "open-settings",
        title: messages.ref("openSettingsFull"),
        run: async () => {
          await settings.open();
          return null;
        },
      });
    },
  }),
});
