"use client";

import {
  createContext,
  useContext,
  useState,
  useEffect,
  useCallback,
  useMemo,
  type ReactNode,
} from "react";
import {
  type PredictionMarketClient,
  StellarMarketClient,
  AvalancheMarketClient,
  SonicMarketClient,
  sonicTestnet,
} from "@predict-me/core";
import { createPublicClient, createWalletClient, custom, http, type Address } from "viem";
import { avalancheFuji } from "viem/chains";
import { useWalletClient } from "wagmi";
import { signTransaction, STELLAR_NETWORK_PASSPHRASE } from "@/lib/wallet";

export type ChainId = "stellar" | "sonic" | "avalanche";
export type SelectableChainId = ChainId;

const ALL_VALID_CHAINS: readonly ChainId[] = ["stellar", "sonic", "avalanche"];
const DEFAULT_ENABLED_CHAINS: ChainId[] = ["stellar", "sonic", "avalanche"];

export function parseEnabledChains(raw: string | undefined): ChainId[] {
  if (!raw || !raw.trim()) return [...DEFAULT_ENABLED_CHAINS];
  const seen = new Set<ChainId>();
  const result: ChainId[] = [];
  for (const part of raw.split(",")) {
    const normalized = part.trim().toLowerCase() as ChainId;
    if ((ALL_VALID_CHAINS as readonly string[]).includes(normalized) && !seen.has(normalized)) {
      seen.add(normalized);
      result.push(normalized);
    }
  }
  return result.length > 0 ? result : [...DEFAULT_ENABLED_CHAINS];
}

export const SELECTABLE_CHAINS: SelectableChainId[] = parseEnabledChains(
  process.env.NEXT_PUBLIC_ENABLED_CHAINS
);

const STORAGE_KEY = "predict_me_active_chain";
export const DEFAULT_CHAIN: SelectableChainId = SELECTABLE_CHAINS[0];

export function isChainEnabled(id: ChainId): boolean {
  return SELECTABLE_CHAINS.includes(id);
}

export function getFriendbotUrl(address?: string | null): string {
  if (address) {
    return `https://friendbot.stellar.org?addr=${encodeURIComponent(address)}`;
  }
  return "https://friendbot.stellar.org";
}

export function getAccountExplorerUrl(chain: ChainId, address: string): string {
  const base = CHAIN_METADATA[chain].explorerBaseUrl;
  if (chain === "stellar") {
    return `${base}/account/${address}`;
  }
  return `${base}/address/${address}`;
}

export interface ChainCapabilities {
  requiresApprove: boolean;
  showMintButton: boolean;
  gasFaucetUrl: string;
  tokenFaucetUrl: string;
  explorerBaseUrl: string;
  currencySymbol: string;
  currencyDecimals: number;
  evmChainId?: number;
}

export interface ChainMetadata {
  id: ChainId;
  name: string;
  shortName: string;
  networkTag: string;
  currency: string;
  color: string;
  badgeBg: string;
  borderColor: string;
  explorerBaseUrl: string;
  explorerLabel: string;
  faucetUrl?: string;
  evmChainId?: number;
  capabilities?: ChainCapabilities;
}

const STELLAR_CAPABILITIES: ChainCapabilities = {
  requiresApprove: false,
  showMintButton: false,
  gasFaucetUrl: "https://friendbot.stellar.org",
  tokenFaucetUrl: "https://friendbot.stellar.org",
  explorerBaseUrl: "https://stellar.expert/explorer/testnet",
  currencySymbol: "XLM",
  currencyDecimals: 7,
};

const SONIC_CAPABILITIES: ChainCapabilities = {
  requiresApprove: true,
  showMintButton: true,
  gasFaucetUrl: "https://testnet.soniclabs.com/account",
  tokenFaucetUrl: "https://testnet.soniclabs.com/account",
  explorerBaseUrl: "https://testnet.sonicscan.org",
  currencySymbol: "USDC",
  currencyDecimals: 6,
  evmChainId: 14601,
};

