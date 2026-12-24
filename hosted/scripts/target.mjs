/** Variables that would send a command for the private yard to another deployment. */
const OTHERS = /^(?:VITE_)?CONVEX_|^WORKOS_/;
const NEEDED = ["CONVEX_DEPLOYMENT", "CONVEX_URL", "WORKOS_CLIENT_ID"];

function variables(file) {
  const own = {};
  for (const line of file.split("\n")) {
    const found = line.match(/^\s*([A-Z_]+)\s*=\s*(.*?)\s*(?:#.*)?$/);
    if (found) own[found[1]] = found[2].replace(/^(["'])(.*)\1$/, "$2");
  }
  return own;
}

/** The environment of a command for the private yard: `env` without what names another deployment,
 * and `file`, the text of hosted/.env.private.local. `other` is the text of hosted/.env.local, which
 * names the yard that the commands without `private` reach. */
export function privateEnvironment(env, file, other = "") {
  const own = variables(file);
  const missing = NEEDED.filter((name) => !own[name]);
  if (missing.length) throw new Error(`.env.private.local lacks ${missing.join(", ")}`);
  if (own.WORKOS_CLIENT_ID === "none") throw new Error("a private yard needs a WorkOS client");
  if (variables(other).CONVEX_DEPLOYMENT === own.CONVEX_DEPLOYMENT) {
    throw new Error(".env.private.local names the deployment of .env.local; a private yard has a project of its own");
  }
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
