import { moment as hostMoment } from "obsidian";
import type momentFactory from "moment";
import type { Moment } from "moment";

// The host provides the callable Moment factory. Its SDK declares a module namespace.
export const moment = hostMoment as unknown as typeof momentFactory;

export type JournalLocation = { folder: string; format: string };
export const defaultWeeklyPattern = "pages/{weekYear}-cw{week}.md";

export function safeNotePath(path: string): boolean {
  for (let i = 0; i < path.length; i++) {
    const code = path.charCodeAt(i);
    if (code < 32 || code === 127) return false;
  }
  return (
    path.endsWith(".md") &&
    path
      .split("/")
      .every(
        (part) =>
          part.length > 0 &&
          part.trim() === part &&
          !part.startsWith(".") &&
          !/[\\:*?"<>|]/u.test(part),
      )
  );
}

export function weeklyPath(pattern: string, day: Moment): string | null {
  const path = pattern
    .replaceAll("{weekYear}", day.format("GGGG"))
    .replaceAll("{week}", day.format("WW"));
  return !/[{}]/.test(path) && safeNotePath(path) ? path : null;
}

function formatPath(day: Moment, location: JournalLocation): string {
  return (
    (location.folder ? location.folder + "/" : "") +
    day.format(location.format) +
    ".md"
  );
}

export function parseDay(
  path: string,
  location: JournalLocation,
): Moment | null {
  const prefix = location.folder ? location.folder + "/" : "";
  if (!path.startsWith(prefix) || !safeNotePath(path)) return null;
  const text = path.slice(prefix.length, -3);
  const day = moment(text, location.format, true);
  if (!day.isValid() || formatPath(day, location) !== path) return null;
  // Month- and week-only formats can parse, but several days share one file.
  if (
    day.clone().add(1, "day").format(location.format) === text ||
    day.clone().subtract(1, "day").format(location.format) === text
  )
    return null;
  return day;
}

export function dayPath(day: Moment, location: JournalLocation): string | null {
  const path = formatPath(day, location);
  return parseDay(path, location)?.isSame(day, "day") ? path : null;
}

export class JournalIndex {
  private days = new Set<string>();
  private sorted: string[] | undefined;
  private readonly builtOn = moment();
  readonly nested: boolean;
  constructor(readonly location: JournalLocation) {
    // Includes locale formats such as L that expand to a path containing slashes.
    this.nested = this.builtOn.format(location.format).includes("/");
  }

  matches(location: JournalLocation) {
    // Formats that omit the year or use localized dates depend on this context.
    return (
      this.location.folder === location.folder &&
      this.location.format === location.format &&
      this.builtOn.locale() === moment.locale() &&
      this.builtOn.isSame(moment(), "day")
    );
  }

  update(path: string, exists: boolean): boolean {
    const key = parseDay(path, this.location)?.format("YYYY-MM-DD");
    if (!key || this.days.has(key) === exists) return false;
    if (exists) this.days.add(key);
    else this.days.delete(key);
    this.sorted = undefined;
    return true;
  }

  neighbors(day: Moment): [string | undefined, string | undefined] {
    const sorted = (this.sorted ??= Array.from(this.days).sort());
    const key = day.format("YYYY-MM-DD");
    let low = 0,
      high = sorted.length;
    while (low < high) {
      const mid = Math.floor((low + high) / 2);
      if (sorted[mid]! < key) low = mid + 1;
      else high = mid;
    }
    return [sorted[low - 1], sorted[sorted[low] === key ? low + 1 : low]];
  }
}

// Bound both the source read and the rendered Markdown on mobile.
const maxTemplateBytes = 256 * 1024;
const maxJournalBytes = 1024 * 1024;

export function checkTemplateSize(bytes: number) {
  if (bytes > maxTemplateBytes)
    throw new Error("Daily note templates must fit within 256 KiB.");
}

export function applyDailyTemplate(
  text: string,
  day: Moment,
  title: string,
  time: Moment,
  dateFormat: string,
  timeFormat: string,
): string {
  const utf8 = new TextEncoder();
  checkTemplateSize(text.length);
  checkTemplateSize(utf8.encode(text).byteLength);
  const parts: string[] = [];
  let end = 0;
  let bytes = 0;
  function append(piece: string) {
    bytes += utf8.encode(piece).byteLength;
    if (bytes > maxJournalBytes)
      throw new Error("The expanded daily note exceeds 1 MiB.");
    parts.push(piece);
  }
  for (const match of text.matchAll(
    /\{\{(title|date|time)(?::([^{}]+))?\}\}/gi,
  )) {
    const [token, key, customFormat] = match;
    append(text.slice(end, match.index));
    if (key!.toLowerCase() === "title") {
      append(customFormat ? token : title);
    } else {
      const isDate = key!.toLowerCase() === "date";
      const format = customFormat || (isDate ? dateFormat : timeFormat);
      // Moment builds its intermediate output before we can measure that output.
      if (typeof format !== "string" || format.length > 1024)
        throw new Error(
          "Use a date or time format of at most 1,024 characters.",
        );
      append((isDate ? day : time).format(format));
    }
    end = match.index + token.length;
  }
  append(text.slice(end));
  return parts.join("");
}