const AVALANCHE_CAPABILITIES: ChainCapabilities = {
  requiresApprove: false,
  showMintButton: false,
  gasFaucetUrl: "https://core.app/tools/testnet-faucet/",
  tokenFaucetUrl: "https://core.app/tools/testnet-faucet/",
  explorerBaseUrl: "https://testnet.snowtrace.io",
  currencySymbol: "AVAX",
  currencyDecimals: 18,
  evmChainId: 43113,
};

export const CHAIN_METADATA: Record<ChainId, ChainMetadata> = {
  stellar: {
    id: "stellar",
    name: "Stellar",
    shortName: "Stellar",
    networkTag: "Testnet",
    currency: "XLM",
    color: "#00D084",
    badgeBg: "rgba(0, 208, 132, 0.15)",
    borderColor: "rgba(0, 208, 132, 0.35)",
    explorerBaseUrl: "https://stellar.expert/explorer/testnet",
    explorerLabel: "stellar.expert",
    faucetUrl: "https://friendbot.stellar.org",
    capabilities: STELLAR_CAPABILITIES,
  },
  sonic: {
    id: "sonic",
    name: "Sonic",
    shortName: "Sonic",
    networkTag: "Testnet",
    currency: "USDC",
    color: "#3B82F6",
    badgeBg: "rgba(59, 130, 246, 0.15)",
    borderColor: "rgba(59, 130, 246, 0.35)",
    explorerBaseUrl: "https://testnet.sonicscan.org",
    explorerLabel: "SonicScan",
    faucetUrl: "https://testnet.soniclabs.com/account",
    evmChainId: 14601,
    capabilities: SONIC_CAPABILITIES,
  },
  avalanche: {
    id: "avalanche",
    name: "Avalanche Fuji",
    shortName: "Avalanche",
    networkTag: "Testnet",
    currency: "AVAX",
    color: "#E84142",
    badgeBg: "rgba(232, 65, 66, 0.15)",
    borderColor: "rgba(232, 65, 66, 0.35)",
    explorerBaseUrl: "https://testnet.snowtrace.io",
    explorerLabel: "Snowtrace",
    faucetUrl: "https://core.app/tools/testnet-faucet/",
    evmChainId: 43113,
    capabilities: AVALANCHE_CAPABILITIES,
  },
};

interface ChainContextValue {
  chain: ChainId;
  enabledChains: SelectableChainId[];
  chainMetadata: ChainMetadata;
  chainCapabilities: ChainCapabilities | undefined;
  client: PredictionMarketClient;
  setChain: (chain: ChainId) => void;
  toggleChain: () => void;
}

const ChainContext = createContext<ChainContextValue | null>(null);

