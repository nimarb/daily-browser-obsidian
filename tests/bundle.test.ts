import { expect, test } from "bun:test";
import { runInNewContext } from "node:vm";
import { fileURLToPath } from "node:url";
import moment from "moment";

test("the published entry loads with only Obsidian and restores a hidden navigator through its command", async () => {
  const root = fileURLToPath(new URL("../", import.meta.url));
  const build = Bun.spawnSync([process.execPath, "run", "build"], {
    cwd: root,
  });
  if (build.exitCode !== 0) throw new Error(build.stderr.toString());

  const prefs = new Map([["daily-browser:hidden", true]]);
  const commands = new Map<
    string,
    { checkCallback: (checking: boolean) => boolean }
  >();
  class Plugin {
    app = {
      loadLocalStorage: (key: string) => prefs.get(key),
      saveLocalStorage: (key: string, value: boolean) => prefs.set(key, value),
      workspace: {
        onLayoutReady: (cb: () => void) => cb(),
        on: () => ({}),
        getLeavesOfType: () => [],
      },
      vault: { on: () => ({}) },
    };
    loadData() {
      return Promise.resolve(null);
    }
    registerEvent() {}
    addSettingTab() {}
    addCommand(command: {
      id: string;
      checkCallback: (checking: boolean) => boolean;
    }) {
      commands.set(command.id, command);
    }
  }
  const host = { moment, Plugin, Modal: class {}, PluginSettingTab: class {} };
  const module = {
    exports: {} as {
      default?: new () => { onload: () => Promise<void>; onunload: () => void };
    },
  };
  runInNewContext(
    await Bun.file(new URL("../main.js", import.meta.url)).text(),
    {
      module,
      exports: module.exports,
      require: (id: string) => {
        if (id !== "obsidian")
          throw Error("Unexpected runtime dependency: " + id);
        return host;
      },
    },
  );
  const Entry = module.exports.default;
  if (!Entry) throw Error("Missing Obsidian plugin export");
  const plugin = new Entry();
  await plugin.onload();
  const show = commands.get("show-navigator")!;
  expect(show.checkCallback(true)).toBe(true);
  expect(show.checkCallback(false)).toBe(true);
  expect(prefs.get("daily-browser:hidden")).toBe(false);
  expect(show.checkCallback(true)).toBe(false);
  plugin.onunload();
});
