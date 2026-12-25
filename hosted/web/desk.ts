import type { ConvexClient } from "convex/browser";
import { api } from "../convex/_generated/api";
import { demoClient } from "./demo-desk";
import { report } from "./errors";
import { type Desk, mount, type View } from "./retro";

// The views of the app: the waves ("flow"), and the retros and posts. The operator of the yard gets
// their own; everybody else gets invented ones that live in the page and are lost on a reload.

const VIEWS = ["flow", "retros", "posts"] as const;
const element = (id: string): HTMLElement => document.getElementById(id) as HTMLElement;

const asked = (): (typeof VIEWS)[number] => {
  const name = new URLSearchParams(location.search).get("view");
  return VIEWS.find((view) => view === name) ?? "flow";
};

/** `onFlow` says whether the waves are on the page, each time that changes. */
export function openDesk(client: ConvexClient, onFlow: (shown: boolean) => void): void {
  let desk: Desk | undefined;
  let own: boolean | undefined;

  const show = () => {
    const view = asked();
    document.body.dataset.view = view;
    element("flow").hidden = view !== "flow";
    onFlow(view === "flow");
    element("desk").hidden = view === "flow";
    for (const name of VIEWS) element(`view-${name}`).setAttribute("aria-current", String(name === view));
    if (view !== "flow") desk?.show(view);
  };
  const go = (view: (typeof VIEWS)[number]) => {
    if (view !== asked()) {
      const query = new URLSearchParams(location.search); // the wave stays chosen
      if (view === "flow") query.delete("view");
      else query.set("view", view);
      history.pushState(null, "", query.size ? `/?${query}` : "/");
    }
    show();
    window.scrollTo(0, 0);
    element("desk").scrollTo(0, 0);
  };
  const count = (drafts: number) => {
    element("view-posts").textContent = drafts ? `Posts (${drafts})` : "Posts";
  };
  const load = (operator: boolean) => {
    if (operator === own) return;
    own = operator;
    desk?.close();
    element("demo-note").hidden = operator;
    const source = operator ? client : demoClient();
    desk = mount(element("desk-view"), source, (view: View) => go(view), count);
    show();
  };

  for (const name of VIEWS) element(`view-${name}`).onclick = () => go(name);
  window.addEventListener("popstate", show);
  show();
  // only the operator gets a list of posts; null is everybody else
  client.onUpdate(api.posts.list, {}, (posts) => load(posts !== null), report);
}