export function ChainProvider({ children }: { children: ReactNode }) {
  const [chain, setChainState] = useState<ChainId>(DEFAULT_CHAIN);
  const { data: wagmiWalletClient } = useWalletClient();

  useEffect(() => {
    try {
      const saved = localStorage.getItem(STORAGE_KEY) as ChainId | null;
      if (saved && SELECTABLE_CHAINS.includes(saved)) {
        setChainState(saved);
      } else {
        setChainState(DEFAULT_CHAIN);
        localStorage.setItem(STORAGE_KEY, DEFAULT_CHAIN);
      }
    } catch { /* ignore */ }
  }, []);

  const setChain = useCallback((newChain: ChainId) => {
    const target = SELECTABLE_CHAINS.includes(newChain) ? newChain : DEFAULT_CHAIN;
    setChainState(target);
    try { localStorage.setItem(STORAGE_KEY, target); } catch { /* ignore */ }
  }, []);

  const toggleChain = useCallback(() => {
    const idx = SELECTABLE_CHAINS.indexOf(chain as SelectableChainId);
    const nextIdx = idx >= 0 ? (idx + 1) % SELECTABLE_CHAINS.length : 0;
    setChain(SELECTABLE_CHAINS[nextIdx]);
  }, [chain, setChain]);

  const STELLAR_PK_KEY = "predict-me:wallet";
  const [stellarPublicKey, setStellarPublicKey] = useState<string | null>(() =>
    typeof window === "undefined" ? null : localStorage.getItem(STELLAR_PK_KEY)
  );
  useEffect(() => {
    const syncKey = () => setStellarPublicKey(localStorage.getItem(STELLAR_PK_KEY));
    const onStorage = (e: StorageEvent) => {
      if (e.key === STELLAR_PK_KEY || e.key === null) syncKey();
    };
    window.addEventListener("storage", onStorage);
    window.addEventListener("predict-me:stellar-wallet", syncKey);
    syncKey();
    return () => {
      window.removeEventListener("storage", onStorage);
      window.removeEventListener("predict-me:stellar-wallet", syncKey);
    };
  }, []);

  const client = useMemo<PredictionMarketClient>(() => {
    if (chain === "avalanche") {
      const rpcUrl = process.env.NEXT_PUBLIC_AVALANCHE_RPC_URL ?? "https://api.avax-test.network/ext/bc/C/rpc";
      const contractAddress = (process.env.NEXT_PUBLIC_AVALANCHE_CONTRACT_ADDRESS ?? "0xb3827768d1db46eA92303f29fe1DF2eB497Eb4fa") as Address;
      const publicClient = createPublicClient({ chain: avalancheFuji, transport: http(rpcUrl) });
      let walletClient: any = wagmiWalletClient;
      if (!walletClient && typeof window !== "undefined" && (window as any).ethereum) {
        walletClient = createWalletClient({ chain: avalancheFuji, transport: custom((window as any).ethereum) });
      }
      return new AvalancheMarketClient({ contractAddress, publicClient: publicClient as any, walletClient });
    }

    if (chain === "sonic") {
      const rpcUrl = process.env.NEXT_PUBLIC_SONIC_RPC_URL ?? "https://rpc.testnet.soniclabs.com";
      const contractAddress = (process.env.NEXT_PUBLIC_SONIC_CONTRACT_ADDRESS ?? "0x25D035CB295d94A073107aAB9Ac86a3655a5614E") as Address;
      const publicClient = createPublicClient({ chain: sonicTestnet, transport: http(rpcUrl) });
      let walletClient: any = wagmiWalletClient;
      if (!walletClient && typeof window !== "undefined" && (window as any).ethereum) {
        walletClient = createWalletClient({ chain: sonicTestnet, transport: custom((window as any).ethereum) });
      }
      return new SonicMarketClient({ contractAddress, publicClient: publicClient as any, walletClient });
    }

    return new StellarMarketClient({
      contractId:
        process.env.NEXT_PUBLIC_STELLAR_CONTRACT_ID ??
        process.env.NEXT_PUBLIC_MARKET_CONTRACT_ID ??
        "",
      rpcUrl:
        process.env.NEXT_PUBLIC_STELLAR_RPC_URL ??
        process.env.NEXT_PUBLIC_SOROBAN_RPC_URL ??
        "https://soroban-testnet.stellar.org",
      networkPassphrase:
        process.env.NEXT_PUBLIC_STELLAR_NETWORK_PASSPHRASE ??
        STELLAR_NETWORK_PASSPHRASE,
      tokenId: process.env.NEXT_PUBLIC_STELLAR_TOKEN_ID ?? "",
      defaultCallerPublicKey: stellarPublicKey ?? undefined,
      signTransaction: async (xdrString: string) => signTransaction(xdrString),
    });
  }, [chain, wagmiWalletClient, stellarPublicKey]);

  const chainMetadata = CHAIN_METADATA[chain];
  const chainCapabilities = chainMetadata.capabilities;

  return (
    <ChainContext.Provider
      value={{
        chain,
        enabledChains: SELECTABLE_CHAINS,
        chainMetadata,
        chainCapabilities,
        client,
        setChain,
        toggleChain,
      }}
    >
      {children}
    </ChainContext.Provider>
  );
}

export function useChain(): ChainContextValue {
  const ctx = useContext(ChainContext);
  if (!ctx) throw new Error("useChain must be used inside <ChainProvider>");
  return ctx;
}

export function useMarketClient(): PredictionMarketClient {
  return useChain().client;
}
