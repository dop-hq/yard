import type { ConvexClient } from "convex/browser";
import type { FunctionReturnType } from "convex/server";
import { api } from "../convex/_generated/api";
import { hasLink, MAX_WEIGHT, weight } from "../convex/text";
import { report } from "./errors";

// The operator's drafts for X (ADR-0004). Everybody else gets nothing and sees nothing. Texts reach the
// page as text content only, never as markup.

type Post = NonNullable<FunctionReturnType<typeof api.posts.list>>[number];

const element = <K extends keyof HTMLElementTagNameMap>(tag: K, text = "", name = ""): HTMLElementTagNameMap[K] => {
  const made = document.createElement(tag);
  made.textContent = text;
  made.className = name;
  return made;
};

/** What stands under a draft: its length, and what a link costs. */
export function measure(text: string): string {
  const price = hasLink(text) ? "with a link, about $0.20" : "about $0.015";
  return `${weight(text)} of ${MAX_WEIGHT} · ${price}`;
}

function card(client: ConvexClient, post: Post, say: (problem: string) => void): HTMLLIElement {
  const item = element("li", "", "post");
  item.append(element("p", `${post.kind} · ${post.state}${post.note ? ` · ${post.note}` : ""}`, "post-state"));
  if (post.state !== "draft" && post.state !== "failed") {
    item.append(element("p", post.text, "post-text"));
    return item;
  }
  const text = element("textarea");
  text.value = post.text;
  text.rows = 5;
  text.setAttribute("aria-label", "Text of the post");
  const size = element("p", measure(post.text), "post-size");
  const act = (label: string, does: () => Promise<unknown>) => {
    const button = element("button", label);
    button.type = "button";
    button.onclick = () => {
      say("");
      does().catch((error) => say(typeof error?.data === "string" ? error.data : "That did not work."));
    };
    return button;
  };
  const save = () => client.mutation(api.posts.edit, { id: post._id, text: text.value });
  const send = act("Post to X", async () => {
    if (text.value !== post.text) await save();
    await client.mutation(api.posts.approve, { id: post._id, text: text.value });
  });
  text.oninput = () => {
    size.textContent = measure(text.value);
    send.disabled = weight(text.value) > MAX_WEIGHT;
  };
  send.disabled = weight(post.text) > MAX_WEIGHT;
  const row = element("div", "", "post-actions");
  row.append(send, act("Save", save), act("Delete", () => client.mutation(api.posts.remove, { id: post._id })));
  item.append(text, size, row);
  return item;
}

/** Keep the section of drafts up to date while the visitor is the operator. */
export function watchPosts(client: ConvexClient, section: HTMLElement): void {
  const problem = element("p", "", "notice");
  problem.hidden = true;
  problem.setAttribute("role", "alert");
  const list = element("ol");
  const learned = element("ol");
  section.append(element("h2", "Posts"), problem, list, learned);
  let some = { posts: false, evaluations: false };
  const show = () => {
    section.hidden = !some.posts && !some.evaluations;
  };
  client.onUpdate(
    api.evaluations.list,
    {},
    (rows) => {
      some = { ...some, evaluations: Boolean(rows?.length) };
      show();
      learned.replaceChildren(
        ...(rows ?? []).map((row) => {
          const item = element("li", "", "post");
          const figures = Object.entries(row.figures).map(([name, value]) => `${name.replaceAll("_", " ")} ${value}`);
          item.append(element("p", row.name, "post-state"), element("p", row.learnings, "post-text"));
          item.append(element("p", figures.join(" · "), "post-size"));
          return item;
        }),
      );
    },
    report,
  );
  const say = (text: string) => {
    problem.textContent = text;
    problem.hidden = text === "";
  };
  /** Cards by what they show, so one that did not change keeps what is being typed in it. */
  let shown = new Map<string, HTMLLIElement>();
  client.onUpdate(
    api.posts.list,
    {},
    (posts) => {
      some = { ...some, posts: Boolean(posts?.length) };
      show();
      const next = new Map<string, HTMLLIElement>();
      for (const post of posts ?? []) {
        const id = JSON.stringify(post);
        next.set(id, shown.get(id) ?? card(client, post, say));
      }
      shown = next;
      list.replaceChildren(...next.values());
    },
    report,
  );
}
