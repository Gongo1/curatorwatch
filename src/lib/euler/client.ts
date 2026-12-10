/**
 * Fetch client for Euler vault data (P2 of the coverage roadmap).
 *
 * Two public surfaces, both unauthenticated:
 *  - Vault state: the Euler Data API v3, `https://v3.euler.finance/v3/{evk|earn}/vaults`
 *    (documented at https://v3.euler.finance/v3/docs; anonymous tier
 *    100 req/min per IP, an optional `X-API-Key` raises it). Paginated
 *    (offset/limit, meta.total), per chain. `evk` = EVK lending vaults (each
 *    curated cluster is a set of these), `earn` = EulerEarn aggregator vaults.
 *    TVL arrives as `totalSupplyUsd`; APY as percent.
 *    History: until 2026-07-08 this client read the same payloads through the
 *    app's proxy (`app.euler.finance/api/v3/*`). The app then locked
 *    `/api/internal/*` (403 "not a public contract"), the fetch silently
 *    returned nothing, and Euler froze for 12 weeks — so every failure below
 *    now throws instead of degrading to "no vaults".
 *  - Curator attribution: the same v3 API's label endpoints,
 *    `/v3/labels/vaults?chainId=` (one row per labeled vault: owning entity,
 *    product, deprecation) and `/v3/labels/entities` (entity display name/url).
 *    History: until 2026-12-02 this read static files from
 *    `labels.euler.finance/master/{chainId}/` (the euler-xyz/euler-labels
 *    repo). Euler archived that repo on 2026-11-02 and the host stopped
 *    resolving a month later, which failed every chain ("fetch failed") and
 *    froze Euler for 8 days. Checked 2026-12-09 on all 11 chains: every vault
 *    the old files attributed carries the same entity in the API, which also
 *    labels EulerEarn vaults (the files only listed their addresses).
 *
 * CuratorWatch ingests ONLY labeled (entity-attributed) vaults: EVK vault
 * deployment is permissionless and the unlabeled tail is exactly the junk a
 * curator-first directory must keep out. The `euler-dao` entity is excluded —
 * protocol self-governance is not a curator (same stance as the Turtle
 * protocol denylist).
 */

const EULER_API_BASE = "https://v3.euler.finance/v3";
const PAGE_LIMIT = 100;
// The v3 API hides "hidden" vaults from discovery by default; request them
// too so a curator's wound-down vault is still counted (policy stays ours).
const VISIBILITY = "visible,warning,hidden";
/** Per-request cap for the v3 API and the labels bucket. */
const REQUEST_TIMEOUT_MS = 15_000;

/**
 * Signal for one outbound request: aborts after `ms`, or earlier when the
 * caller's run-level `signal` aborts (the collector's fetch budget). A hung
 * socket can then never hold the cron until Vercel kills it.
 */
