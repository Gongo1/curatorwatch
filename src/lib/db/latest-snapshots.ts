import type { VaultSnapshot } from "@prisma/client";
import { prisma } from "@/lib/db";

/**
 * The latest VaultSnapshot of each vault, keyed by vault id.
 *
 * Use this instead of a nested `snapshots: { orderBy: { timestamp: "desc" },
 * take: 1 }` whenever the parent query returns more than one vault. Prisma
 * does not push a nested `take` down to SQL: it selects EVERY snapshot of
 * every parent vault (`WHERE "vaultId" IN (...)`, no limit) and keeps the
 * first per vault in memory. With 1,325 vaults and ~880 snapshots each that
 * was 1.17M rows and over 1 GB per request, 12-29 s per page on a local
 * database (measured 2026-12-09), and it grows with every collection run.
 * /api/dashboard took 25-49 s in production.
 *
 * Here each vault costs one probe of the (vaultId, timestamp) index: 0.4 s for
 * all 1,325 vaults, independent of how much history exists.
 *
 * Vaults with no snapshot are simply absent from the map.
 */
export async function latestSnapshotByVault(
  vaultIds: readonly string[]
): Promise<Map<string, VaultSnapshot>> {
  const ids = [...new Set(vaultIds)];
  if (ids.length === 0) return new Map();

  const rows = await prisma.$queryRaw<VaultSnapshot[]>`
    SELECT s.*
    FROM unnest(${ids}::text[]) AS v(id)
    CROSS JOIN LATERAL (
      SELECT *
      FROM "VaultSnapshot" x
      WHERE x."vaultId" = v.id
      ORDER BY x."timestamp" DESC
      LIMIT 1
    ) s`;

  return new Map(rows.map((row) => [row.vaultId, row]));
}

/**
 * Give each vault row a `snapshots` array holding its latest snapshot (empty
 * when it has none): the shape the nested include produced, so code reading
 * `vault.snapshots[0]` works unchanged.
 */
export async function withLatestSnapshot<T extends { id: string }>(
  vaults: readonly T[]
): Promise<Array<T & { snapshots: VaultSnapshot[] }>> {
  const latest = await latestSnapshotByVault(vaults.map((v) => v.id));
  return vaults.map((v) => {
    const snapshot = latest.get(v.id);
    return { ...v, snapshots: snapshot ? [snapshot] : [] };
  });
}

/**
 * The same for curator rows that carry a `vaults` array (a curator query with
 * `include: { vaults: ... }`): every vault of every curator gets `snapshots`.
 * One lookup covers all the curators passed in.
 */
export async function withLatestVaultSnapshots<C extends { vaults: { id: string }[] }>(
  curators: readonly C[]
): Promise<
  Array<Omit<C, "vaults"> & { vaults: Array<C["vaults"][number] & { snapshots: VaultSnapshot[] }> }>
> {
  const latest = await latestSnapshotByVault(
    curators.flatMap((c) => c.vaults.map((v) => v.id))
  );
  return curators.map((c) => ({
    ...c,
    vaults: c.vaults.map((v) => {
      const snapshot = latest.get(v.id);
      return { ...v, snapshots: snapshot ? [snapshot] : [] };
    }),
  }));
}
