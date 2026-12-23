/** The fonts and colour tokens of the local view's `app.css`, so both surfaces share one set. */
export function tokens(css) {
  const fonts = css.match(/@font-face \{[^}]*\}/g);
  const root = css.match(/:root \{[^}]*\}/);
  if (!fonts || !root) throw new Error("app.css holds no @font-face or no :root block");
  return `${fonts.join("\n")}\n${root[0]}\n`;
}

/** The page's Content-Security-Policy: itself, its Convex deployment and Sentry when a DSN is set (ADR-0002, H6). */
export function policy(convex, dsn) {
  const { host } = new URL(convex);
  const secure = convex.startsWith("https:");
  const connect = [`${secure ? "https" : "http"}://${host}`, `${secure ? "wss" : "ws"}://${host}`];
  if (dsn) connect.push(new URL(dsn).origin);
  return [
    "default-src 'none'",
    "script-src 'self'",
    "style-src 'self'",
    "font-src 'self'",
    "img-src data:",
    `connect-src ${connect.join(" ")}`,
    "base-uri 'none'",
    "form-action 'none'",
  ].join("; ");
}
