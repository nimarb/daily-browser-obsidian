import {
  MarkdownView,
  Modal,
  Notice,
  Plugin,
  PluginSettingTab,
  Setting,
  TFile,
  TFolder,
  Vault,
  View,
  type SettingDefinition,
  type WorkspaceLeaf,
  type TAbstractFile,
} from "obsidian";
import type { Moment } from "moment";
import {
  moment,
  dayPath,
  defaultWeeklyPattern,
  JournalIndex,
  type JournalLocation,
  parseDay,
  weeklyPath,
} from "./calendar";
import {
  createDailyNote,
  dailyLocation,
  prepareCreation,
  type Creation,
} from "./daily-notes";
import { Navigator } from "./navigator";

const hiddenKey = "daily-browser:hidden";
const invalidPattern =
  "Use a vault-relative .md path with {weekYear} and {week} as the available placeholders.";

class CreateDialog extends Modal {
  constructor(
    private plugin: DailyBrowser,
    private approved: Creation,
    private create: () => void,
  ) {
    super(plugin.app);
  }
  onOpen() {
    this.setTitle("Create daily note?");
    const paths = this.contentEl.createEl("dl", {
      cls: "daily-browser-create-paths",
    });
    paths.createEl("dt", { text: "Daily note" });
    paths.createEl("dd", { text: this.approved.path });
    paths.createEl("dt", { text: "Template" });
    paths.createEl("dd", {
      text: this.approved.template?.path ?? "None (blank note)",
    });
    new Setting(this.contentEl)
      .addButton((b) => b.setButtonText("Cancel").onClick(() => this.close()))
      .addButton((b) =>
        b
          .setButtonText("Create daily note")
          .setCta()
          .onClick(() => {
            this.close();
            this.create();
          }),
      );
  }
  onClose() {
    if (this.plugin.dialog === this) this.plugin.dialog = undefined;
    this.contentEl.empty();
  }
}

class BrowserSettings extends PluginSettingTab {
  constructor(private plugin: DailyBrowser) {
    super(plugin.app, plugin);
  }
  getSettingDefinitions(): SettingDefinition[] {
    return [
      {
        name: "Weekly note path",
        render: (row) => {
          const view = this.app.workspace.getActiveViewOfType(MarkdownView);
          const location = dailyLocation(this.app);
          const date =
            (view?.file && location && parseDay(view.file.path, location)) ||
            moment();
          let saved = this.plugin.pattern;
          let draft = saved;
          const preview = () => {
            if (!draft) {
              row.setDesc("Weekly note links are off.");
              return;
            }
            const path = weeklyPath(draft, date);
            row.setDesc(
              path
                ? date.format("LL") +
                    " → " +
                    path +
                    (this.app.vault.getFileByPath(path)
                      ? " · Note exists"
                      : " · No note")
                : invalidPattern,
            );
          };
          row.addText((t) =>
            t
              .setPlaceholder(defaultWeeklyPattern)
              .setValue(draft)
              .onChange((value) => {
                draft = value;
                preview();
              }),
          );
          row.addButton((b) =>
            b.setButtonText("Save").onClick(async () => {
              if (draft && !weeklyPath(draft, date)) {
                new Notice(invalidPattern);
                return;
              }
              try {
                const value = draft;
                await this.plugin.syncPattern({ value, expected: saved });
                saved = value;
                preview();
              } catch (error) {
                new Notice(
                  error instanceof Error
                    ? error.message
                    : "Could not save the weekly note path.",
                );
              }
            }),
          );
          preview();
        },
      },
    ];
  }
}

export default class DailyBrowser extends Plugin {
  pattern = defaultWeeklyPattern;
  dialog?: CreateDialog;
  private saving = Promise.resolve();
  private alive = false;
  private ready = false;
  private hidden = false;
  private index?: JournalIndex;
  private strips = new Map<MarkdownView, Navigator>();
  private weeklyTargets = new Set<string>();
  private frame?: number;
  private pending = new Map<string, Promise<TFile | null>>();

