import { clerkMiddleware, createRouteMatcher } from "@clerk/nextjs/server";
import { NextResponse } from "next/server";
import { ACCOUNT_API_PATHS, ACCOUNT_TOOL_PATHS } from "@/lib/gate/config";

// Reading is open; the tools need an account (policy and the path lists live
// in lib/gate/config). An anonymous request for a tool page goes to the home
// page with the create-account/sign-in modal open (?join=1) and returns to the
// tool afterwards; an anonymous call to a tool API gets 401. Everything else,
// signed in or not, passes straight through. When the accounts flag is off (or
// the Clerk key is absent) this is a pure pass-through.
//
// Routes are open unless listed, so the email links (/api/alerts/confirm,
// /api/alerts/unsubscribe) work in a browser that has no session. Under the
// earlier allowlist they answered 401 to a signed-out reader.
const gateEnabled =
  process.env.NEXT_PUBLIC_FEATURE_ACCOUNT_GATE === "true" &&
  !!process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY;

const needsAccount = createRouteMatcher([
  ...ACCOUNT_TOOL_PATHS.map((p) => `${p}(.*)`),
  ...ACCOUNT_API_PATHS.map((p) => `${p}(.*)`),
]);

export default gateEnabled
  ? clerkMiddleware(async (auth, req) => {
      if (!needsAccount(req)) return;
      const { userId } = await auth();
      if (userId) return;
      if (req.nextUrl.pathname.startsWith("/api/")) {
        return NextResponse.json(
          { success: false, error: "account_required" },
          { status: 401 }
        );
      }
      const url = req.nextUrl.clone();
      const next = req.nextUrl.pathname + req.nextUrl.search;
      url.pathname = "/";
      url.search = `?join=1&next=${encodeURIComponent(next)}`;
      return NextResponse.redirect(url);
    })
  : () => NextResponse.next();

export const config = {
  matcher: [
    // All routes except static assets and Next internals.
    "/((?!_next|[^?]*\\.(?:html?|css|js(?!on)|jpe?g|webp|png|gif|svg|ttf|woff2?|ico|csv|docx?|xlsx?|zip|webmanifest)).*)",
    "/(api|trpc)(.*)",
  ],
};
