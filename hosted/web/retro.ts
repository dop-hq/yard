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

/** A page that holds one sentence, and perhaps one thing to do. */
export function state(root: HTMLElement, text: string, label?: string, act?: () => unknown): void {
  const box = make("div", "state");
  box.append(make("p", "", text));
  if (label && act) box.append(button(label, "primary", act));
  root.replaceChildren(box);
}

export function mount(root: HTMLElement, client: ConvexClient, signOut: () => void): void {
  let retros: Retro[] = [];
  let posts: Post[] = [];
  let sends = false;
  let view: "retros" | "posts" = "retros";
  let chosen: string | null = null; // the retro that is open on a phone, or beside the list
  let editing = false;
  /** Texts typed and not yet saved, so an update of the yard never takes them away. */
  const typed = new Map<string, string>();

  const bar = make("header", "bar");
  const tabs = make("nav", "tabs");
  const toast = make("p", "toast");
  toast.setAttribute("role", "status");
  const main = make("main");
  bar.append(make("span", "brand", "dop retro"), tabs, button("Sign out", "quiet", signOut));
  root.replaceChildren(bar, main, toast);

  let hide: ReturnType<typeof setTimeout>;
  const say = (text: string) => {
    toast.textContent = text;
    toast.classList.add("on");
    clearTimeout(hide);
    hide = setTimeout(() => toast.classList.remove("on"), 4000);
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
      view = "posts";
      render();
    }, "Draft is under Posts.");
  }

  function list(): HTMLElement {
    const column = make("ol", "list");
    for (const retro of retros) {
      const item = make("li");
      const { title, date } = wordsOf(retro.name);
      const entry = button("", retro.name === chosen ? "entry on" : "entry", () => {
        chosen = retro.name;
        editing = false;
        render();
        window.scrollTo(0, 0);
      });
      const count = retro.learnings.split("\n").filter(Boolean).length;
      entry.append(
        make("strong", "", title),
        make("span", "dim", date),
        make("span", "dim", [when(retro.figures), count ? `${count} learnings` : "no learnings yet"].filter(Boolean).join(" · ")),
      );
      item.append(entry);
      column.append(item);
    }
    return column;
  }

  function detail(retro: Retro, before: Retro | undefined): HTMLElement {
    const page = make("article", "detail");
    const { title, date } = wordsOf(retro.name);
    page.append(
      button("← All retros", "back quiet", () => {
        chosen = null;
        render();
      }),
      make("h1", "", title),
      make("p", "dim", date),
    );
    const figures = make("dl", "figures");
    for (const figure of shown(retro.figures)) {
      const box = make("div");
      box.append(make("dt", "", figure.label), make("dd", "", figure.text));
      const moved = before && change(figure, shown(before.figures));
      if (moved) box.append(make("dd", `moved ${moved.tone}`, moved.text));
      figures.append(box);
    }
    if (figures.childElementCount) page.append(figures);
    if (before) page.append(make("p", "dim small", `Changes against ${wordsOf(before.name).title}.`));

    const head = make("div", "heading");
    head.append(make("h2", "", "Learnings"));
    const lines = retro.learnings.split("\n").filter(Boolean);
    if (editing) {
      const text = make("textarea");
      text.value = typed.get(retro.name) ?? retro.learnings;
      text.rows = 10;
      text.setAttribute("aria-label", "Learnings, one a line");
      text.oninput = () => typed.set(retro.name, text.value);
      const save = button("Save", "primary", () =>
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
      const row = make("div", "actions");
      row.append(save, cancel);
      page.append(head, make("p", "dim small", "One learning a line."), text, row);
      return page;
    }
    head.append(button("Edit", "quiet", () => {
      editing = true;
      render();
    }));
    page.append(head);
    const learned = make("ol", "learnings");
    lines.forEach((line, at) => {
      const item = make("li");
      const used = posts.find((post) => post.key === `learning:${retro.name}:${at}`);
      const act = used
        ? button(used.state === "posted" ? "Posted" : "Open draft", "quiet", () => {
            view = "posts";
            render();
          })
        : button("Draft a post", "", () => draftFrom(retro, line, at));
      item.append(make("p", "", line), act);
      learned.append(item);
    });
    page.append(lines.length ? learned : make("p", "dim", "Nothing noted yet. Edit to add what this run taught."));
    return page;
  }

  function card(post: Post): HTMLElement {
    const item = make("li", "post");
    const label = { draft: "Draft", posting: "Sending", posted: "Posted", failed: "Not sent", unknown: "Check on X" };
    const meta = make("p", "meta");
    meta.append(make("span", `badge ${post.state}`, label[post.state]), make("span", "dim", post.kind));
    item.append(meta);
    if (post.note && post.note !== "by hand") item.append(make("p", "dim small", post.note));
    if (post.state === "posted" || post.state === "posting") {
      item.append(make("p", "text", post.text));
      return item;
    }
    const text = make("textarea");
    text.value = typed.get(post._id) ?? post.text;
    text.rows = 6;
    text.setAttribute("aria-label", "Text of the post");
    const size = make("p", "size");
    const measure = () => {
      const long = weight(text.value) > MAX_WEIGHT;
      size.textContent = `${weight(text.value)} / ${MAX_WEIGHT}${hasLink(text.value) ? " · has a link" : ""}`;
      size.classList.toggle("over", long);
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
    const row = make("div", "actions");
    row.append(
      button("Copy", "primary", () =>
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
        button("Delete", "quiet danger", () => {
          if (confirm("Delete this draft?")) void tried(() => client.mutation(api.posts.remove, { id: post._id }), "Deleted.");
        }),
      );
    }
    item.append(text, size, row);
    return item;
  }

  function postsPage(): HTMLElement {
    const page = make("div", "column");
    const waiting = make("ol", "posts");
    waiting.append(...open().map(card));
    page.append(open().length ? waiting : make("p", "dim", "No drafts. Make one from a learning, or with /post in a session."));
    const done = posts.filter((post) => post.state === "posted");
    if (done.length) {
      const list = make("ol", "posts");
      list.append(...done.map(card));
      page.append(make("h2", "", "Posted"), list);
    }
    return page;
  }

  function render(): void {
    tabs.replaceChildren(
      ...(["retros", "posts"] as const).map((name) => {
        const count = name === "posts" && open().length ? ` (${open().length})` : "";
        const tab = button(`${name === "retros" ? "Retros" : "Posts"}${count}`, view === name ? "tab on" : "tab", () => {
          view = name;
          render();
          window.scrollTo(0, 0);
        });
        tab.setAttribute("aria-current", String(view === name));
        return tab;
      }),
    );
    if (view === "posts") return main.replaceChildren(postsPage());
    if (!retros.length) {
      return main.replaceChildren(make("p", "state", "No retro is kept yet: dop-yard post evaluation adds one."));
    }
    const wide = matchMedia("(min-width: 900px)").matches;
    const at = Math.max(0, retros.findIndex((retro) => retro.name === chosen));
    const desk = make("div", chosen ? "split open" : "split");
    desk.append(list(), detail(retros[at] as Retro, retros[at + 1]));
    if (wide && !chosen) (desk.querySelector(".entry") as HTMLElement).classList.add("on");
    main.replaceChildren(desk);
  }

  /** Redraw after an update, but not under somebody's fingers. */
  const refresh = () => {
    if (!(document.activeElement instanceof HTMLTextAreaElement)) render();
  };
  client.onUpdate(api.evaluations.list, {}, (rows) => {
    retros = rows ?? [];
    refresh();
  }, report);
  client.onUpdate(api.posts.list, {}, (rows) => {
    posts = rows ?? [];
    refresh();
  }, report);
  client.onUpdate(api.posts.sends, {}, (can) => {
    sends = can;
    refresh();
  }, report);
}
