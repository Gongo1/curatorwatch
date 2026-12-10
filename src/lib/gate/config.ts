// Accounts feature flag. NEXT_PUBLIC_ so it's a build-time constant on the
// client (stable hook order for the flag-switched components) and readable
// server-side in routes/middleware. Off = no accounts at all, everything open.
export const GATE_ENABLED =
  process.env.NEXT_PUBLIC_FEATURE_ACCOUNT_GATE === "true";

/**
 * Access policy (2026-12-09): the data is open to read. Anyone can browse the
 * ranking, curator and vault pages, yields, fees, liquidations, the change
 * feed and Curator Daily without an account. A free account is needed only
 * for the tools below and for email subscriptions.
 *
 * This replaced the 2026-07-28 hard wall (home page with the top 3 rows, then
 * sign-up for everything else).
 */
export const ACCOUNT_TOOL_PATHS = ["/compare", "/calculator", "/portfolio"] as const;

/** API routes behind an account: the tools' own endpoints and alert sign-up. */
export const ACCOUNT_API_PATHS = ["/api/alerts/subscribe", "/api/portfolio"] as const;

/** True for a page that needs an account (a tool path or anything under it). */
export function requiresAccount(pathname: string): boolean {
  return ACCOUNT_TOOL_PATHS.some((p) => pathname === p || pathname.startsWith(`${p}/`));
}

/** Google OAuth button. Ships dark until the Google social connection is
 *  configured on the Clerk instance (prod needs custom OAuth credentials). */
export const GOOGLE_AUTH_ENABLED =
  process.env.NEXT_PUBLIC_FEATURE_GOOGLE_AUTH === "true";

export const HANDLE_RE = /^[a-z0-9-]{3,20}$/;

/** Post-auth return destinations must be same-origin paths (no open redirects). */
export function safeNextPath(raw: string | null): string | null {
  return raw && raw.startsWith("/") && !raw.startsWith("//") ? raw : null;
}

/** Derive the pre-filled handle suggestion from an email local part. */
export function suggestHandle(email: string): string {
  const base = email
    .split("@")[0]
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 20);
  return base.length >= 3 ? base : `user-${base}`.slice(0, 20);
}
