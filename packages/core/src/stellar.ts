import {
  rpc,
  TransactionBuilder,
  Contract,
  Networks,
  BASE_FEE,
  nativeToScVal,
  scValToNative,
  xdr,
  Account,
} from "@stellar/stellar-sdk";
import type {
  Market,
  Position,
  MarketStatus,
  CreateMarketParams,
  BuySharesParams,
  ResolveMarketParams,
  ClaimWinningsParams,
  TransactionResult,
} from "@predict-me/types";
import {
  normalizeOutcomes,
  validateOutcomes,
  buildMarket,
  buildPosition,
} from "@predict-me/types";
import type { PredictionMarketClient } from "./interface";

// ── Constants ────────────────────────────────────────────────────

export const STROOPS_DECIMALS = 7;
export const STROOPS_PER_XLM = 10_000_000n;
const STATUS_CANCELLED = 4_294_967_295; // u32::MAX

/**
 * Valid StrKey Ed25519 zero-address used only as a dummy source account
 * for read-only `simulateTransaction` calls (never signs or submits).
 */
const READONLY_SIMULATION_SOURCE =
  "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";

// ── Amount conversion (pure BigInt / string — never floating point) ──

/**
 * Converts a human-readable XLM/token amount (string or number) into stroops (`i128` / `bigint`)
 * with 7 decimal places using exact string parsing and BigInt arithmetic.
 */
export function parseStroops(amount: string | number): bigint {
  let raw = typeof amount === "number" ? String(amount) : amount.trim();
  if (!raw) {
    throw new Error("Amount is required.");
  }

  // Handle scientific notation (e.g. "1e-7" or "1.5e2") without float multiplication
  const sciMatch = /^([+-]?)(\d+)(?:\.(\d+))?[eE]([+-]?\d+)$/.exec(raw);
  if (sciMatch) {
    const sign = sciMatch[1];
    const intPart = sciMatch[2];
    const fracPart = sciMatch[3] ?? "";
    const exp = parseInt(sciMatch[4], 10);
    const digits = intPart + fracPart;
    const decimalPos = intPart.length + exp;
    if (decimalPos <= 0) {
      raw = `${sign}0.${"0".repeat(-decimalPos)}${digits}`;
    } else if (decimalPos >= digits.length) {
      raw = `${sign}${digits}${"0".repeat(decimalPos - digits.length)}`;
    } else {
      raw = `${sign}${digits.slice(0, decimalPos)}.${digits.slice(decimalPos)}`;
    }
  }

  if (raw.startsWith("-")) {
    throw new Error("Amount must be greater than 0.");
  }
  if (raw.startsWith("+")) {
    raw = raw.slice(1);
  }

  const match = /^(\d+)(?:\.(\d+))?$/.exec(raw);
  if (!match) {
    throw new Error(`Invalid amount "${amount}".`);
  }

  const wholeStr = match[1];
  const fracStr = match[2] ?? "";
  if (fracStr.length > STROOPS_DECIMALS) {
    throw new Error(
      `Amount "${amount}" exceeds ${STROOPS_DECIMALS} decimal places (1 stroop precision).`
    );
  }

  const paddedFrac = fracStr.padEnd(STROOPS_DECIMALS, "0");
  const stroops = BigInt(wholeStr) * STROOPS_PER_XLM + BigInt(paddedFrac || "0");
  if (stroops <= 0n) {
    throw new Error("Amount must be greater than 0.");
  }
  return stroops;
}

/**
 * Formats an `i128` stroops `bigint` (or numeric string) into a decimal string
 * with up to 7 fractional digits, without floating-point arithmetic.
 */
export function formatStroops(stroops: bigint | string): string {
  const value = typeof stroops === "string" ? BigInt(stroops) : stroops;
  const negative = value < 0n;
  const abs = negative ? -value : value;
  const whole = abs / STROOPS_PER_XLM;
  const frac = abs % STROOPS_PER_XLM;
  if (frac === 0n) {
    return `${negative ? "-" : ""}${whole.toString()}`;
  }
  const fracStr = frac.toString().padStart(STROOPS_DECIMALS, "0").replace(/0+$/, "");
  return `${negative ? "-" : ""}${whole.toString()}.${fracStr}`;
}

/**
 * Converts stroops to a JS `number` only at display/interface boundaries.
 */
