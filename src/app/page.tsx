import { fetchAllDashboardData } from "@/lib/dashboard-queries";
import { fetchRecentNews } from "@/lib/news/queries";
import { computeHomeOverview } from "@/lib/home-overview";
import { getStressHistory } from "@/lib/digest/read";
import { CuratorsHome } from "./home-client";

// ISR aligned to the ingestion cadence: the cron revalidates this page on
// completion (see /api/cron/*); 6h is the fallback ceiling if a trigger is missed.
export const revalidate = 21600;

export default async function Page() {
  const [data, news, stress] = await Promise.all([
    fetchAllDashboardData({
      page: 1,
      pageSize: 100,
      sortBy: "aum",
      sortOrder: "desc",
    }),
    fetchRecentNews(12),
    getStressHistory(8),
  ]);

  // The whole ranking, for everyone: the page is the same signed in or out,
  // so the ISR copy is the final page and nothing is fetched again after load.
  const curators = data.curators.data.curators;
  const overview = computeHomeOverview(curators);

  return (
    <CuratorsHome
      // Drop the per-vault array from the home payload — only /compare reads it (via
      // /api/dashboard). Keeps the highest-traffic page's RSC payload slim.
      curators={curators.map((c) => ({ ...c, vaults: [] }))}
      stats={data.curators.data.stats}
      apyDist={data.apyDistribution ?? null}
      news={news}
      overview={overview}
      stress={stress}
    />
  );
}
