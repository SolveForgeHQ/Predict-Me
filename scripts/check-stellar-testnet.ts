/**
 * Read-only verification script for the deployed Stellar Testnet contract.
 * Uses simulation only (no signing, no transaction submission).
 *
 * Reads configuration from env vars (or apps/web/.env.local if present):
 *   NEXT_PUBLIC_STELLAR_CONTRACT_ID
 *   NEXT_PUBLIC_STELLAR_RPC_URL
 *   NEXT_PUBLIC_STELLAR_NETWORK_PASSPHRASE
 *   NEXT_PUBLIC_STELLAR_TOKEN_ID
 *
 * Run:
 *   pnpm exec tsx scripts/check-stellar-testnet.ts
 */

import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { StellarMarketClient, formatStroops } from "../packages/core/src/stellar";

function loadEnvLocal() {
  const envPath = resolve(process.cwd(), "apps/web/.env.local");
  if (!existsSync(envPath)) return;
  const content = readFileSync(envPath, "utf8");
  for (const line of content.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    const val = trimmed.slice(eq + 1).trim();
    if (!process.env[key]) {
      process.env[key] = val;
    }
  }
}

async function main() {
  loadEnvLocal();

  const client = new StellarMarketClient();

  const [admin, token, minStake, gracePeriod, marketCount] = await Promise.all([
    client.getAdmin(),
    client.getToken(),
    client.getMinStake(),
    client.getGracePeriod(),
    client.getMarketCount(),
  ]);

  console.log("=== Stellar Testnet Contract Config (read-only simulation) ===");
  console.log("Contract ID:   ", process.env.NEXT_PUBLIC_STELLAR_CONTRACT_ID);
  console.log("RPC URL:       ", process.env.NEXT_PUBLIC_STELLAR_RPC_URL ?? "https://soroban-testnet.stellar.org");
  console.log("Admin:         ", admin);
  console.log("Token:         ", token);
  console.log("Min stake:     ", minStake !== null ? `${minStake.toString()} stroops (${formatStroops(minStake)} XLM)` : null);
  console.log("Grace period:  ", gracePeriod !== null ? `${gracePeriod} seconds` : null);
  console.log("Market count:  ", marketCount);

  console.log("\n=== Smoke-Test Markets ===");
  const markets = await client.listMarkets();
  for (const m of markets) {
    console.log(`\nMarket #${m.id}: ${m.question}`);
    console.log("  Status:              ", m.status);
    console.log("  Category:            ", m.category);
    console.log("  Outcomes:            ", m.outcomes.join(", "));
    console.log("  Pools (XLM):         ", m.pools.join(", "));
    console.log("  Total pool (XLM):    ", m.totalPool);
    console.log("  Resolved index:      ", m.resolvedOutcomeIndex ?? "N/A");
    console.log("  Resolution criteria: ", m.resolutionCriteria ?? "(none)");
    console.log("  End time:            ", new Date(m.endTime).toISOString());
  }
}

main().catch((err) => {
  console.error("Failed to query Stellar Testnet contract:", err);
  process.exit(1);
});