function stroopsToDisplayNumber(stroops: bigint | number | string): number {
  const formatted = formatStroops(
    typeof stroops === "number" ? BigInt(Math.trunc(stroops)) : stroops
  );
  return Number(formatted);
}

// ── Error mapping ────────────────────────────────────────────────

/**
 * Maps Soroban contract panics, simulation failures, and Stellar wallet errors
 * into clear user-facing error messages.
 */
export function mapStellarError(err: unknown): string {
  const raw =
    err instanceof Error
      ? err.message
      : typeof err === "string"
      ? err
      : JSON.stringify(err) ?? "Unknown Stellar error";
  const lower = raw.toLowerCase();

  // Wallet rejection
  if (
    lower.includes("rejected") ||
    lower.includes("denied") ||
    lower.includes("cancelled") ||
    lower.includes("canceled") ||
    lower.includes("declined") ||
    lower.includes("closed modal")
  ) {
    return "Transaction was rejected in your wallet.";
  }

  // Minimum stake
  if (lower.includes("stake below minimum") || lower.includes("below minimum")) {
    return "Stake is below the minimum required amount.";
  }
  if (lower.includes("amount must be greater than 0")) {
    return "Stake amount must be greater than 0.";
  }

  // Market closed / finalised / not open
  if (
    lower.includes("market has closed") ||
    lower.includes("market is not open for trading") ||
    lower.includes("market is already finalised")
  ) {
    return "This market is closed and no longer accepting trades.";
  }

  // Admin / auth
  if (
    lower.includes("error(auth") ||
    lower.includes("invalidaction") ||
    lower.includes("unauthorized") ||
    lower.includes("require_auth")
  ) {
    return "Only the contract admin can perform this action.";
  }

  // Already claimed / nothing to claim or refund
  if (
    lower.includes("no winning shares to claim") ||
    lower.includes("nothing to refund")
  ) {
    return "Nothing to claim: winnings or refund have already been claimed, or you hold no eligible shares.";
  }

  // Lifecycle / validation errors
  if (lower.includes("market not found")) {
    return "Market not found on the Soroban contract.";
  }
  if (lower.includes("resolution too early")) {
    return "Market cannot be resolved before its close time.";
  }
  if (lower.includes("grace period not expired")) {
    return "Resolution grace period has not expired yet.";
  }
  if (lower.includes("market is not resolved yet")) {
    return "This market has not been resolved yet.";
  }
  if (lower.includes("market is not cancelled")) {
    return "Refunds are only available for cancelled markets.";
  }
  if (lower.includes("resolution criteria must not be empty")) {
    return "Resolution criteria is required.";
  }
  if (lower.includes("close time must be in the future")) {
    return "Close time must be in the future.";
  }
  if (lower.includes("invalid outcome index")) {
    return "Invalid outcome index selected.";
  }
  if (lower.includes("contract not initialized")) {
    return "Soroban contract is not initialized.";
  }

  return raw;
}

// ── Config & Client ──────────────────────────────────────────────

export interface StellarMarketClientConfig {
  contractId?: string;
  rpcUrl?: string;
  networkPassphrase?: string;
  tokenId?: string;
  signTransaction?: (xdrString: string) => Promise<string>;
  defaultCallerPublicKey?: string;
}

function readEnv(key: string): string | undefined {
  if (typeof process === "undefined" || !process.env) return undefined;
  return process.env[key];
}

export class StellarMarketClient implements PredictionMarketClient {
  private readonly contractId: string;
  private readonly rpcUrl: string;
  private readonly networkPassphrase: string;
  private readonly tokenId: string;
  private readonly signTransactionFn?: (xdrString: string) => Promise<string>;
  private readonly defaultCallerPublicKey?: string;
  private readonly server?: rpc.Server;
  private readonly contract?: Contract;

