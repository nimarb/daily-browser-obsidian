import { moment } from "./calendar";
import { Platform, setIcon, type MarkdownView } from "obsidian";
import type { Moment } from "moment";

export type WeekDay = { date: Moment; exists: boolean };
export interface StripState {
  day: Moment;
  days: WeekDay[];
  previous?: string;
  next?: string;
  weeklyFile?: string;
}
export interface StripActions {
  day(date: Moment): void;
  weekly(path: string): void;
  hide(): void;
}

export class Navigator {
  private readonly el: HTMLElement;
  private observer?: MutationObserver;
  private watched?: HTMLElement;
  private signature = "";
  private state?: StripState;

  constructor(
    private view: MarkdownView,
    private actions: StripActions,
  ) {
    const fragment = view.contentEl.ownerDocument.createDocumentFragment();
    this.el = fragment.createEl("nav", {
      cls: "daily-browser",
      attr: { "aria-label": "Daily note navigation" },
    });
    this.el.contentEditable = "false";
    this.el.onkeydown = (event) => {
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey)
        return;
      if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
        event.preventDefault();
        this.jump(event.key === "ArrowLeft" ? -1 : 1);
      }
    };
  }

  mount() {
    const content = this.view.contentEl;
    const phone =
      Platform.isPhone || content.ownerDocument.body.hasClass("is-phone");
    this.el.toggleClass("daily-browser-phone", phone);
    if (!phone) {
      this.observer?.disconnect();
      this.observer = undefined;
      this.watched = undefined;
      if (this.el.nextElementSibling !== content) content.before(this.el);
      return;
    }
    const selector =
      this.view.getMode() === "preview"
        ? ".markdown-reading-view .markdown-preview-sizer > .mod-header"
        : ".markdown-source-view .cm-sizer";
    const host = content.querySelector<HTMLElement>(selector);
    if (
      host &&
      (this.el.parentElement !== host || host.firstElementChild !== this.el)
    )
      host.prepend(this.el);
    // Watch only direct children on the chain of containers that can replace the
    // mount point. Text edits deeper in the document never notify this observer.
    const shells =
      this.view.getMode() === "preview"
        ? [
            ".markdown-reading-view .markdown-preview-sizer",
            ".markdown-reading-view .markdown-preview-view",
            ".markdown-reading-view",
          ]
        : [
            ".markdown-source-view .cm-scroller",
            ".markdown-source-view .cm-editor",
            ".markdown-source-view",
          ];
    const closest =
      host ??
      shells.map((s) => content.querySelector<HTMLElement>(s)).find(Boolean) ??
      content;
    if (this.watched === closest) return;
    this.watched = closest;
    this.observer ??= new MutationObserver(() => this.mount());
    this.observer.disconnect();
    for (
      let node: HTMLElement | null = closest;
      node;
      node = node.parentElement
    ) {
      this.observer.observe(node, { childList: true });
      if (node === content) break;
    }
  }

  destroy() {
    this.observer?.disconnect();
    this.el.remove();
  }

  private jump(direction: number) {
    const key = direction < 0 ? this.state?.previous : this.state?.next;
    if (key) this.actions.day(moment(key, "YYYY-MM-DD", true));
  }

  render(state: StripState) {
    this.mount();
    const today = moment().startOf("day");
    const id = state.day.format("YYYY-MM-DD");
    const signature = JSON.stringify([
      id,
      today.format("YYYY-MM-DD"),
      state.previous,
      state.next,
      state.weeklyFile,
      state.days.map((d) => d.exists),
    ]);
    this.state = state;
    if (signature === this.signature) return;
    this.signature = signature;
    this.el.empty();
    const row = this.el.createDiv({ cls: "daily-browser-row" });
    const arrow = (key: string | undefined, previous: boolean) => {
      const label = key ? moment(key, "YYYY-MM-DD").format("MMM D") : "";
      const b = row.createEl("button", {
        cls: previous ? "db-prev" : "db-next",
        text: previous ? "‹ " + label : label + " ›",
      });
      b.type = "button";
      b.disabled = !key;
      b.ariaLabel = (previous ? "Previous" : "Next") + " daily note, " + label;
      b.onclick = () => this.jump(previous ? -1 : 1);
    };
    arrow(state.previous, true);
    const tools = row.createDiv({ cls: "db-tools" });
    const hide = tools.createEl("button", {
      cls: "db-hide",
      attr: {
        type: "button",
        "aria-label": "Hide daily note navigator",
        title: "Hide daily note navigator",
      },
    });
    setIcon(hide, "eye-off");
    hide.onclick = () => this.actions.hide();
    const label = "CW " + state.day.isoWeek();
    if (state.weeklyFile) {
      const path = state.weeklyFile;
      const link = tools.createEl("a", {
        cls: "db-week",
        href: "#",
        attr: { "aria-label": "Open weekly note " + label, title: path },
      });
      setIcon(link, "file-text");
      link.appendText(label);
      link.onclick = (event) => {
        event.preventDefault();
        this.actions.weekly(path);
      };
    } else tools.createSpan({ cls: "db-week", text: label });
    arrow(state.next, false);

    const list = row.createDiv({ cls: "db-days" });
    for (const { date, exists } of state.days) {
      const selected = date.isSame(state.day, "day"),
        future = date.isAfter(today, "day");
      const b = list.createEl("button", {
        cls: "db-day",
        attr: {
          type: "button",
          "aria-label":
            date.format("dddd, LL") +
            (exists ? ", daily note exists" : ", no daily note"),
        },
      });
      b.toggleClass("db-exists", exists);
      b.toggleClass("db-future", future && !exists);
      b.toggleClass("db-today", date.isSame(today, "day"));
      if (selected) b.setAttribute("aria-current", "date");
      b.createSpan({ cls: "db-dow", text: date.format("ddd") });
      b.createSpan({ cls: "db-num", text: date.format("D") });
      b.createSpan({ cls: "db-dot", attr: { "aria-hidden": "true" } });
      b.onclick = () => this.actions.day(date);
    }
    let start: { x: number; y: number; id: number } | undefined;
    let swiped = false;
    list.onpointerdown = (e) => {
      swiped = false;
      start =
        e.isPrimary && e.pointerType !== "mouse"
          ? { x: e.clientX, y: e.clientY, id: e.pointerId }
          : undefined;
    };
    list.onpointercancel = () => {
      start = undefined;
    };
    list.onpointerup = (e) => {
      if (!start || e.pointerId !== start.id) return;
      const dx = e.clientX - start.x,
        dy = e.clientY - start.y;
      start = undefined;
      if (Math.abs(dx) < 48 || Math.abs(dx) < 1.5 * Math.abs(dy)) return;
      swiped = true;
      this.jump(dx > 0 ? -1 : 1);
    };
    list.addEventListener(
      "click",
      (e) => {
        if (swiped) {
          e.preventDefault();
          e.stopImmediatePropagation();
          swiped = false;
        }
      },
      true,
    );
  }
}
