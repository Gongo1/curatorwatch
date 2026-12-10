import { NextRequest, NextResponse } from "next/server";
import { withCronRun } from "@/lib/cron-run";
import { alertAdminOnce, getHealthReport } from "@/lib/health/report";

export const maxDuration = 60;
export const dynamic = "force-dynamic";

/**
 * Health cron (vercel.json, 04:50 + 16:50 UTC: after the market-data run and
 * before the 05:00 digest). Runs the freshness SLAs, cron run log and quality
 * assertions; any breach makes the run "partial" (HTTP 500) and emails
 * ALERT_ADMIN_EMAIL, once per breach key per UTC day.
 */
export async function GET(request: NextRequest) {
  const cronSecret = process.env.CRON_SECRET;
  if (cronSecret) {
    const authHeader = request.headers.get("authorization");
    const urlSecret = request.nextUrl.searchParams.get("secret");
    if (authHeader !== `Bearer ${cronSecret}` && urlSecret !== cronSecret) {
      return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 });
    }
  }

  return withCronRun("health", async () => {
    const report = await getHealthReport();
    const alert = await alertAdminOnce(report.breaches);

    // adminEmail first: the run log keeps 2,000 chars of the joined step
    // errors, and a failed alert email must not be the part that gets cut.
    const stepErrors: Record<string, string> = {};
    if (alert.error) stepErrors.adminEmail = alert.error;
    for (const b of report.breaches) stepErrors[b.key] = b.message;
    if (report.breaches.length > 0) {
      console.error("[CRON] Health breaches:", report.breaches);
    }

    return { rowsWritten: alert.emailed.length, stepErrors, body: { report, alert } };
  });
}