  constructor(config: StellarMarketClientConfig = {}) {
    this.contractId =
      config.contractId ??
      readEnv("NEXT_PUBLIC_STELLAR_CONTRACT_ID") ??
      readEnv("NEXT_PUBLIC_MARKET_CONTRACT_ID") ??
      "";
    this.rpcUrl =
      config.rpcUrl ??
      readEnv("NEXT_PUBLIC_STELLAR_RPC_URL") ??
      readEnv("NEXT_PUBLIC_SOROBAN_RPC_URL") ??
      "https://soroban-testnet.stellar.org";
    this.networkPassphrase =
      config.networkPassphrase ??
      readEnv("NEXT_PUBLIC_STELLAR_NETWORK_PASSPHRASE") ??
      Networks.TESTNET;
    this.tokenId =
      config.tokenId ??
      readEnv("NEXT_PUBLIC_STELLAR_TOKEN_ID") ??
      "";
    this.signTransactionFn = config.signTransaction;
    this.defaultCallerPublicKey = config.defaultCallerPublicKey;

    if (this.rpcUrl) {
      try {
        this.server = new rpc.Server(this.rpcUrl, {
          allowHttp: this.rpcUrl.startsWith("http://"),
        });
      } catch {
        // Invalid URL — caught at runtime when methods are called
      }
    }
    if (this.contractId) {
      try {
        this.contract = new Contract(this.contractId);
      } catch {
        // Invalid contract ID — caught at runtime when methods are called
      }
    }
  }

  public getConfiguredTokenId(): string {
    return this.tokenId;
  }

  private assertConfigured(): { server: rpc.Server; contract: Contract } {
    if (!this.contract || !this.contractId || !this.rpcUrl || !this.server) {
      throw new Error(
        "Stellar contract ID or RPC URL is not configured. Set NEXT_PUBLIC_STELLAR_CONTRACT_ID and NEXT_PUBLIC_STELLAR_RPC_URL."
      );
    }
    return { server: this.server, contract: this.contract };
  }

  // ── Simulation-only read helper (no signing) ─────────────────

  private async simulateRead<T = unknown>(
    method: string,
    args: xdr.ScVal[] = []
  ): Promise<T | null> {
    const { server, contract } = this.assertConfigured();
    const sourceKey = this.defaultCallerPublicKey || READONLY_SIMULATION_SOURCE;
    const account = new Account(sourceKey, "0");

    const tx = new TransactionBuilder(account, {
      fee: BASE_FEE,
      networkPassphrase: this.networkPassphrase,
    })
      .addOperation(contract.call(method, ...args))
      .setTimeout(30)
      .build();

    const simResult = await server.simulateTransaction(tx);
    if (rpc.Api.isSimulationError(simResult)) {
      throw new Error(mapStellarError(simResult.error));
    }

    const retval = (simResult as rpc.Api.SimulateTransactionSuccessResponse).result?.retval;
    if (!retval || retval.switch().name === "scvVoid") {
      return null;
    }
    return scValToNative(retval) as T;
  }

  // ── Signed write helper ──────────────────────────────────────

  private async invokeContract(
    callerPublicKey: string,
    method: string,
    args: xdr.ScVal[]
  ): Promise<{ hash: string; returnValue?: xdr.ScVal }> {
    const { server, contract } = this.assertConfigured();
    if (!this.signTransactionFn) {
      throw new Error(
        "signTransaction callback is required to send transactions on Stellar."
      );
    }

    try {
      const accountData = await server.getAccount(callerPublicKey);
      const account = new Account(callerPublicKey, (accountData as any).sequence);

      const tx = new TransactionBuilder(account, {
        fee: BASE_FEE,
        networkPassphrase: this.networkPassphrase,
      })
        .addOperation(contract.call(method, ...args))
        .setTimeout(60)
        .build();

      const simResult = await server.simulateTransaction(tx);
      if (rpc.Api.isSimulationError(simResult)) {
        throw new Error(mapStellarError(simResult.error));
      }

      const simReturnValue = rpc.Api.isSimulationSuccess(simResult)
        ? (simResult as rpc.Api.SimulateTransactionSuccessResponse).result?.retval
        : undefined;

      const preparedTx = rpc.assembleTransaction(tx, simResult).build();
      const signedXdr = await this.signTransactionFn(preparedTx.toXDR());

      const submittedTx = TransactionBuilder.fromXDR(
        signedXdr,
        this.networkPassphrase
      );
      const sendResult = await server.sendTransaction(submittedTx);

      if (sendResult.status === "ERROR") {
        throw new Error(
          mapStellarError(
            sendResult.errorResult?.toXDR("base64") ?? "Transaction submission failed"
          )
        );
      }

      const hash = sendResult.hash;
      for (let i = 0; i < 20; i++) {
        await new Promise((resolve) => setTimeout(resolve, 1500));
        const statusResult = await server.getTransaction(hash);
        if (statusResult.status === rpc.Api.GetTransactionStatus.SUCCESS) {
          const finalRetVal = (statusResult as any).returnValue ?? simReturnValue;
          return { hash, returnValue: finalRetVal };
        }
        if (statusResult.status === rpc.Api.GetTransactionStatus.FAILED) {
          throw new Error(`Transaction ${hash} failed during execution.`);
        }
      }

      return { hash, returnValue: simReturnValue };
    } catch (err) {
      throw new Error(mapStellarError(err));
    }
  }

