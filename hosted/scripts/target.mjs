/** Variables that would send a command for the private yard to another deployment. */
const OTHERS = /^(?:VITE_)?CONVEX_|^WORKOS_/;
const NEEDED = ["CONVEX_DEPLOYMENT", "CONVEX_URL", "WORKOS_CLIENT_ID"];

/** The environment of a command for the private yard: `env` without what names another deployment,
 * and `file`, the text of hosted/.env.private.local. */
export function privateEnvironment(env, file) {
  const own = {};
  for (const line of file.split("\n")) {
    const found = line.match(/^\s*([A-Z_]+)\s*=\s*(.*?)\s*(?:#.*)?$/);
    if (found) own[found[1]] = found[2].replace(/^(["'])(.*)\1$/, "$2");
  }
  const missing = NEEDED.filter((name) => !own[name]);
  if (missing.length) throw new Error(`.env.private.local lacks ${missing.join(", ")}`);
  if (own.WORKOS_CLIENT_ID === "none") throw new Error("a private yard needs a WorkOS client");
  const kept = Object.entries(env).filter(([name]) => !OTHERS.test(name));
  return { ...Object.fromEntries(kept), ...own };
}

/** Why a deployment with these variables is no private yard for `clientId`; null when it is one. */
export function openness(readers, client, clientId) {
  if (!readers) return "YARD_READERS is not set";
  if (readers === "everyone") return "YARD_READERS is `everyone`: this yard is public";
  if (client !== clientId) return "WORKOS_CLIENT_ID differs from the one in .env.private.local";
  return null;
}

/** Whether `readers` is a list of ids, none of them the word that opens a yard. */
export function named(readers) {
  const ids = readers.split(",").map((id) => id.trim());
  return ids.every((id) => /^\w+$/.test(id) && id !== "everyone");
}
