import type { ConvexClient } from "convex/browser";
import type { FunctionReturnType } from "convex/server";
import { api } from "../convex/_generated/api";
import { hasLink, MAX_WEIGHT, weight } from "../convex/text";
import { report } from "./errors";
import { change, shown, when, wordsOf } from "./retro-figures";

// What the retro page shows: the retros with their figures and learnings, and the posts made from them.
// Texts reach the page as text content only, never as markup.

type Retro = NonNullable<FunctionReturnType<typeof api.evaluations.list>>[number];
type Post = NonNullable<FunctionReturnType<typeof api.posts.list>>[number];

const make = <K extends keyof HTMLElementTagNameMap>(tag: K, name = "", text = ""): HTMLElementTagNameMap[K] => {
  const made = document.createElement(tag);
  made.className = name;
  made.textContent = text;
  return made;
};

function button(label: string, name: string, act: () => unknown): HTMLButtonElement {
  const made = make("button", name, label);
  made.type = "button";
  made.onclick = () => void act();
  return made;
}

export type View = "retros" | "posts";

export interface Desk {
  show(view: View): void;
  /** Stop listening and empty the page. */
  close(): void;
}

export function mount(
  root: HTMLElement,
  client: ConvexClient,
  go: (view: View) => void,
  waiting: (drafts: number) => void,
): Desk {
  let retros: Retro[] = [];
  let posts: Post[] = [];
  let sends = false;
  let view: View = "retros";
  let chosen: string | null = null; // the retro that is open on a phone, or beside the list
  let editing = false;
  /** Texts typed and not yet saved, so an update of the yard never takes them away. */
  const typed = new Map<string, string>();

  const toast = make("p", "r-toast");
  toast.setAttribute("role", "status");
  const main = make("div");
  root.replaceChildren(main, toast);

  let hide: ReturnType<typeof setTimeout>;
  const say = (text: string) => {
    toast.textContent = text;
    toast.classList.add("r-on");
    clearTimeout(hide);
    hide = setTimeout(() => toast.classList.remove("r-on"), 4000);
  };
  const tried = async (does: () => Promise<unknown>, done: string) => {
    try {
      await does();
      say(done);
    } catch (error) {
      const data = (error as { data?: unknown }).data;
      say(typeof data === "string" ? data : "That did not work.");
      report(error);
    }
  };

  const open = () => posts.filter((post) => post.state !== "posted");

  async function draftFrom(retro: Retro, learning: string, at: number): Promise<void> {
    await tried(async () => {
      await client.mutation(api.posts.draft, { key: `learning:${retro.name}:${at}`, kind: "learning", text: learning });
      go("posts");
    }, "Draft is under Posts.");
  }

  function list(): HTMLElement {
    const column = make("ol", "r-list");
    for (const retro of retros) {
      const item = make("li");
      const { title, date } = wordsOf(retro.name);
      const entry = button("", retro.name === chosen ? "r-entry r-on" : "r-entry", () => {
        chosen = retro.name;
        editing = false;
        render();
        window.scrollTo(0, 0);
        root.closest("#desk")?.scrollTo(0, 0);
      });
      const count = retro.learnings.split("\n").filter(Boolean).length;
      entry.append(
        make("strong", "", title),
        make("span", "r-dim", date),
        make("span", "r-dim", [when(retro.figures), count ? `${count} learnings` : "no learnings yet"].filter(Boolean).join(" · ")),
      );
      item.append(entry);
      column.append(item);
    }
    return column;
  }

  function detail(retro: Retro, before: Retro | undefined): HTMLElement {
    const page = make("article", "r-detail");
    const { title, date } = wordsOf(retro.name);
    page.append(
      button("← All retros", "r-back r-quiet", () => {
        chosen = null;
        render();
      }),
      make("h1", "", title),
      make("p", "r-dim", date),
    );
    const figures = make("dl", "r-figures");
    for (const figure of shown(retro.figures)) {
      const box = make("div");
      box.append(make("dt", "", figure.label), make("dd", "", figure.text));
      const moved = before && change(figure, shown(before.figures));
      if (moved) box.append(make("dd", `r-moved r-${moved.tone}`, moved.text));
      figures.append(box);
    }
    if (figures.childElementCount) page.append(figures);
    if (before) page.append(make("p", "r-dim r-small", `Changes against ${wordsOf(before.name).title}.`));

    const head = make("div", "r-heading");
    head.append(make("h2", "", "Learnings"));
    const lines = retro.learnings.split("\n").filter(Boolean);
    if (editing) {
      const text = make("textarea");
      text.value = typed.get(retro.name) ?? retro.learnings;
      text.rows = 10;
      text.setAttribute("aria-label", "Learnings, one a line");
      text.oninput = () => typed.set(retro.name, text.value);
      const save = button("Save", "r-primary", () =>
        tried(async () => {
          await client.mutation(api.evaluations.keep, { name: retro.name, figures: retro.figures, learnings: text.value.trim() });
          typed.delete(retro.name);
          editing = false;
          render();
        }, "Saved."),
      );
      const cancel = button("Cancel", "", () => {
        typed.delete(retro.name);
        editing = false;
        render();
      });
      const row = make("div", "r-actions");
      row.append(save, cancel);
      page.append(head, make("p", "r-dim r-small", "One learning a line."), text, row);
      return page;
    }
    head.append(button("Edit", "r-quiet", () => {
      editing = true;
      render();
    }));
    page.append(head);
    const learned = make("ol", "r-learnings");
    lines.forEach((line, at) => {
      const item = make("li");
      const used = posts.find((post) => post.key === `learning:${retro.name}:${at}`);
      const act = used
        ? button(used.state === "posted" ? "Posted" : "Open draft", "r-quiet", () => go("posts"))
        : button("Draft a post", "", () => draftFrom(retro, line, at));
      item.append(make("p", "", line), act);
      learned.append(item);
    });
    page.append(lines.length ? learned : make("p", "r-dim", "Nothing noted yet. Edit to add what this run taught."));
    return page;
  }

  function card(post: Post): HTMLElement {
    const item = make("li", "r-post");
    const label = { draft: "Draft", posting: "Sending", posted: "Posted", failed: "Not sent", unknown: "Check on X" };
    const meta = make("p", "r-meta");
    meta.append(make("span", `r-badge r-${post.state}`, label[post.state]), make("span", "r-dim", post.kind));
    item.append(meta);
    if (post.note && post.note !== "by hand") item.append(make("p", "r-dim r-small", post.note));
    if (post.state === "posted" || post.state === "posting") {
      item.append(make("p", "r-text", post.text));
      return item;
    }
    const text = make("textarea");
    text.value = typed.get(post._id) ?? post.text;
    text.rows = 6;
    text.setAttribute("aria-label", "Text of the post");
    const size = make("p", "r-size");
    const measure = () => {
      const long = weight(text.value) > MAX_WEIGHT;
      size.textContent = `${weight(text.value)} / ${MAX_WEIGHT}${hasLink(text.value) ? " · has a link" : ""}`;
      size.classList.toggle("r-over", long);
    };
    measure();
    const save = async () => {
      if (text.value === post.text || post.state === "unknown") return;
      await client.mutation(api.posts.edit, { id: post._id, text: text.value });
      typed.delete(post._id);
    };
    text.oninput = () => {
      typed.set(post._id, text.value);
      measure();
    };
    text.onchange = () => void tried(save, "Saved.");
    const row = make("div", "r-actions");
    row.append(
      button("Copy", "r-primary", () =>
        tried(async () => {
          await navigator.clipboard.writeText(text.value);
          await save();
        }, "Copied. Paste it on X, then mark it posted."),
      ),
      button("Mark as posted", "", () =>
        tried(async () => {
          await save();
          await client.mutation(api.posts.markPosted, { id: post._id });
        }, "Marked as posted."),
      ),
    );
    if (sends && post.state !== "unknown") {
      row.append(
        button("Send to X", "", () =>
          tried(async () => {
            await save();
            await client.mutation(api.posts.approve, { id: post._id, text: text.value });
          }, "Sending."),
        ),
      );
    }
    if (post.state !== "unknown") {
      row.append(
        button("Delete", "r-quiet r-danger", () => {
          if (confirm("Delete this draft?")) void tried(() => client.mutation(api.posts.remove, { id: post._id }), "Deleted.");
        }),
      );
    }
    item.append(text, size, row);
    return item;
  }

  function postsPage(): HTMLElement {
    const page = make("div", "r-column");
    const waiting = make("ol");
    waiting.append(...open().map(card));
    page.append(open().length ? waiting : make("p", "r-dim", "No drafts. Make one from a learning, or with /post in a session."));
    const done = posts.filter((post) => post.state === "posted");
    if (done.length) {
      const list = make("ol");
      list.append(...done.map(card));
      page.append(make("h2", "", "Posted"), list);
    }
    return page;
  }

  function render(): void {
    waiting(open().length);
    if (view === "posts") return main.replaceChildren(postsPage());
    if (!retros.length) {
      return main.replaceChildren(make("p", "r-state", "No retro is kept yet: dop-yard post evaluation adds one."));
    }
    const wide = matchMedia("(min-width: 900px)").matches;
    const at = Math.max(0, retros.findIndex((retro) => retro.name === chosen));
    const desk = make("div", chosen ? "r-split r-open" : "r-split");
    desk.append(list(), detail(retros[at] as Retro, retros[at + 1]));
    if (wide && !chosen) (desk.querySelector(".r-entry") as HTMLElement).classList.add("r-on");
    const place = main.querySelector(".r-list")?.scrollTop ?? 0; // a redraw keeps the place in the list
    main.replaceChildren(desk);
    (desk.querySelector(".r-list") as HTMLElement).scrollTop = place;
  }

  /** Redraw after an update, but not under somebody's fingers: a button that is replaced while it
   * is pressed loses its click, and a text field loses its cursor. */
  let pressed = false;
  let stale = false;
  const refresh = () => {
    stale = pressed || document.activeElement instanceof HTMLTextAreaElement;
    if (!stale) render();
  };
  const settle = () =>
    setTimeout(() => {
      pressed = false;
      if (stale) refresh();
    });
  const down = () => {
    pressed = true;
  };
  const listening = new AbortController();
  const { signal } = listening;
  root.addEventListener("pointerdown", down, { signal });
  root.addEventListener("focusout", () => setTimeout(() => !pressed && stale && refresh()), { signal });
  for (const end of ["pointerup", "pointercancel"]) document.addEventListener(end, settle, { signal });
  const stops = [
    client.onUpdate(api.evaluations.list, {}, (rows) => {
      retros = rows ?? [];
      refresh();
    }, report),
    client.onUpdate(api.posts.list, {}, (rows) => {
      posts = rows ?? [];
      refresh();
    }, report),
    client.onUpdate(api.posts.sends, {}, (can) => {
      sends = can;
      refresh();
    }, report),
  ];
  return {
    show(next) {
      view = next;
      render();
    },
    close() {
      for (const stop of stops) stop();
      listening.abort();
      root.replaceChildren();
    },
  };
}