  // ── Reads ────────────────────────────────────────────────────

  async getAdmin(): Promise<string | null> {
    try {
      const admin = await this.simulateRead<string>("get_admin");
      return admin ?? null;
    } catch {
      return null;
    }
  }

  async getOwner(): Promise<string | null> {
    return this.getAdmin();
  }

  async getToken(): Promise<string | null> {
    try {
      const token = await this.simulateRead<string>("get_token");
      return token ?? null;
    } catch {
      return null;
    }
  }

  async getMinStake(): Promise<bigint | null> {
    try {
      const raw = await this.simulateRead<bigint | number>("get_min_stake");
      if (raw === null || raw === undefined) return null;
      return typeof raw === "bigint" ? raw : BigInt(raw);
    } catch {
      return null;
    }
  }

  async getGracePeriod(): Promise<number | null> {
    try {
      const raw = await this.simulateRead<bigint | number>("get_grace_period");
      if (raw === null || raw === undefined) return null;
      return Number(raw);
    } catch {
      return null;
    }
  }

  async getMarketCount(): Promise<number> {
    try {
      const raw = await this.simulateRead<bigint | number>("get_market_count");
      return raw !== null && raw !== undefined ? Number(raw) : 0;
    } catch {
      return 0;
    }
  }

  async getPools(marketId: string): Promise<bigint[] | null> {
    try {
      const marketIdNum = parseInt(marketId, 10);
      if (!Number.isInteger(marketIdNum) || marketIdNum <= 0) return null;
      const raw = await this.simulateRead<(bigint | number)[]>("get_pools", [
        nativeToScVal(marketIdNum, { type: "u32" }),
      ]);
      if (!Array.isArray(raw)) return null;
      return raw.map((v) => (typeof v === "bigint" ? v : BigInt(v)));
    } catch {
      return null;
    }
  }

  async getMarket(marketId: string): Promise<Market | null> {
    try {
      const marketIdNum = parseInt(marketId, 10);
      if (!Number.isInteger(marketIdNum) || marketIdNum <= 0) return null;

      const state = await this.simulateRead<Record<string, any>>("get_market", [
        nativeToScVal(marketIdNum, { type: "u32" }),
      ]);
      if (!state) return null;

      const rawStatus = Number(state.status ?? 0);
      let status: MarketStatus = "open";
      let resolvedOutcomeIndex: number | undefined = undefined;
      if (rawStatus === STATUS_CANCELLED) {
        status = "cancelled";
      } else if (rawStatus > 0) {
        status = "resolved";
        resolvedOutcomeIndex = rawStatus - 1;
      }

      const outcomes: string[] = Array.isArray(state.outcomes)
        ? state.outcomes.map((o: unknown) => String(o))
        : ["YES", "NO"];

      const rawPools: unknown[] = Array.isArray(state.pools) ? state.pools : [];
      const pools = rawPools.map((p) => {
        if (typeof p === "bigint") return stroopsToDisplayNumber(p);
        if (typeof p === "number" || typeof p === "string") {
          return stroopsToDisplayNumber(p);
        }
        return 0;
      });
      while (pools.length < outcomes.length) pools.push(0);

      const endTime = state.end_timestamp
        ? Number(state.end_timestamp) * 1000
        : Date.now() + 86_400_000;

      const totalPool =
        state.total_pool !== undefined
          ? stroopsToDisplayNumber(state.total_pool)
          : undefined;

      return buildMarket({
        id: marketId,
        question: String(state.question ?? `Market #${marketId}`),
        category: String(state.category ?? "General"),
        resolutionCriteria: state.resolution_criteria
          ? String(state.resolution_criteria)
          : undefined,
        endTime,
        status,
        outcomes,
        pools: pools.slice(0, outcomes.length),
        totalPool,
        resolvedOutcomeIndex,
      });
    } catch {
      return null;
    }
  }

