/** Escape a dynamic text before it reaches `innerHTML`. */
export const esc = (value: unknown): string =>
  String(value ?? "").replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] ?? c,
  );

/** A span of the wave's time: `45s`, `12m`, `1h 05m`. */
export function duration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "–";
  const seconds = Math.floor(ms / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  return `${hours}h ${String(minutes % 60).padStart(2, "0")}m`;
}

/** Measured cost, and the estimate apart from it under `≈`; a dash without either. */
export function cost(measured: number | null, estimated: number | null): string {
  const parts = [];
  if (measured !== null) parts.push(`$${measured.toFixed(2)}`);
  if (estimated !== null) parts.push(`≈$${estimated.toFixed(2)}`);
  return parts.join(" ") || "–";
}

export const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;