  async onload() {
    this.alive = true;
    await this.onExternalSettingsChange();
    if (!this.alive) return;
    this.hidden = this.app.loadLocalStorage(hiddenKey) === true;
    this.addSettingTab(new BrowserSettings(this));
    this.addCommand({
      id: "show-navigator",
      name: "Show daily note navigator",
      checkCallback: (checking) => {
        if (!this.hidden) return false;
        if (!checking) this.setHidden(false);
        return true;
      },
    });
    for (const [id, name, direction] of [
      ["previous", "Previous daily note", 0],
      ["next", "Next daily note", 1],
    ] as const) {
      this.addCommand({
        id,
        name,
        checkCallback: (checking) => {
          const view = this.app.workspace.getActiveViewOfType(MarkdownView);
          const location = dailyLocation(this.app);
          if (!view?.file || !location) return false;
          const day = parseDay(view.file.path, location);
          const key = day && this.journal(location).neighbors(day)[direction];
          if (!key) return false;
          if (!checking) this.visit(view.leaf, moment(key, "YYYY-MM-DD", true));
          return true;
        },
      });
    }
    this.addCommand({
      id: "today",
      name: "Go to today",
      checkCallback: (checking) => {
        if (!dailyLocation(this.app)) return false;
        if (!checking) this.visit(this.app.workspace.getLeaf(false), moment());
        return true;
      },
    });
    this.app.workspace.onLayoutReady(() => {
      if (!this.alive) return;
      this.ready = true;
      const ws = this.app.workspace,
        vault = this.app.vault;
      this.registerEvent(ws.on("layout-change", () => this.schedule()));
      this.registerEvent(ws.on("active-leaf-change", () => this.schedule()));
      this.registerEvent(ws.on("file-open", () => this.schedule()));
      this.registerEvent(vault.on("create", (f) => this.changed(f)));
      this.registerEvent(
        vault.on("delete", (f) => this.changed(f, f.path, true)),
      );
      this.registerEvent(vault.on("rename", (f, old) => this.changed(f, old)));
      this.refresh();
    });
  }

  onunload() {
    this.alive = false;
    if (this.frame !== undefined) window.cancelAnimationFrame(this.frame);
    this.clearNavigator();
    this.dialog?.close();
  }

  onExternalSettingsChange() {
    return this.syncPattern();
  }

  syncPattern(change?: { value: string; expected: string }) {
    const task = this.saving.then(async () => {
      const raw: unknown = await this.loadData();
      const data: Record<string, unknown> =
        raw && typeof raw === "object" && !Array.isArray(raw)
          ? { ...(raw as Record<string, unknown>) }
          : {};
      const value = data.weeklyPattern;
      const saved =
        value === undefined
          ? defaultWeeklyPattern
          : typeof value === "string"
            ? value
            : "";
      if (change) {
        if (change.value && !weeklyPath(change.value, moment()))
          throw new Error(invalidPattern);
        if (saved !== change.expected && saved !== change.value)
          throw new Error(
            "The weekly note path changed on disk. Reopen settings to review the new value.",
          );
        if (value !== change.value) {
          data.weeklyPattern = change.value;
          await this.saveData(data);
        }
      }
      const pattern = change?.value ?? saved;
      if (this.pattern !== pattern) {
        this.pattern = pattern;
        this.schedule();
      }
    });
    this.saving = task.catch(() => {});
    return task;
  }

  private clearNavigator() {
    this.index = undefined;
    for (const strip of this.strips.values()) strip.destroy();
    this.strips.clear();
    this.weeklyTargets.clear();
  }

  private setHidden(hidden: boolean) {
    this.app.saveLocalStorage(hiddenKey, hidden);
    this.hidden = hidden;
    if (hidden) {
      this.clearNavigator();
      this.dialog?.close();
    } else this.refresh();
  }

  private journal(location: JournalLocation) {
    if (this.index?.matches(location)) return this.index;
    const index = new JournalIndex(location);
    const folder = location.folder
      ? this.app.vault.getFolderByPath(location.folder)
      : this.app.vault.getRoot();
    if (folder) {
      const collect = (child: TAbstractFile) => {
        if (child instanceof TFile) index.update(child.path, true);
      };
      if (index.nested) Vault.recurseChildren(folder, collect);
      else folder.children.forEach(collect);
    }
    this.index = index;
    return index;
  }

  private changed(file: TAbstractFile, oldPath?: string, deleted = false) {
    if (this.hidden) {
      this.index = undefined;
      return;
    }
    const changed = this.updateIndex(file, oldPath, deleted);
    // Without a strip, only a rename can turn the open note into a daily note.
    if (this.strips.size ? changed : oldPath && !deleted) this.schedule();
  }