  /**
   * Lists all markets on-chain. Uses `get_market_count` when available,
   * and falls back to probing IDs from 1 until `get_market` returns null.
   */
  async listMarkets(maxProbe = 100): Promise<Market[]> {
    const count = await this.getMarketCount();
    const markets: Market[] = [];
    if (count > 0) {
      for (let id = 1; id <= count; id++) {
        const m = await this.getMarket(String(id));
        if (m) markets.push(m);
      }
      return markets;
    }

    for (let id = 1; id <= maxProbe; id++) {
      const m = await this.getMarket(String(id));
      if (!m) break;
      markets.push(m);
    }
    return markets;
  }

  async getPosition(marketId: string, userAddress: string): Promise<Position | null> {
    try {
      const marketIdNum = parseInt(marketId, 10);
      if (!Number.isInteger(marketIdNum) || marketIdNum <= 0) return null;

      const rawBalances = await this.simulateRead<(bigint | number)[]>(
        "get_position",
        [
          nativeToScVal(marketIdNum, { type: "u32" }),
          nativeToScVal(userAddress, { type: "address" }),
        ]
      );
      if (!Array.isArray(rawBalances)) return null;

      const balances = rawBalances.map((v) => stroopsToDisplayNumber(v));

      return buildPosition({
        userId: userAddress,
        marketId,
        balances,
        avgYesPrice: null,
        avgNoPrice: null,
      });
    } catch {
      return null;
    }
  }

  // ── Writes ───────────────────────────────────────────────────

  async createMarket(params: CreateMarketParams): Promise<TransactionResult<string>> {
    const caller = params.callerAddress ?? this.defaultCallerPublicKey;
    if (!caller) {
      throw new Error("Caller address / public key is required to create a market.");
    }

    const resolutionCriteria = (params.resolutionCriteria ?? "").trim();
    if (!resolutionCriteria) {
      throw new Error("Resolution criteria is required to create a Stellar market.");
    }

    const endTimestamp =
      params.endTime > 1_000_000_000_000
        ? Math.floor(params.endTime / 1000)
        : params.endTime;

    const category = params.category ?? "General";
    const outcomes = normalizeOutcomes(params.outcomes);
    validateOutcomes(outcomes);

    const outcomesScVal = xdr.ScVal.scvVec(
      outcomes.map((label) => nativeToScVal(label, { type: "string" }))
    );

    const args: xdr.ScVal[] = [
      nativeToScVal(params.question, { type: "string" }),
      nativeToScVal(endTimestamp, { type: "u64" }),
      nativeToScVal(category, { type: "string" }),
      outcomesScVal,
      nativeToScVal(resolutionCriteria, { type: "string" }),
    ];

    const { hash, returnValue } = await this.invokeContract(
      caller,
      "create_market",
      args
    );
    let marketId: string | undefined;
    if (returnValue) {
      try {
        marketId = String(scValToNative(returnValue));
      } catch {
        /* ignore */
      }
    }
    return { txHash: hash, data: marketId };
  }

  private resolveLocalOutcomeIndex(
    params: { outcomeIndex?: number; winningOutcomeIndex?: number; outcome?: string | number }
  ): number | null {
    if (params.outcomeIndex !== undefined) return params.outcomeIndex;
    if (params.winningOutcomeIndex !== undefined) return params.winningOutcomeIndex;
    const o = params.outcome;
    if (typeof o === "number" && Number.isInteger(o) && o >= 0) return o;
    if (typeof o === "string") {
      const low = o.toLowerCase();
      if (low === "yes") return 0;
      if (low === "no") return 1;
      const asNum = Number(o);
      if (Number.isInteger(asNum) && asNum >= 0) return asNum;
    }
    return null;
  }

  private async resolveOutcomeIndex(
    params: { outcomeIndex?: number; winningOutcomeIndex?: number; outcome?: string | number },
    marketId: string
  ): Promise<number> {
    const fast = this.resolveLocalOutcomeIndex(params);
    if (fast !== null) return fast;
    const market = await this.getMarket(marketId);
    const outcomes = market?.outcomes ?? ["YES", "NO"];
    const o = params.outcome;
    if (typeof o === "string") {
      const idx = outcomes.findIndex((l) => l.toLowerCase() === o.toLowerCase());
      if (idx >= 0) return idx;
    }
    throw new Error("Outcome index is required");
  }

