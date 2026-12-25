import type { ConvexClient } from "convex/browser";
import { getFunctionName } from "convex/server";

// Invented retros and posts of an invented project, for visitors: the same views, over a store that
// lives in the page. Nothing here comes from a real run, and nothing is saved or sent.

interface Post {
  _id: string;
  _creationTime: number;
  owner: string;
  key: string;
  kind: string;
  text: string;
  state: string;
  note?: string;
}

const retro = (day: string, wave: number, figures: Record<string, number>, learnings: string[]) => ({
  _id: `demo-${wave}`,
  _creationTime: 0,
  owner: "demo",
  name: `${day}-wave-${wave}`,
  figures,
  learnings: learnings.join("\n"),
});

const post = (id: string, key: string, kind: string, state: string, text: string): Post => ({
  _id: id,
  _creationTime: 0,
  owner: "demo",
  key,
  kind,
  state,
  text,
});

/** A client that answers like the yard, from memory. */
export function demoClient(): ConvexClient {
  const retros = [
    retro(
      "2026-12-21",
      7,
      { tasks: 6, wall_seconds: 5640, tokens_total: 11_400_000, tokens_cache_share: 0.89, review_rounds: 8, findings_left_open_at_end: 0, resumes: 1 },
      [
        "Splitting one large task into three cut the time per task in half.",
        "A parked lane waited 20 minutes for an answer that took 10 seconds. Get the question to the phone.",
      ],
    ),
    retro(
      "2026-12-20",
      6,
      { tasks: 4, wall_seconds: 7320, tokens_total: 13_100_000, tokens_cache_share: 0.81, review_rounds: 11, findings_left_open_at_end: 2, resumes: 2 },
      [
        "Three review rounds went into one missing acceptance criterion. Write it down before the agents start.",
        "Two lanes edited the same file and paid for it at the merge.",
      ],
    ),
    retro(
      "2026-12-19",
      5,
      { tasks: 5, wall_seconds: 6000, tokens_total: 12_000_000, tokens_cache_share: 0.84, review_rounds: 9, findings_left_open_at_end: 1, resumes: 0 },
      [],
    ),
  ];
  const posts = [
    post("p1", "wave:demo-7", "wave", "draft", "A wave landed: 6 tasks, 94 minutes, 8 review rounds."),
    post("p3", "learning:2026-12-21-wave-7:1", "learning", "draft", "A parked lane waited 20 minutes for an answer that took 10 seconds.\nGet the question to your phone."),
    post("p2", "feature:demo", "feature", "posted", "Atlas now resumes a parked task from where it stopped."),
  ];
  const watchers: (() => void)[] = [];
  const tell = () => setTimeout(() => watchers.forEach((watcher) => watcher()));
  const found = (id: unknown): Post => posts.find((one) => one._id === id) as Post;
  let made = 3;

  const answers: Record<string, () => unknown> = {
    "evaluations:list": () => retros.map((one) => ({ ...one })),
    "posts:list": () => posts.map((one) => ({ ...one })),
    "posts:sends": () => true,
  };
  const acts: Record<string, (args: Record<string, string>) => void> = {
    "evaluations:keep": (args) => {
      const kept = retros.find((one) => one.name === args.name);
      if (kept) kept.learnings = args.learnings as string;
    },
    "posts:draft": (args) => {
      made += 1;
      posts.unshift(post(`p${made}`, args.key as string, args.kind as string, "draft", args.text as string));
    },
    "posts:edit": (args) => {
      found(args.id).text = args.text as string;
    },
    "posts:markPosted": (args) => {
      found(args.id).state = "posted";
    },
    "posts:remove": (args) => {
      posts.splice(posts.indexOf(found(args.id)), 1);
    },
    "posts:approve": (args) => {
      Object.assign(found(args.id), { state: "posted", note: "Demo: nothing was sent to X." });
    },
  };

  const client = {
    onUpdate(reference: Parameters<typeof getFunctionName>[0], _args: unknown, update: (value: unknown) => void) {
      const watcher = () => update(answers[getFunctionName(reference)]?.());
      watchers.push(watcher);
      setTimeout(watcher);
      return () => watchers.splice(watchers.indexOf(watcher), 1);
    },
    mutation(reference: Parameters<typeof getFunctionName>[0], args: Record<string, string>) {
      acts[getFunctionName(reference)]?.(args);
      tell();
      return Promise.resolve(null);
    },
  };
  return client as unknown as ConvexClient;
}
