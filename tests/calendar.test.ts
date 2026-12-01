import { expect, mock, test } from "bun:test";
import moment from "moment";

class Folder {}
mock.module("obsidian", () => ({
  moment,
  normalizePath: (p: string) => p,
  TFile: class {},
  TFolder: Folder,
}));

const { applyDailyTemplate, dayPath, JournalIndex, parseDay, weeklyPath } =
  await import("../src/calendar");
const { createDailyNote, prepareCreation } = await import("../src/daily-notes");
const journal = { folder: "journals", format: "YYYY-MM-DD" };
const day = moment("2026-09-24");

test("weekly paths use the ISO week-year, accept nested folders and reject unsafe synced values", () => {
  const pattern = "pages/{weekYear}-cw{week}.md";
  expect(weeklyPath(pattern, day)).toBe("pages/2026-cw39.md");
  expect(weeklyPath(pattern, moment("2027-01-01"))).toBe("pages/2026-cw53.md");
  expect(weeklyPath("weeks/{weekYear}/{week}.md", moment("2027-01-04"))).toBe(
    "weeks/2027/01.md",
  );
  for (const bad of [
    "",
    "../weeks/{week}.md",
    "/pages/x.md",
    "notes/{unknown}.md",
    ".obsidian/x.md",
    "pages/a\u0000b.md",
    "pages/a\u001fb.md",
    "pages/a\u007fb.md",
    "pages/file.js",
    "https://example.test/x.md",
  ])
    expect(weeklyPath(bad, day)).toBeNull();
});

test("strict daily parsing round-trips nested formats and respects folder boundaries", () => {
  const nested = { folder: "my journals", format: "YYYY/MM/DD-ddd" };
  expect(parseDay(dayPath(day, nested)!, nested)?.format("YYYY-MM-DD")).toBe(
    "2026-09-24",
  );
  for (const p of [
    "journals-old/2026-09-24.md",
    "journals/2026-02-31.md",
    "journals/2026-9-24.md",
    "journals/2026-09-24.png",
  ])
    expect(parseDay(p, journal)).toBeNull();
});

test("flat and localized nested formats select the appropriate inventory depth", () => {
  expect(new JournalIndex(journal).nested).toBe(false);
  expect(new JournalIndex({ ...journal, format: "YYYY/MM/DD" }).nested).toBe(
    true,
  );
  expect(new JournalIndex({ ...journal, format: "L" }).nested).toBe(
    day.format("L").includes("/"),
  );
});

test("the journal index is reusable only for the same location, local day and locale", () => {
  const now = moment.now;
  const locale = moment.locale();
  try {
    moment.locale("en");
    moment.now = () => new Date(2026, 11, 31, 12).getTime();
    const index = new JournalIndex(journal);
    expect(index.matches({ ...journal })).toBe(true);
    expect(index.matches({ ...journal, folder: "other" })).toBe(false);
    expect(index.matches({ ...journal, format: "MM-DD" })).toBe(false);
    moment.locale("fr");
    expect(index.matches(journal)).toBe(false);
    moment.locale("en");
    moment.now = () => new Date(2027, 0, 1, 0).getTime();
    expect(index.matches(journal)).toBe(false);
  } finally {
    moment.now = now;
    moment.locale(locale);
  }
});

test("a month or week shared by several dates never resolves as a daily note", () => {
  for (const format of ["YYYY-MM", "GGGG-[W]WW"]) {
    const location = { ...journal, format };
    expect(
      parseDay("journals/" + day.format(format) + ".md", location),
    ).toBeNull();
    expect(dayPath(day, location)).toBeNull();
    expect(dayPath(day.clone().startOf("month"), location)).toBeNull();
  }
  expect(dayPath(day, { ...journal, format: "YYYY-DDD" })).toBe(
    "journals/" + day.format("YYYY-DDD") + ".md",
  );
});

test("previous and next update after sync creates, renames and deletions", () => {
  const index = new JournalIndex(journal);
  for (const key of ["2026-09-28", "2026-09-21", "2026-09-24"])
    index.update("journals/" + key + ".md", true);
  expect(index.neighbors(day)).toEqual(["2026-09-21", "2026-09-28"]);
  index.update("journals/2026-09-28.md", false);
  index.update("journals/2026-09-26.md", true);
  expect(index.neighbors(day)).toEqual(["2026-09-21", "2026-09-26"]);
  index.update("journals/2026-09-24.md", false);
  expect(index.neighbors(day)).toEqual(["2026-09-21", "2026-09-26"]);
});

test("backfilling uses the selected date and preserves other plugins' template text", () => {
  expect(
    applyDailyTemplate(
      "{{date}} / {{date:DD}} / {{title}} / {{time}} / {{place-stamp:city}}",
      day,
      "Journal",
      moment("2026-12-01T22:15"),
      "YYYY-MM-DD",
      "HH:mm",
    ),
  ).toBe("2026-09-24 / 24 / Journal / 22:15 / {{place-stamp:city}}");
});

