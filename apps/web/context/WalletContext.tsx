"use client";

// WalletContext.tsx
// Unified wallet state for predict-me.
// EVM chains (Avalanche, Sonic) use wagmi for account tracking.
// Stellar uses @creit.tech/stellar-wallets-kit via lib/wallet.ts.

import {
  createContext,
  useContext,
  useState,
  useEffect,
  useCallback,
  type ReactNode,
} from "react";
import { logoutFromBackend } from "@/lib/auth";
import { useChain, CHAIN_METADATA } from "@/context/ChainContext";
import {
  disconnectWallet,
  getStoredAddress,
  restoreSession,
} from "@/lib/wallet";
import { useAccount, useDisconnect, useSwitchChain } from "wagmi";

type WalletErrorCode =
  | "NOT_INSTALLED"
  | "REJECTED"
  | "WRONG_NETWORK"
  | "AUTH_FAILED"
  | "CIRCUIT_OPEN"
  | "UNKNOWN";

interface WalletContextValue {
  publicKey: string | null;
  connected: boolean;
  connecting: boolean;
  isWrongNetwork: boolean;
  targetChainName: string;
  switchNetwork: () => Promise<void>;
  error: { code: WalletErrorCode; message: string } | null;
  connect: () => void;
  disconnect: () => Promise<void>;
  clearError: () => void;
  evmAddress: string | null;
}

const WalletContext = createContext<WalletContextValue | null>(null);

export function WalletProvider({ children }: { children: ReactNode }) {
  const { chain } = useChain();
  const { address: evmAddress, isConnected: isEvmConnected, chainId } = useAccount();
  const { switchChainAsync } = useSwitchChain();
  const { disconnectAsync: disconnectEvm } = useDisconnect();

  const [stellarPublicKey, setStellarPublicKey] = useState<string | null>(() =>
    getStoredAddress()
  );
  const [error, setError] = useState<WalletContextValue["error"]>(null);
  const [showModal, setShowModal] = useState(false);

  // Hydrate and subscribe to Stellar wallet changes
  useEffect(() => {
    const syncStellar = () => setStellarPublicKey(getStoredAddress());
    window.addEventListener("predict-me:stellar-wallet", syncStellar);
    window.addEventListener("storage", syncStellar);

    restoreSession()
      .then((addr) => {
        if (addr) setStellarPublicKey(addr);
      })
      .catch(() => {});

    return () => {
      window.removeEventListener("predict-me:stellar-wallet", syncStellar);
      window.removeEventListener("storage", syncStellar);
    };
  }, []);

  // ── Chain-aware values ──
  const isEvm = chain === "avalanche" || chain === "sonic";
  const meta = CHAIN_METADATA[chain];
  const targetChainName =
    chain === "avalanche" ? meta.name : `${meta.name} ${meta.networkTag}`;
  const expectedEvmChainId = meta.evmChainId;

  const isWrongNetwork = Boolean(
    isEvm &&
      isEvmConnected &&
      chainId !== undefined &&
      expectedEvmChainId !== undefined &&
      chainId !== expectedEvmChainId
  );

  const switchNetwork = useCallback(async () => {
    if (isEvm && switchChainAsync && expectedEvmChainId !== undefined) {
      try {
        await switchChainAsync({ chainId: expectedEvmChainId });
      } catch (err) {
        console.warn("Failed to switch network:", err);
      }
    }
  }, [isEvm, switchChainAsync, expectedEvmChainId]);

  const publicKey = isEvm ? (evmAddress ?? null) : stellarPublicKey;
  const connected = isEvm
    ? Boolean(isEvmConnected && evmAddress)
    : Boolean(stellarPublicKey);

  const connecting = false; // managed by the modal component itself

  const connect = useCallback(() => {
    setShowModal(true);
  }, []);

  const disconnect = useCallback(async () => {
    if (isEvm) {
      try {
        await disconnectEvm();
      } catch (err) {
        console.warn("EVM disconnect error:", err);
      }
      await logoutFromBackend().catch(() => {});
    } else {
      await disconnectWallet().catch((err) => {
        console.warn("Stellar disconnect error:", err);
      });
      setStellarPublicKey(null);
      await logoutFromBackend().catch(() => {});
    }
  }, [isEvm, disconnectEvm]);

  const clearError = useCallback(() => setError(null), []);

  return (
    <WalletContext.Provider
      value={{
        publicKey,
        connected,
        connecting,
        isWrongNetwork,
        targetChainName,
        switchNetwork,
        error,
        connect,
        disconnect,
        clearError,
        evmAddress: evmAddress ?? null,
      }}
    >
      {children}
      {showModal &&
        (() => {
          // eslint-disable-next-line @typescript-eslint/no-require-imports
          const ConnectModal = require("@/components/ConnectModal").default as typeof import("@/components/ConnectModal").default;
          return <ConnectModal onClose={() => setShowModal(false)} />;
        })()}
    </WalletContext.Provider>
  );
}

export function useWallet(): WalletContextValue {
  const ctx = useContext(WalletContext);
  if (!ctx) throw new Error("useWallet must be used inside <WalletProvider>");
  return ctx;
}
