import { GraphQLClient } from "graphql-request";

const MORPHO_API_URL =
  process.env.MORPHO_API_URL || "https://api.morpho.org/graphql";

export const morphoClient = new GraphQLClient(MORPHO_API_URL, {
  headers: {
    "Content-Type": "application/json",
  },
});

/**
 * Morpho REST API base. Morpho is retiring the GraphQL API above (deprecated
 * 2026-11-19, removal 2027-01-31) in favour of these `/v0` routes; the curator
 * registry already reads from here. Derived from MORPHO_API_URL's origin so a
 * single env var still points both at the same deployment.
 */
export const MORPHO_REST_URL =
  process.env.MORPHO_REST_URL || new URL("/v0", MORPHO_API_URL).toString();