  private updateIndex(
    file: TAbstractFile,
    oldPath: string | undefined,
    deleted: boolean,
  ) {
    const index = this.index;
    if (!index) return false;
    if (file instanceof TFolder) {
      const paths = oldPath ? [file.path, oldPath] : [file.path];
      const root = index.location.folder;
      const affectsJournal = paths.some(
        (p) =>
          p === root ||
          root.startsWith(p + "/") ||
          (index.nested && (!root || p.startsWith(root + "/"))),
      );
      const affectsWeek = paths.some((p) =>
        [...this.weeklyTargets].some((target) => target.startsWith(p + "/")),
      );
      if (affectsJournal) this.index = undefined;
      return affectsJournal || affectsWeek;
    }
    let changed = false;
    if (oldPath) changed = index.update(oldPath, false);
    if (!deleted) changed = index.update(file.path, true) || changed;
    return (
      changed ||
      this.weeklyTargets.has(file.path) ||
      (oldPath !== undefined && this.weeklyTargets.has(oldPath))
    );
  }

  private schedule() {
    if (!this.ready || !this.alive || this.hidden || this.frame !== undefined)
      return;
    this.frame = window.requestAnimationFrame(() => {
      this.frame = undefined;
      this.refresh();
    });
  }

  private refresh() {
    if (!this.alive || !this.ready || this.hidden) return;
    const location = dailyLocation(this.app);
    if (!location) {
      this.clearNavigator();
      return;
    }
    const open = new Set<MarkdownView>();
    this.weeklyTargets.clear();
    for (const leaf of this.app.workspace.getLeavesOfType("markdown")) {
      const view = leaf.view;
      if (!(view instanceof MarkdownView) || !view.file) continue;
      const day = parseDay(view.file.path, location);
      if (!day) continue;
      open.add(view);
      let strip = this.strips.get(view);
      if (!strip) {
        strip = new Navigator(view, {
          hide: () => this.setHidden(true),
          day: (date) => this.visit(leaf, date),
          weekly: (path) => {
            const f = this.app.vault.getFileByPath(path);
            if (f) this.open(leaf, f);
            else this.schedule();
          },
        });
        this.strips.set(view, strip);
      }
      const path = weeklyPath(this.pattern, day);
      if (path) this.weeklyTargets.add(path);
      const start = day.clone().startOf("isoWeek");
      const days = Array.from({ length: 7 }, (_, i) => {
        const date = start.clone().add(i, "days");
        const path = dayPath(date, location);
        return {
          date,
          exists: !!path && !!this.app.vault.getFileByPath(path),
        };
      });
      const [previous, next] = this.journal(location).neighbors(day);
      strip.render({
        day,
        days,
        previous,
        next,
        weeklyFile:
          path && this.app.vault.getFileByPath(path) ? path : undefined,
      });
    }
    for (const [view, strip] of this.strips)
      if (!open.has(view)) {
        strip.destroy();
        this.strips.delete(view);
      }
  }

  private open(leaf: WorkspaceLeaf, file: TFile) {
    if (leaf.view instanceof MarkdownView && leaf.view.file === file) return;
    void leaf
      .openFile(file)
      .catch(() => new Notice("Could not open the note."));
  }

  private visit(leaf: WorkspaceLeaf, date: Moment) {
    const location = dailyLocation(this.app);
    if (!location) return;
    const path = dayPath(date, location);
    if (!path) {
      new Notice(
        "The Daily Notes format must identify this date with a valid Markdown path.",
      );
      return;
    }
    const file = this.app.vault.getFileByPath(path);
    if (file) {
      this.open(leaf, file);
      return;
    }
    const view = leaf.view,
      source = view instanceof MarkdownView ? view.file : null;
    const current = () => {
      const config = dailyLocation(this.app);
      return (
        this.alive &&
        this.app.workspace.getActiveViewOfType(View) === view &&
        view.containerEl.isConnected &&
        leaf.view === view &&
        (!(view instanceof MarkdownView) || view.file === source) &&
        config?.folder === location.folder &&
        config.format === location.format
      );
    };
    this.dialog?.close();
    let approved: Creation;
    try {
      approved = prepareCreation(this.app, path);
    } catch (error) {
      new Notice(
        error instanceof Error
          ? error.message
          : "Could not resolve the daily note template.",
      );
      return;
    }
    this.dialog = new CreateDialog(this, approved, () => {
      if (!current()) return;
      let job = this.pending.get(path);
      if (!job) {
        job = createDailyNote(
          this.app,
          date,
          location,
          approved,
          current,
        ).finally(() => this.pending.delete(path));
        this.pending.set(path, job);
      }
      void job
        .then((result) => {
          if (result && current()) this.open(leaf, result);
        })
        .catch(
          (error) =>
            new Notice(
              error instanceof Error
                ? error.message
                : "Could not create the daily note.",
            ),
        );
    });
    this.dialog.open();
  }
}