export function requestSignal(signal: AbortSignal | undefined, ms: number): AbortSignal {
  const timeout = AbortSignal.timeout(ms);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

/**
 * Chains the v3 Data API serves (verified 2026-09-30). Sonic (146) is read
 * on-chain (see onchain.ts); Berachain, Swell, TAC and BOB answer
 * CHAIN_NOT_SUPPORTED and are not covered. Any error on a listed chain —
 * including a 404 — is a real failure and throws.
 */
export const EULER_CHAIN_IDS = [
  1, // Ethereum
  8453, // Base
  9745, // Plasma
  56, // BNB Chain
  43114, // Avalanche
  42161, // Arbitrum
  143, // Monad
  999, // HyperEVM
  130, // Unichain
  59144, // Linea
];

export interface EulerApiVault {
  chainId: number;
  address: string;
  vaultType?: string; // "evk" on the evk endpoint; absent on earn
  name: string;
  symbol: string;
  decimals: number;
  asset: {
    address: string;
    symbol: string;
    decimals: number;
    name?: string;
  } | null;
  totalAssets: string;
  totalSupplyUsd: number | null;
  supplyApy: number | null; // percent (e.g. 11.39 = 11.39%)
  apy7d?: number | null;
  apy30d?: number | null;
  utilization?: number | null;
  createdAt?: string | null; // ISO timestamp
  visibility?: { status?: string; reason?: string | null } | null;
}

/**
 * Fetch every vault of one kind on one chain, paging via offset/limit.
 * Throws on any non-OK response or malformed page — never returns a partial
 * or empty list for a failed call.
 */
export async function fetchEulerVaults(
  chainId: number,
  kind: "evk" | "earn",
  signal?: AbortSignal
): Promise<EulerApiVault[]> {
  return fetchEulerPaged<EulerApiVault>(
    `/${kind}/vaults?chainId=${chainId}&visibility=${VISIBILITY}`,
    `${kind} chain ${chainId}`,
    signal
  );
}

// ─── Labels (curator attribution) ────────────────────────────────────────────

export interface EulerAttribution {
  entitySlug: string;
  entityName: string;
  entityUrl?: string;
  productName: string;
}

/** One labeled vault, normalized from `/v3/labels/vaults`. */
export interface EulerVaultLabel {
  /**
   * Vault address exactly as the API publishes it (EIP-55 mixed case). Do not
   * lowercase it here: the Sonic reader uses it as the Vault row key, which is
   * matched case-sensitively. Lowercasing it (2026-12-10, for a few minutes)
   * made that run create a second row for each Sonic vault.
   */
  address: string;
  /** "evk" | "earn" | "securitize" (as the API reports it). */
  vaultType: string | null;
  /** Owning entity slug; null when no curator holds the vault. */
  entitySlug: string | null;
  /** Entity display name; null when unowned or the entity is unknown. */
  entityName: string | null;
  entityUrl?: string;
  /** The vault's own label name when it has one, else its product's name. */
  productName: string | null;
  deprecated: boolean;
  deprecationReason: string | null;
}

/** Entity slugs that must never become curators. */
const ENTITY_DENYLIST = new Set(["euler-dao"]);

interface EulerPage<T> {
  data: T[];
  meta?: { total?: number };
}

/**
 * Read every row of a paged v3 list (offset/limit, meta.total). Throws on any
 * non-OK response, malformed page or short read. A failed call never comes
 * back as a partial or empty list.
 */
async function fetchEulerPaged<T>(
  path: string,
  what: string,
  signal?: AbortSignal
): Promise<T[]> {
  const all: T[] = [];
  let offset = 0;
  let total = Infinity;
  const headers: Record<string, string> = { Accept: "application/json" };
  if (process.env.EULER_API_KEY) headers["X-API-Key"] = process.env.EULER_API_KEY;
  const sep = path.includes("?") ? "&" : "?";

  while (offset < total) {
    const url = `${EULER_API_BASE}${path}${sep}limit=${PAGE_LIMIT}&offset=${offset}`;
    const response = await fetch(url, { headers, signal: requestSignal(signal, REQUEST_TIMEOUT_MS) });
    if (!response.ok) {
      const detail = (await response.text().catch(() => "")).slice(0, 200);
      throw new Error(`Euler API error (${what} offset ${offset}): ${response.status} ${detail}`);
    }
    const body = (await response.json()) as EulerPage<T>;
    if (!body || !Array.isArray(body.data) || typeof body.meta?.total !== "number") {
      throw new Error(`Unexpected Euler ${what} response shape`);
    }
    all.push(...body.data);
    total = body.meta.total;
    if (body.data.length === 0) break; // defensive: never loop on an empty page
    offset += body.data.length;
  }

  if (all.length < total) {
    throw new Error(`Euler ${what}: paged ${all.length} of ${total} rows`);
  }
  return all;
}

interface ApiLabelEntity {
  id: string;
  name?: string | null;
  url?: string | null;
}

interface ApiVaultLabel {
  address: string;
  vaultType?: string | null;
  entityId?: string | null;
  isDeprecated?: boolean | null;
  deprecationReason?: string | null;
  resolved?: {
    name?: string | null;
    entityId?: string | null;
    deprecated?: boolean | null;
    deprecationReason?: string | null;
  } | null;
}

// The entity list is chain-independent and small (35 rows on 2026-12-09), and
// every chain of a run needs it: share one in-flight/just-finished read rather
// than fetching it once per chain. A failed read is not kept.
const ENTITY_CACHE_MS = 5 * 60_000;
let entityCache: { at: number; value: Promise<Map<string, ApiLabelEntity>> } | null = null;

function fetchEulerEntities(signal?: AbortSignal): Promise<Map<string, ApiLabelEntity>> {
  if (entityCache && Date.now() - entityCache.at < ENTITY_CACHE_MS) return entityCache.value;
  const value = fetchEulerPaged<ApiLabelEntity>("/labels/entities", "label entities", signal).then(
    (rows) => {
      // An empty registry would turn every vault "unlabeled" and the stale
      // sweep would then retire the whole source. That is an outage: throw.
      if (rows.length === 0) throw new Error("Euler label entities: empty list");
      return new Map(rows.map((e) => [e.id, e]));
    }
  );
  const entry = { at: Date.now(), value };
  entityCache = entry;
  value.catch(() => {
    if (entityCache === entry) entityCache = null;
  });
  return value;
}

/**
 * Every labeled vault on one chain, with its owning entity resolved to a
 * display name. A chain with no labels answers an empty list (HTTP 200), which
 * simply means no attribution there; any error throws.
 */
export async function fetchEulerVaultLabels(
  chainId: number,
  signal?: AbortSignal
): Promise<EulerVaultLabel[]> {
  const [entities, rows] = await Promise.all([
    fetchEulerEntities(signal),
    fetchEulerPaged<ApiVaultLabel>(
      `/labels/vaults?chainId=${chainId}`,
      `vault labels chain ${chainId}`,
      signal
    ),
  ]);

  return rows.map((row) => {
    const entitySlug = row.entityId ?? row.resolved?.entityId ?? null;
    const entity = entitySlug ? entities.get(entitySlug) : undefined;
    return {
      address: row.address,
      vaultType: row.vaultType ?? null,
      entitySlug,
      entityName: entity?.name?.trim() || null,
      entityUrl: entity?.url ?? undefined,
      productName: row.resolved?.name?.trim() || null,
      deprecated: !!(row.isDeprecated || row.resolved?.deprecated),
      deprecationReason: row.deprecationReason ?? row.resolved?.deprecationReason ?? null,
    };
  });
}

/**
 * Build the vault-address → curator-entity map for one chain, plus the set of
 * deprecated vault addresses (e.g. TelosC's frozen Stream-exposure markets:
 * insolvent/stuck positions that must never appear as live TVL). Addresses are
 * lowercased. Vaults in denylisted or unknown entities are omitted (the
 * collector skips unattributed EVK vaults).
 */
export async function fetchEulerAttribution(
  chainId: number,
  signal?: AbortSignal
): Promise<{ attribution: Map<string, EulerAttribution>; deprecated: Set<string> }> {
  const labels = await fetchEulerVaultLabels(chainId, signal);

  const attribution = new Map<string, EulerAttribution>();
  const deprecated = new Set<string>();

  for (const label of labels) {
    const address = label.address.toLowerCase();
    if (label.deprecated) deprecated.add(address);
    if (!label.entitySlug || ENTITY_DENYLIST.has(label.entitySlug)) continue;
    if (!label.entityName) continue;
    attribution.set(address, {
      entitySlug: label.entitySlug,
      entityName: label.entityName,
      entityUrl: label.entityUrl,
      // A label with no name of its own and no product still has an owner;
      // the entity name stands in so curator resolution has a non-empty hint.
      productName: label.productName ?? label.entityName,
    });
  }

  return { attribution, deprecated };
}