function fixture(templateSetting: unknown = "templates/daily.md") {
  const template = {
      path: "templates/daily.md",
      stat: { size: 14, mtime: 10 },
    },
    path = dayPath(day, journal)!;
  const files = new Map<string, { path: string }>([[template.path, template]]);
  const reads = mock(async () => "Date: {{date}}");
  const create = mock(async (p: string, _text: string) => {
    const file = { path: p };
    files.set(p, file);
    return file;
  });
  const vault = {
    getFileByPath: (p: string) => files.get(p) ?? null,
    getFolderByPath: () => new Folder(),
    getAbstractFileByPath: () => new Folder(),
    create,
    cachedRead: reads,
  };
  const options = { template: templateSetting };
  const app = {
    vault,
    internalPlugins: {
      getPluginById: (id: string) => ({
        instance: {
          options: id === "daily-notes" ? options : {},
        },
      }),
    },
  };
  return {
    app: app as unknown as import("obsidian").App,
    files,
    options,
    template,
    path,
    create,
    reads,
  };
}

test("a note arriving between selection and confirmation is opened untouched", async () => {
  const { app, files, path, reads, create } = fixture();
  const approved = prepareCreation(app, path);
  const file = { path };
  files.set(path, file);
  expect(
    Object.is(
      await createDailyNote(app, day, journal, approved, () => true),
      file,
    ),
  ).toBe(true);
  expect(reads).not.toHaveBeenCalled();
  expect(create).not.toHaveBeenCalled();
});

test("when the host reports a create collision the existing file is returned", async () => {
  const { app, files, path, create } = fixture();
  const synced = { path };
  create.mockImplementationOnce(async () => {
    files.set(path, synced);
    throw Error("already exists");
  });
  expect(
    Object.is(
      await createDailyNote(
        app,
        day,
        journal,
        prepareCreation(app, path),
        () => true,
      ),
      synced,
    ),
  ).toBe(true);
  expect(create).toHaveBeenCalledTimes(1);
});

test("switching away while a template loads cancels creation", async () => {
  const { app, path, reads, create } = fixture();
  let active = true;
  reads.mockImplementationOnce(async () => {
    active = false;
    return "original template";
  });
  expect(
    await createDailyNote(
      app,
      day,
      journal,
      prepareCreation(app, path),
      () => active,
    ),
  ).toBeNull();
  expect(create).not.toHaveBeenCalled();
});

test("invalid synced template settings abort before reading or writing a note", async () => {
  for (const invalid of ["../wrong", "/absolute/template", false]) {
    const { app, path, reads, create } = fixture(invalid);
    expect(() => prepareCreation(app, path)).toThrow();
    expect(reads).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
  }
});

test("confirmation binds the selected template, including the blank-note choice", async () => {
  for (const initial of ["templates/daily.md", null]) {
    const { app, path, options, files, reads, create } = fixture(initial);
    const approved = prepareCreation(app, path);
    const other = { path: "templates/other.md" };
    options.template = other.path;
    files.set(other.path, other);
    await expect(
      createDailyNote(app, day, journal, approved, () => true),
    ).rejects.toThrow("template changed");
    expect(reads).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
  }
});

test("replacing or editing a template during the read requires fresh confirmation", async () => {
  for (const change of ["replace", "edit"]) {
    const { app, path, files, reads, create, template } = fixture();
    const approved = prepareCreation(app, path);
    reads.mockImplementationOnce(async () => {
      if (change === "replace") files.set(template.path, { ...template });
      else template.stat.mtime++;
      return "changed";
    });
    await expect(
      createDailyNote(app, day, journal, approved, () => true),
    ).rejects.toThrow("template changed");
    expect(create).not.toHaveBeenCalled();
  }
});

test("changing the destination aborts before reading the template", async () => {
  const { app, path, reads, create } = fixture();
  const approved = prepareCreation(app, path);
  await expect(
    createDailyNote(
      app,
      day,
      { ...journal, folder: "other" },
      approved,
      () => true,
    ),
  ).rejects.toThrow("destination changed");
  expect(reads).not.toHaveBeenCalled();
  expect(create).not.toHaveBeenCalled();
});

test("template limits apply before the read and to the actual UTF-8 bytes returned", async () => {
  const { app, path, reads, create, template } = fixture();
  template.stat.size = 256 * 1024 + 1;
  await expect(
    createDailyNote(app, day, journal, prepareCreation(app, path), () => true),
  ).rejects.toThrow("256 KiB");
  expect(reads).not.toHaveBeenCalled();
  template.stat.size = 1;
  reads.mockImplementationOnce(async () => "é".repeat(128 * 1024 + 1));
  await expect(
    createDailyNote(app, day, journal, prepareCreation(app, path), () => true),
  ).rejects.toThrow("256 KiB");
  expect(create).not.toHaveBeenCalled();
});

test("expansion counts literal text and replacements in UTF-8 bytes and bounds each format", () => {
  const render = (text: string, fmt: string) =>
    applyDailyTemplate(text, day, "Journal", day, fmt, "HH:mm");
  const input = "{{date}}".repeat(2048),
    fmt = "[" + "é".repeat(256) + "]";
  expect(new TextEncoder().encode(render(input, fmt)).byteLength).toBe(
    1024 * 1024,
  );
  expect(() => render(input + "x", fmt)).toThrow("1 MiB");
  expect(() => render("{{date}}", "L".repeat(1025))).toThrow("1,024");
});