  async buyShares(params: BuySharesParams): Promise<TransactionResult<void>> {
    const caller = params.callerAddress ?? this.defaultCallerPublicKey;
    if (!caller) {
      throw new Error("Caller address is required to buy shares.");
    }

    const marketIdNum = parseInt(params.marketId, 10);
    const sideNum = await this.resolveOutcomeIndex(params, params.marketId);
    const amountStroops = parseStroops(params.amount);

    const args: xdr.ScVal[] = [
      nativeToScVal(marketIdNum, { type: "u32" }),
      nativeToScVal(sideNum, { type: "u32" }),
      nativeToScVal(amountStroops, { type: "i128" }),
      nativeToScVal(caller, { type: "address" }),
    ];

    const { hash } = await this.invokeContract(caller, "buy_shares", args);
    return { txHash: hash };
  }

  async resolveMarket(params: ResolveMarketParams): Promise<TransactionResult<void>> {
    const caller = params.callerAddress ?? this.defaultCallerPublicKey;
    if (!caller) {
      throw new Error("Caller address is required to resolve market.");
    }

    const marketIdNum = parseInt(params.marketId, 10);
    const outcomeNum = await this.resolveOutcomeIndex(params, params.marketId);

    const args: xdr.ScVal[] = [
      nativeToScVal(marketIdNum, { type: "u32" }),
      nativeToScVal(outcomeNum, { type: "u32" }),
    ];

    const { hash } = await this.invokeContract(caller, "resolve_market", args);
    return { txHash: hash };
  }

  async cancelMarket(
    marketId: string,
    callerAddress?: string
  ): Promise<TransactionResult<void>> {
    const caller = callerAddress ?? this.defaultCallerPublicKey;
    if (!caller) {
      throw new Error("Caller address is required to cancel market.");
    }

    const marketIdNum = parseInt(marketId, 10);
    const { hash } = await this.invokeContract(caller, "cancel_market", [
      nativeToScVal(marketIdNum, { type: "u32" }),
    ]);
    return { txHash: hash };
  }

  async cancelUnresolved(
    marketId: string,
    callerAddress?: string
  ): Promise<TransactionResult<void>> {
    const caller = callerAddress ?? this.defaultCallerPublicKey;
    if (!caller) {
      throw new Error("Caller address is required to cancel an unresolved market.");
    }

    const marketIdNum = parseInt(marketId, 10);
    const { hash } = await this.invokeContract(caller, "cancel_unresolved", [
      nativeToScVal(marketIdNum, { type: "u32" }),
    ]);
    return { txHash: hash };
  }

  async claimWinnings(params: ClaimWinningsParams): Promise<TransactionResult<number>> {
    const caller = params.callerAddress ?? this.defaultCallerPublicKey;
    if (!caller) {
      throw new Error("Caller address is required to claim winnings.");
    }

    const marketIdNum = parseInt(params.marketId, 10);
    const args: xdr.ScVal[] = [
      nativeToScVal(marketIdNum, { type: "u32" }),
      nativeToScVal(caller, { type: "address" }),
    ];

    const { hash, returnValue } = await this.invokeContract(
      caller,
      "claim_winnings",
      args
    );

    let payoutXlm: number | undefined;
    if (returnValue) {
      try {
        const raw = scValToNative(returnValue);
        if (typeof raw === "bigint" || typeof raw === "number") {
          payoutXlm = stroopsToDisplayNumber(raw);
        }
      } catch {
        /* ignore */
      }
    }
    return { txHash: hash, data: payoutXlm };
  }

  async refund(
    marketId: string,
    callerAddress?: string
  ): Promise<TransactionResult<number>> {
    const caller = callerAddress ?? this.defaultCallerPublicKey;
    if (!caller) {
      throw new Error("Caller address is required to claim a refund.");
    }

    const marketIdNum = parseInt(marketId, 10);
    const args: xdr.ScVal[] = [
      nativeToScVal(marketIdNum, { type: "u32" }),
      nativeToScVal(caller, { type: "address" }),
    ];

    const { hash, returnValue } = await this.invokeContract(caller, "refund", args);

    let refundXlm: number | undefined;
    if (returnValue) {
      try {
        const raw = scValToNative(returnValue);
        if (typeof raw === "bigint" || typeof raw === "number") {
          refundXlm = stroopsToDisplayNumber(raw);
        }
      } catch {
        /* ignore */
      }
    }
    return { txHash: hash, data: refundXlm };
  }
}
