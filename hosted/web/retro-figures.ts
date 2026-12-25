// The figures of a retro as a person reads them: named, in units, per task, and against the one before.

type Figures = Partial<Record<string, number>>;

export interface Figure {
  label: string;
  value: number;
  text: string;
  /** Whether more of it is bad news; undefined for a figure that is neither. */
  lessIsBetter?: boolean;
}

const minutes = (seconds: number): string => {
  const whole = Math.round(seconds / 60);
  return whole < 60 ? `${whole} min` : `${Math.floor(whole / 60)} h ${whole % 60} min`;
};
const one = (value: number): string => String(Math.round(value * 10) / 10);
const millions = (value: number): string => `${one(value / 1_000_000)} M`;

export function shown(figures: Figures): Figure[] {
  const { tasks, wall_seconds, tokens_total, tokens_cache_share, review_rounds, findings_left_open_at_end, resumes } =
    figures;
  const found: Figure[] = [];
  const add = (label: string, value: number | undefined, text: (value: number) => string, lessIsBetter?: boolean) => {
    if (value !== undefined && Number.isFinite(value)) found.push({ label, value, text: text(value), lessIsBetter });
  };
  const per = (value: number | undefined) => (value !== undefined && tasks ? value / tasks : undefined);
  add("Tasks", tasks, one);
  add("Duration", wall_seconds, minutes);
  add("Time per task", per(wall_seconds), minutes, true);
  add("Tokens per task", per(tokens_total), millions, true);
  add("Cache share", tokens_cache_share, (value) => `${Math.round(value * 100)} %`, false);
  add("Review rounds per task", per(review_rounds), one, true);
  add("Findings left open", findings_left_open_at_end, one, true);
  add("Resumes", resumes, one, true);
  return found;
}

/** How a figure moved since `before`; null when it did not, or was not measured there. */
export function change(figure: Figure, before: Figure[]): { text: string; tone: string } | null {
  const old = before.find((one) => one.label === figure.label);
  if (!old || old.text === figure.text) return null;
  const up = figure.value > old.value;
  const tone = figure.lessIsBetter === undefined ? "" : up === figure.lessIsBetter ? "worse" : "better";
  return { text: `${up ? "▲" : "▼"} was ${old.text}`, tone };
}

/** A retro's name as a title and a date: `2026-12-22-wave-19` is wave 19 of 22 December. */
export function wordsOf(name: string): { title: string; date: string } {
  const [, day, rest] = /^(\d{4}-\d{2}-\d{2})-(.+)$/.exec(name) ?? [];
  const title = (rest ?? name).replaceAll("-", " ");
  return {
    title: title.charAt(0).toUpperCase() + title.slice(1),
    date: day
      ? new Date(`${day}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" })
      : "",
  };
}

/** The one line under a retro in the list. */
export const when = (figures: Figures): string =>
  [figures.tasks !== undefined ? `${figures.tasks} tasks` : "", figures.wall_seconds ? minutes(figures.wall_seconds) : ""]
    .filter(Boolean)
    .join(" · ");
