import type { AuthConfig } from "convex/server";
import { env } from "./_generated/server";

// WorkOS AuthKit signs the readers of a private yard in (ADR-0003); a yard without sign-in accepts no
// token at all. Both issuers belong to the client: AuthKit writes either into its tokens.
const clientId = env.WORKOS_CLIENT_ID;
const jwks = `https://api.workos.com/sso/jwks/${clientId}`;

export default {
  providers:
    clientId === "none"
      ? []
      : [
          { type: "customJwt", issuer: "https://api.workos.com/", algorithm: "RS256", jwks, applicationID: clientId },
          { type: "customJwt", issuer: `https://api.workos.com/user_management/${clientId}`, algorithm: "RS256", jwks },
        ],
} satisfies AuthConfig;
