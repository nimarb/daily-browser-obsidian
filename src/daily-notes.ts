import { normalizePath, TFile, TFolder, type App } from "obsidian";
import type { Moment } from "moment";
import {
  moment,
  applyDailyTemplate,
  checkTemplateSize,
  dayPath,
  safeNotePath,
  type JournalLocation,
} from "./calendar";

type CoreOptions = {
  folder?: string;
  format?: string;
  template?: string;
  dateFormat?: string;
  timeFormat?: string;
};
type CorePlugin = { enabled: boolean; instance?: { options?: CoreOptions } };

// Obsidian currently exposes the core Daily Notes configuration only on its plugin instance.
function core(app: App, id: string): CorePlugin | undefined {
  return (
    app as App & {
      internalPlugins?: { getPluginById?(id: string): CorePlugin | undefined };
    }
  ).internalPlugins?.getPluginById?.(id);
}

export function dailyLocation(app: App): JournalLocation | null {
  const plugin = core(app, "daily-notes");
  if (!plugin?.enabled || !plugin.instance) return null;
  const options = plugin.instance.options ?? {};
  if (
    (options.folder != null && typeof options.folder !== "string") ||
    (options.format != null && typeof options.format !== "string")
  )
    return null;
  const raw = options.folder || app.fileManager.getNewFileParent("").path;
  const folder = normalizePath(raw);
  return {
    folder: folder === "/" ? "" : folder,
    format: options.format || "YYYY-MM-DD",
  };
}

function configuredTemplate(app: App): TFile | null {
  const setting = core(app, "daily-notes")?.instance?.options?.template;
  if (setting == null || setting === "") return null;
  if (typeof setting !== "string")
    throw new Error("Check the template path in Daily Notes settings.");
  const path = setting.endsWith(".md") ? setting : setting + ".md";
  if (!safeNotePath(path))
    throw new Error(
      "Use a vault-relative Markdown template path in Daily Notes settings.",
    );
  const file = app.vault.getFileByPath(path);
  if (!file) throw new Error("The configured daily note template is missing.");
  return file;
}

export function prepareCreation(app: App, path: string) {
  const file = configuredTemplate(app);
  const template = file
    ? { file, path: file.path, size: file.stat.size, mtime: file.stat.mtime }
    : null;
  return { path, template };
}

export type Creation = ReturnType<typeof prepareCreation>;

export async function createDailyNote(
  app: App,
  day: Moment,
  location: JournalLocation,
  approved: Creation,
  current: () => boolean,
): Promise<TFile | null> {
  const { path, template } = approved;
  if (dayPath(day, location) !== path)
    throw new Error(
      "The daily note destination changed. Select the day again to review it.",
    );
  const found = app.vault.getFileByPath(path);
  if (found) return found;
  if (location.folder && !app.vault.getFolderByPath(location.folder))
    throw new Error("The configured Daily Notes folder is missing.");

  function stillApproved() {
    if (!current()) return false;
    const file = configuredTemplate(app);
    if (
      file !== (template?.file ?? null) ||
      (file &&
        template &&
        (file.path !== template.path ||
          file.stat.mtime !== template.mtime ||
          file.stat.size !== template.size))
    )
      throw new Error(
        "The daily note template changed. Select the day again to review it.",
      );
    return true;
  }
  if (!stillApproved()) return null;
  let content = "";
  if (template) {
    checkTemplateSize(template.size);
    const source = await app.vault.cachedRead(template.file);
    if (!stillApproved()) return null;
    const formats = core(app, "templates")?.instance?.options;
    content = applyDailyTemplate(
      source,
      day,
      path.split("/").pop()!.slice(0, -3),
      moment(),
      formats?.dateFormat || "YYYY-MM-DD",
      formats?.timeFormat || "HH:mm",
    );
  }

  // A date format can add subfolders, for example YYYY/MM/YYYY-MM-DD.
  const segments = path.split("/").slice(0, -1);
  let parent = "";
  for (const segment of segments) {
    parent = parent ? parent + "/" + segment : segment;
    const existing = app.vault.getAbstractFileByPath(parent);
    if (existing instanceof TFolder) continue;
    if (existing)
      throw new Error("A file occupies the daily note folder path.");
    if (!stillApproved()) return null;
    try {
      await app.vault.createFolder(parent);
    } catch (error) {
      if (!app.vault.getFolderByPath(parent)) throw error;
    }
  }
  if (!stillApproved()) return null;
  const arrived = app.vault.getFileByPath(path);
  if (arrived) return arrived;
  try {
    return await app.vault.create(path, content);
  } catch (error) {
    const synced = app.vault.getFileByPath(path);
    if (synced) return synced;
    throw error;
  }
}
