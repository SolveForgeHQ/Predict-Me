import { describe, it, expect, afterEach } from "vitest";
import {
  parseStroops,
  formatStroops,
  mapStellarError,
  StellarMarketClient,
  STROOPS_PER_XLM,
} from "./stellar";

describe("parseStroops", () => {
  it("converts whole XLM amounts to stroops without floating point", () => {
    expect(parseStroops("1")).toBe(10_000_000n);
    expect(parseStroops(1)).toBe(10_000_000n);
    expect(parseStroops("25")).toBe(25n * STROOPS_PER_XLM);
  });

  it("converts fractional amounts up to 7 decimals accurately", () => {
    expect(parseStroops("0.0000001")).toBe(1n);
    expect(parseStroops("1.5")).toBe(15_000_000n);
    expect(parseStroops("0.3")).toBe(3_000_000n);
    expect(parseStroops("12.3456789")).toBe(123_456_789n);
    expect(parseStroops(1e-7)).toBe(1n);
  });

  it("rejects more than 7 decimal places", () => {
    expect(() => parseStroops("0.00000001")).toThrow(/exceeds 7 decimal places/);
  });

  it("rejects zero, negative, empty, or non-numeric amounts", () => {
    expect(() => parseStroops("0")).toThrow(/greater than 0/);
    expect(() => parseStroops(0)).toThrow(/greater than 0/);
    expect(() => parseStroops("-5")).toThrow(/greater than 0/);
    expect(() => parseStroops("")).toThrow(/required/);
    expect(() => parseStroops("abc")).toThrow(/Invalid amount/);
  });
});

describe("formatStroops", () => {
  it("formats stroops bigint and string cleanly", () => {
    expect(formatStroops(10_000_000n)).toBe("1");
    expect(formatStroops(15_000_000n)).toBe("1.5");
    expect(formatStroops(1n)).toBe("0.0000001");
    expect(formatStroops("20000000")).toBe("2");
    expect(formatStroops(-5_000_000n)).toBe("-0.5");
    expect(formatStroops(0n)).toBe("0");
  });
});

describe("mapStellarError", () => {
  it("maps wallet rejection errors", () => {
    expect(mapStellarError(new Error("User rejected the request"))).toBe(
      "Transaction was rejected in your wallet."
    );
    expect(mapStellarError("Connection request was cancelled")).toBe(
      "Transaction was rejected in your wallet."
    );
  });

  it("maps minimum stake errors", () => {
    expect(mapStellarError(new Error("HostError: Error(WasmVm, InvalidAction) Stake below minimum"))).toBe(
      "Stake is below the minimum required amount."
    );
  });

  it("maps closed market errors", () => {
    expect(mapStellarError(new Error("Market has closed"))).toBe(
      "This market is closed and no longer accepting trades."
    );
    expect(mapStellarError(new Error("Market is not open for trading"))).toBe(
      "This market is closed and no longer accepting trades."
    );
  });

  it("maps non-admin authorization errors", () => {
    expect(mapStellarError(new Error("Error(Auth, InvalidAction)"))).toBe(
      "Only the contract admin can perform this action."
    );
    expect(mapStellarError(new Error("Unauthorized"))).toBe(
      "Only the contract admin can perform this action."
    );
  });

  it("maps already-claimed and empty-refund errors", () => {
    expect(mapStellarError(new Error("No winning shares to claim"))).toBe(
      "Nothing to claim: winnings or refund have already been claimed, or you hold no eligible shares."
    );
    expect(mapStellarError(new Error("Nothing to refund"))).toBe(
      "Nothing to claim: winnings or refund have already been claimed, or you hold no eligible shares."
    );
  });

  it("maps lifecycle validation errors", () => {
    expect(mapStellarError("Resolution too early")).toBe(
      "Market cannot be resolved before its close time."
    );
    expect(mapStellarError("Grace period not expired")).toBe(
      "Resolution grace period has not expired yet."
    );
  });
});

describe("StellarMarketClient env configuration", () => {
  const prevEnv = { ...process.env };

  afterEach(() => {
    process.env = { ...prevEnv };
  });

  it("reads contract, RPC, passphrase, and token ID from NEXT_PUBLIC_STELLAR_* env vars", () => {
    process.env.NEXT_PUBLIC_STELLAR_CONTRACT_ID =
      "CBLIN7OJYTGH2POFSUTIIQDZHCVH4NVYH4Q73KN4FXABWOR5FKYLOMNZ";
    process.env.NEXT_PUBLIC_STELLAR_RPC_URL = "https://soroban-testnet.stellar.org";
    process.env.NEXT_PUBLIC_STELLAR_NETWORK_PASSPHRASE =
      "Test SDF Network ; September 2015";
    process.env.NEXT_PUBLIC_STELLAR_TOKEN_ID =
      "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";

    const client = new StellarMarketClient();
    expect(client.getConfiguredTokenId()).toBe(
      "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC"
    );
  });
});
