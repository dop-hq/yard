import type { AuthConfig } from "convex/server";
import { env } from "./_generated/server";

// WorkOS AuthKit signs people in (ADR-0003); a yard without sign-in accepts no token at all. The issuer
// belongs to the WorkOS environment, not to one application of it, and its tokens carry no audience;
// so `signedIn` in access.ts checks which application a token was made for.
export default {
  providers:
    env.WORKOS_CLIENT_ID === "none"
      ? []
      : [
          {
            type: "customJwt",
            issuer: env.WORKOS_ISSUER,
            algorithm: "RS256",
            jwks: `https://api.workos.com/sso/jwks/${env.WORKOS_CLIENT_ID}`,
          },
        ],
} satisfies AuthConfig;
