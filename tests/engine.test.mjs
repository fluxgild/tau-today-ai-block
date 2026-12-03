import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { build } from "esbuild";

const { outputFiles } = await build({
  entryPoints: ["src/engine.ts"],
  bundle: true,
  platform: "node",
  format: "esm",
  write: false,
  plugins: [{
    name: "tau-host-test-double",
    setup(build) {
      build.onResolve({ filter: /^@tau\/plugins$/ }, () => ({ path: "host", namespace: "mock" }));
      build.onLoad({ filter: /.*/, namespace: "mock" }, () => ({
        contents: "export class PluginPermissionError extends Error {}",
      }));
    },
  }],
});
const { createEngine, promptError } = await import(
  "data:text/javascript;base64," + Buffer.from(outputFiles[0].contents).toString("base64")
);
const english = JSON.parse(await readFile("src/locales/en-US.json", "utf8"));

function setup(locale = english) {
  const storage = new Map();
  const controller = new AbortController();
  const prompts = [];
  const engine = createEngine({
    signal: controller.signal,
    storage: {
      get: async key => storage.get(key),
      set: async (key, value) => { storage.set(key, value); },
    },
    i18n: { t: (key, values = {}) => (locale[key] ?? key).replace(/\{\{(\w+)\}\}/g, (_, name) => values[name]) },
    permissions: { query: async () => "denied" },
    ai: {
      requestCapability: async () => ({
        chat: async options => {
          prompts.push(JSON.parse(options.messages[1].content).userRequest);
          return { text: "A daily result." };
        },
      }),
    },
  });
  return { engine, controller, prompts, storage };
}

test("a genuine cache miss signals generation once; cache hits do not signal or call the model", async () => {
  const { engine, prompts } = setup();
  let generating = 0;
  const made = await engine.ensureToday(() => generating++);
  assert.equal(made.text, "A daily result.");
  const cached = await engine.ensureToday(() => generating++);
  assert.deepEqual(cached, made);
  assert.equal(generating, 1);
  assert.equal(prompts.length, 1);
});

test("clear stays empty on foreground-style refresh, until manual generation", async () => {
  const { engine, prompts } = setup();
  await engine.ensureToday();
  await engine.clearHistory();
  await assert.doesNotReject(async () => {
    assert.equal(await engine.ensureToday(() => assert.fail("must not show generating")), null);
  });
  assert.equal(prompts.length, 1);
  assert.deepEqual(await engine.loadHistory(), []);
  await engine.generate();
  assert.equal(prompts.length, 2);
});

test("new prompts use the current locale; custom saved text is unchanged", async () => {
  const { engine, prompts } = setup();
  const settings = await engine.loadSettings();
  assert.equal(settings.prompt, english.defaultPrompt);
  assert.deepEqual(settings.sources, { todos: false, calendar: false, cards: false });
  await engine.saveSettings({ ...settings, prompt: "自訂原文" });
  await engine.generate();
  assert.equal(prompts[0], "自訂原文");
});

test("empty or overlong prompts fail with localized validation and do not send AI input", async () => {
  const { engine, prompts } = setup();
  const settings = await engine.loadSettings();
  assert.equal(promptError({ ...settings, prompt: "   " }), "errorPromptRequired");
  await assert.rejects(engine.saveSettings({ ...settings, prompt: "   " }), { message: english.errorPromptRequired });
  await assert.rejects(engine.saveSettings({ ...settings, prompt: "x".repeat(4001) }), /4000/);
  assert.equal(prompts.length, 0);
});
