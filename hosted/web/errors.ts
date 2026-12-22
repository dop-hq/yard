import { captureException, init } from "@sentry/browser";

/** Integrations of the SDK that would send more than the page's own errors (ADR-0002, H6). */
const LEFT_OUT = new Set(["Breadcrumbs", "BrowserSession"]);

/**
 * Report the errors of the page's own code to Sentry; without a DSN the page runs the same and
 * reports nowhere. The SDK collects user data, cookies, headers and bodies unless told otherwise,
 * so every category is off.
 */
export function startErrorReporting(dsn: string, release: string): boolean {
  if (!dsn) return false;
  init({
    dsn,
    release,
    environment: location.hostname,
    integrations: (defaults) => defaults.filter((integration) => !LEFT_OUT.has(integration.name)),
    dataCollection: {
      userInfo: false,
      cookies: false,
      httpHeaders: false,
      httpBodies: [],
      urlQueryParams: false,
      stackFrameVariables: false,
    },
  });
  return true;
}

/** Report an error the page handled itself; a no-op without a DSN. */
export function report(error: unknown): void {
  captureException(error);
}
