"use client";

/**
 * ConnectModal — chain-aware wallet connection flow.
 *
 * Step 1: "Choose network" — lists enabled chains from NEXT_PUBLIC_ENABLED_CHAINS.
 * Step 2:
 *   - Stellar: connects via @creit.tech/stellar-wallets-kit (Freighter first,
 *     Lobstr & xBull options) with install links if no extension is found.
 *   - Avalanche (when enabled): Core first, MetaMask fallback, install links if neither.
 *   - Sonic (when enabled): MetaMask / EVM wallets.
 */

import { useState, useEffect } from "react";
import {
  useChain,
  CHAIN_METADATA,
  SELECTABLE_CHAINS,
  isChainEnabled,
  type SelectableChainId,
} from "@/context/ChainContext";
import { useWallet } from "@/context/WalletContext";
import { connectWallet as connectStellarWallet, WalletError } from "@/lib/wallet";
import {
  discoverProviders,
  WALLET_RDNS,
  type EIP6963AnnounceProviderEvent,
} from "@/lib/eip6963";
import { useConnect, type Connector } from "wagmi";
import { useConnectModal } from "@rainbow-me/rainbowkit";
import { avalancheFuji } from "viem/chains";
import { sonicTestnet } from "@predict-me/core";
import { X, Loader2, ExternalLink, AlertCircle, ArrowLeft, Wallet } from "lucide-react";

const CHAIN_PARAMS: Record<
  string,
  {
    chainId: string;
    chainName: string;
    rpcUrls: string[];
    nativeCurrency: { name: string; symbol: string; decimals: number };
  }
> = {
  avalanche: {
    chainId: "0xA869", // 43113 hex
    chainName: "Avalanche Fuji Testnet",
    rpcUrls: ["https://api.avax-test.network/ext/bc/C/rpc"],
    nativeCurrency: { name: "AVAX", symbol: "AVAX", decimals: 18 },
  },
  sonic: {
    chainId: "0x3919", // 14601 hex
    chainName: "Sonic Testnet",
    rpcUrls: ["https://rpc.testnet.soniclabs.com"],
    nativeCurrency: { name: "Sonic", symbol: "S", decimals: 18 },
  },
};

type Step = "choose-network" | "choose-wallet" | "connecting" | "wallet-error" | "wallet-not-found";

function findWagmiConnector(connectors: readonly Connector[], rdns: string): Connector | undefined {
  if (rdns === WALLET_RDNS.metamask) {
    return (
      connectors.find((c) => c.id === "io.metamask") ??
      connectors.find((c) => c.id.toLowerCase() === "metamask") ??
      connectors.find((c) => c.name.toLowerCase() === "metamask") ??
      connectors.find((c) => c.id === "metaMaskSDK")
    );
  }
  if (rdns === WALLET_RDNS.core) {
    return (
      connectors.find((c) => c.id === "app.core.extension") ??
      connectors.find((c) => c.id.toLowerCase().includes("core")) ??
      connectors.find((c) => c.name.toLowerCase().includes("core"))
    );
  }
  return connectors.find((c) => c.id === rdns);
}

export default function ConnectModal({ onClose }: { onClose: () => void }) {
  const { setChain } = useChain();
  const { switchNetwork } = useWallet();
  const { connectors, connectAsync } = useConnect();
  const { openConnectModal } = useConnectModal();
  const [step, setStep] = useState<Step>("choose-network");
  const [selectedChain, setSelectedChain] = useState<SelectableChainId | null>(null);
  const [error, setError] = useState<string>("");
  const [providers, setProviders] = useState<EIP6963AnnounceProviderEvent[]>([]);
  const [connectingWallet, setConnectingWallet] = useState<string>("");

  const avalancheEnabled = isChainEnabled("avalanche");

  useEffect(() => {
    if (avalancheEnabled || isChainEnabled("sonic")) {
      discoverProviders().then(setProviders);
    }
  }, [avalancheEnabled]);

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [onClose]);

  const connectStellar = async () => {
    setStep("connecting");
    setError("");
    setConnectingWallet("stellar");

    try {
      await connectStellarWallet();
      onClose();
    } catch (err) {
      if (err instanceof WalletError) {
        if (err.code === "NOT_INSTALLED") {
          setStep("wallet-not-found");
          return;
        }
        setError(err.message);
      } else {
        const msg = err instanceof Error ? err.message : String(err);
        if (msg.toLowerCase().includes("not installed") || msg.toLowerCase().includes("not found")) {
          setStep("wallet-not-found");
          return;
        }
        setError(msg);
      }
      setStep("wallet-error");
    } finally {
      setConnectingWallet("");
    }
  };

  const connectWithRdns = async (id: SelectableChainId, targetRdns: string) => {
    setStep("connecting");
    setError("");
    setConnectingWallet(targetRdns);

    try {
      const connector = findWagmiConnector(connectors, targetRdns);
      if (!connector) {
        setStep("wallet-not-found");
        return;
      }

      await connectAsync({
        connector,
        chainId:
          id === "avalanche"
            ? avalancheFuji.id
            : id === "sonic"
            ? sonicTestnet.id
            : undefined,
      });

      try {
        await switchNetwork();
      } catch {
        try {
          const announce =
            providers.find((p) => p.info.rdns === targetRdns) ??
            (await discoverProviders()).find((p) => p.info.rdns === targetRdns);
          if (announce && CHAIN_PARAMS[id]) {
            const params = CHAIN_PARAMS[id];
            await announce.provider.request({
              method: "wallet_switchEthereumChain",
              params: [{ chainId: params.chainId }],
            });
          }
        } catch (addErr) {
          console.warn("Network switch failed:", addErr);
        }
      }

      onClose();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const lower = msg.toLowerCase();
      if (lower.includes("already connected")) {
        try {
          await switchNetwork();
        } catch {
          // ignore — TopBar shows Switch button if needed
        }
        onClose();
        return;
      }
      if (
        lower.includes("rejected") ||
        lower.includes("denied") ||
        lower.includes("cancelled") ||
        lower.includes("canceled") ||
        lower.includes("closed")
      ) {
        setError("Connection request was cancelled. You can try again or browse markets in read-only mode.");
      } else if (lower.includes("failed to connect to metamask")) {
        setError("MetaMask failed to connect. Unlock your MetaMask extension, refresh the page if needed, and try again.");
      } else if (lower.includes("not installed") || lower.includes("provider not found")) {
        setStep("wallet-not-found");
        return;
      } else {
        setError(msg);
      }
      setStep("wallet-error");
    } finally {
      setConnectingWallet("");
    }
  };

  const handleChooseNetwork = async (id: SelectableChainId) => {
    setChain(id);
    setSelectedChain(id);
    setError("");

    if (id === "stellar") {
      await connectStellar();
      return;
    }

    const installed = await discoverProviders();
    setProviders(installed);

    const hasMetaMask =
      installed.some((p) => p.info.rdns === WALLET_RDNS.metamask) ||
      Boolean(
        typeof window !== "undefined" &&
          (window as { ethereum?: { isMetaMask?: boolean } }).ethereum?.isMetaMask
      );

    // Avalanche (Core and MetaMask) routing is only active when Avalanche is enabled.
    if (avalancheEnabled && id === "avalanche") {
      const hasCore = installed.some((p) => p.info.rdns === WALLET_RDNS.core);
      if (hasCore && hasMetaMask) {
        setStep("choose-wallet");
        return;
      }
      if (hasMetaMask) {
        await connectWithRdns(id, WALLET_RDNS.metamask);
        return;
      }
      if (hasCore) {
        await connectWithRdns(id, WALLET_RDNS.core);
        return;
      }
      if (openConnectModal) {
        setStep("choose-wallet");
        return;
      }
      setStep("wallet-not-found");
      return;
    }

    if (hasMetaMask) {
      await connectWithRdns(id, WALLET_RDNS.metamask);
      return;
    }
    if (openConnectModal) {
      setStep("choose-wallet");
      return;
    }
    setStep("wallet-not-found");
  };

  const meta = selectedChain ? CHAIN_METADATA[selectedChain] : null;

  return (
    <div
      className="fixed inset-0 z-[100] flex items-center justify-center p-4 overflow-y-auto"
      style={{ backgroundColor: "rgba(0,0,0,0.7)", overflowX: "hidden" }}
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="relative w-full max-w-md rounded-2xl overflow-hidden my-auto"
        style={{
          backgroundColor: "#0D111A",
          border: "1px solid #1E2435",
          boxShadow: "0 20px 60px rgba(0,0,0,0.6)",
        }}
      >
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-4" style={{ borderBottom: "1px solid #1E2435" }}>
          <div className="flex items-center gap-2">
            {step !== "choose-network" && (
              <button
                onClick={() => setStep("choose-network")}
                className="p-1 rounded-lg transition-colors hover:bg-[#1E2435]"
                style={{ color: "#8B93A7" }}
              >
                <ArrowLeft size={16} />
              </button>
            )}
            <h2 className="text-base font-bold" style={{ color: "#F2F4F7" }}>
              {step === "choose-network" && "Choose network"}
              {step === "choose-wallet" && "Choose wallet"}
              {step === "connecting" && `Connecting to ${meta?.shortName ?? ""}`}
              {step === "wallet-error" && "Connection failed"}
              {step === "wallet-not-found" && "Wallet not found"}
            </h2>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 rounded-lg transition-colors hover:bg-[#1E2435]"
            style={{ color: "#8B93A7" }}
          >
            <X size={18} />
          </button>
        </div>

        {/* Body */}
        <div className="p-5">
          {/* ── Step 1: Choose network ── */}
          {step === "choose-network" && (
            <div className="flex flex-col gap-3">
              <p className="text-xs mb-1" style={{ color: "#8B93A7" }}>
                Select a network to connect your wallet.
              </p>
              {SELECTABLE_CHAINS.map((id) => {
                const m = CHAIN_METADATA[id];
                return (
                  <button
                    key={id}
                    onClick={() => handleChooseNetwork(id)}
                    className="w-full flex items-center gap-3 p-4 rounded-xl transition-all text-left group"
                    style={{
                      backgroundColor: "#161B26",
                      border: `1px solid #1E2435`,
                    }}
                    onMouseEnter={(e) => {
                      e.currentTarget.style.borderColor = m.borderColor;
                      e.currentTarget.style.backgroundColor = m.badgeBg;
                    }}
                    onMouseLeave={(e) => {
                      e.currentTarget.style.borderColor = "#1E2435";
                      e.currentTarget.style.backgroundColor = "#161B26";
                    }}
                  >
                    <div
                      className="w-10 h-10 rounded-xl flex items-center justify-center shrink-0"
                      style={{ backgroundColor: m.badgeBg, border: `1px solid ${m.borderColor}` }}
                    >
                      <span
                        className="w-3 h-3 rounded-full"
                        style={{ backgroundColor: m.color, boxShadow: `0 0 10px ${m.color}` }}
                      />
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="text-sm font-bold" style={{ color: "#F2F4F7" }}>
                          {m.name}
                        </span>
                        <span
                          className="text-[9px] font-semibold px-1.5 py-0.5 rounded"
                          style={{ backgroundColor: "rgba(255,255,255,0.08)", color: "#8B93A7" }}
                        >
                          {m.networkTag}
                        </span>
                      </div>
                      <span className="text-xs" style={{ color: "#8B93A7" }}>
                        {m.capabilities?.currencySymbol ?? m.currency}
                        {m.evmChainId !== undefined ? ` · Chain ${m.evmChainId}` : " · Soroban Testnet"}
                      </span>
                    </div>
                    <ArrowLeft size={16} className="rotate-180 opacity-30 group-hover:opacity-60" style={{ color: m.color }} />
                  </button>
                );
              })}
            </div>
          )}

          {/* ── Step 1.5: Choose wallet (EVM) ── */}
          {step === "choose-wallet" && selectedChain && (
            <div className="flex flex-col gap-3">
              <p className="text-xs mb-1" style={{ color: "#8B93A7" }}>
                Select a wallet to connect on {meta?.name ?? "this network"}.
              </p>
              <button
                onClick={() => connectWithRdns(selectedChain, WALLET_RDNS.metamask)}
                className="w-full flex items-center gap-3 p-3.5 rounded-xl transition-all text-left"
                style={{ backgroundColor: "#161B26", border: "1px solid #1E2435" }}
              >
                <div
                  className="w-9 h-9 rounded-lg flex items-center justify-center shrink-0"
                  style={{ backgroundColor: "rgba(255, 165, 0, 0.15)" }}
                >
                  <Wallet size={16} color="#FFA500" />
                </div>
                <div className="flex-1">
                  <p className="text-sm font-bold" style={{ color: "#F2F4F7" }}>MetaMask</p>
                  <p className="text-xs" style={{ color: "#8B93A7" }}>Browser extension</p>
                </div>
              </button>

              {avalancheEnabled && selectedChain === "avalanche" && providers.some((p) => p.info.rdns === WALLET_RDNS.core) && (
                <button
                  onClick={() => connectWithRdns(selectedChain, WALLET_RDNS.core)}
                  className="w-full flex items-center gap-3 p-3.5 rounded-xl transition-all text-left"
                  style={{ backgroundColor: "#161B26", border: "1px solid #1E2435" }}
                >
                  <div
                    className="w-9 h-9 rounded-lg flex items-center justify-center shrink-0"
                    style={{ backgroundColor: "rgba(232, 65, 66, 0.15)" }}
                  >
                    <Wallet size={16} color="#E84142" />
                  </div>
                  <div className="flex-1">
                    <p className="text-sm font-bold" style={{ color: "#F2F4F7" }}>Core Wallet</p>
                    <p className="text-xs" style={{ color: "#8B93A7" }}>Avalanche browser wallet</p>
                  </div>
                </button>
              )}

              {openConnectModal && (
                <button
                  onClick={() => {
                    onClose();
                    openConnectModal();
                  }}
                  className="w-full py-2.5 rounded-xl text-xs font-semibold transition-all"
                  style={{ backgroundColor: "transparent", border: "1px solid #1E2435", color: "#8B93A7" }}
                >
                  Other wallets (RainbowKit)
                </button>
              )}
            </div>
          )}

          {/* ── Step 2a: Connecting ── */}
          {step === "connecting" && (
            <div className="flex flex-col items-center text-center gap-4 py-6">
              <Loader2 size={32} className="animate-spin" style={{ color: meta?.color ?? "#00D084" }} />
              <div>
                <p className="text-sm font-semibold mb-1" style={{ color: "#F2F4F7" }}>
                  {connectingWallet === "stellar"
                    ? "Opening Stellar wallet selector…"
                    : connectingWallet === WALLET_RDNS.core
                    ? "Opening Core wallet…"
                    : "Opening MetaMask…"}
                </p>
                <p className="text-xs" style={{ color: "#8B93A7" }}>
                  {connectingWallet === "stellar"
                    ? "Choose Freighter, Lobstr, or xBull and approve the connection request."
                    : `Approve the connection request in your wallet extension. You'll be asked to switch to ${meta?.name ?? "the selected network"} next.`}
                </p>
              </div>
            </div>
          )}

          {/* ── Step 2b: Error ── */}
          {step === "wallet-error" && (
            <div className="flex flex-col gap-4">
              <div
                className="rounded-xl px-4 py-3 flex items-start gap-3"
                style={{ backgroundColor: "#1A0F14", border: "1px solid #FF4D5E44" }}
              >
                <AlertCircle size={18} className="shrink-0 mt-0.5 text-[#FF4D5E]" />
                <p className="text-xs leading-relaxed" style={{ color: "#8B93A7" }}>
                  {error}
                </p>
              </div>
              <div className="flex gap-2">
                <button
                  onClick={() =>
                    selectedChain === "stellar" ? connectStellar() : setStep("choose-network")
                  }
                  className="flex-1 py-2.5 rounded-xl text-sm font-bold transition-all"
                  style={{ backgroundColor: "#1E2435", color: "#F2F4F7" }}
                >
                  Try again
                </button>
                <button
                  onClick={onClose}
                  className="flex-1 py-2.5 rounded-xl text-sm font-bold transition-all"
                  style={{ backgroundColor: "transparent", border: "1px solid #1E2435", color: "#8B93A7" }}
                >
                  Browse without wallet
                </button>
              </div>
            </div>
          )}

          {/* ── Step 2c: Wallet not found ── */}
          {step === "wallet-not-found" && (
            <div className="flex flex-col gap-4">
              <div className="flex flex-col gap-3">
                <p className="text-sm" style={{ color: "#F2F4F7" }}>
                  {selectedChain === "stellar"
                    ? "No Stellar wallet extension was detected."
                    : avalancheEnabled && selectedChain === "avalanche"
                    ? "Neither Core nor MetaMask was detected."
                    : "MetaMask was not detected."}
                </p>
                <p className="text-xs" style={{ color: "#8B93A7" }}>
                  Install a supported wallet extension to connect and start trading.
                </p>
              </div>

              <div className="flex flex-col gap-2.5">
                {selectedChain === "stellar" ? (
                  <>
                    <a
                      href="https://www.freighter.app/"
                      target="_blank"
                      rel="noopener noreferrer"
                      className="flex items-center gap-3 p-3.5 rounded-xl transition-all"
                      style={{ backgroundColor: "#161B26", border: "1px solid #1E2435" }}
                    >
                      <div
                        className="w-8 h-8 rounded-lg flex items-center justify-center shrink-0"
                        style={{ backgroundColor: "rgba(0, 208, 132, 0.15)" }}
                      >
                        <span className="w-2 h-2 rounded-full" style={{ backgroundColor: "#00D084" }} />
                      </div>
                      <div className="flex-1">
                        <p className="text-sm font-bold" style={{ color: "#F2F4F7" }}>Freighter</p>
                        <p className="text-xs" style={{ color: "#8B93A7" }}>Recommended for Stellar Testnet</p>
                      </div>
                      <ExternalLink size={14} style={{ color: "#8B93A7" }} />
                    </a>
                    <a
                      href="https://lobstr.co/"
                      target="_blank"
                      rel="noopener noreferrer"
                      className="flex items-center gap-3 p-3.5 rounded-xl transition-all"
                      style={{ backgroundColor: "#161B26", border: "1px solid #1E2435" }}
                    >
                      <div
                        className="w-8 h-8 rounded-lg flex items-center justify-center shrink-0"
                        style={{ backgroundColor: "rgba(59, 130, 246, 0.15)" }}
                      >
                        <span className="w-2 h-2 rounded-full" style={{ backgroundColor: "#3B82F6" }} />
                      </div>
                      <div className="flex-1">
                        <p className="text-sm font-bold" style={{ color: "#F2F4F7" }}>LOBSTR</p>
                        <p className="text-xs" style={{ color: "#8B93A7" }}>Stellar wallet extension &amp; signer</p>
                      </div>
                      <ExternalLink size={14} style={{ color: "#8B93A7" }} />
                    </a>
                    <a
                      href="https://xbull.app/"
                      target="_blank"
                      rel="noopener noreferrer"
                      className="flex items-center gap-3 p-3.5 rounded-xl transition-all"
                      style={{ backgroundColor: "#161B26", border: "1px solid #1E2435" }}
                    >
                      <div
                        className="w-8 h-8 rounded-lg flex items-center justify-center shrink-0"
                        style={{ backgroundColor: "rgba(139, 92, 246, 0.15)" }}
                      >
                        <span className="w-2 h-2 rounded-full" style={{ backgroundColor: "#8B5CF6" }} />
                      </div>
                      <div className="flex-1">
                        <p className="text-sm font-bold" style={{ color: "#F2F4F7" }}>xBull</p>
                        <p className="text-xs" style={{ color: "#8B93A7" }}>Multi-platform Stellar wallet</p>
                      </div>
                      <ExternalLink size={14} style={{ color: "#8B93A7" }} />
                    </a>
                  </>
                ) : (
                  <>
                    {avalancheEnabled && selectedChain === "avalanche" && (
                      <a
                        href="https://core.app"
                        target="_blank"
                        rel="noopener noreferrer"
                        className="flex items-center gap-3 p-3.5 rounded-xl transition-all"
                        style={{ backgroundColor: "#161B26", border: "1px solid #1E2435" }}
                      >
                        <div
                          className="w-8 h-8 rounded-lg flex items-center justify-center shrink-0"
                          style={{ backgroundColor: "rgba(232, 65, 66, 0.15)" }}
                        >
                          <span className="w-2 h-2 rounded-full" style={{ backgroundColor: "#E84142" }} />
                        </div>
                        <div className="flex-1">
                          <p className="text-sm font-bold" style={{ color: "#F2F4F7" }}>Core Wallet</p>
                          <p className="text-xs" style={{ color: "#8B93A7" }}>Recommended for Avalanche</p>
                        </div>
                        <ExternalLink size={14} style={{ color: "#8B93A7" }} />
                      </a>
                    )}
                    <a
                      href="https://metamask.io/download/"
                      target="_blank"
                      rel="noopener noreferrer"
                      className="flex items-center gap-3 p-3.5 rounded-xl transition-all"
                      style={{ backgroundColor: "#161B26", border: "1px solid #1E2435" }}
                    >
                      <div
                        className="w-8 h-8 rounded-lg flex items-center justify-center shrink-0"
                        style={{ backgroundColor: "rgba(255, 165, 0, 0.15)" }}
                      >
                        <span className="w-2 h-2 rounded-full" style={{ backgroundColor: "#FFA500" }} />
                      </div>
                      <div className="flex-1">
                        <p className="text-sm font-bold" style={{ color: "#F2F4F7" }}>MetaMask</p>
                        <p className="text-xs" style={{ color: "#8B93A7" }}>Works on all EVM chains</p>
                      </div>
                      <ExternalLink size={14} style={{ color: "#8B93A7" }} />
                    </a>
                  </>
                )}
              </div>

              <button
                onClick={onClose}
                className="w-full py-2.5 rounded-xl text-sm font-bold transition-all"
                style={{ backgroundColor: "transparent", border: "1px solid #1E2435", color: "#8B93A7" }}
              >
                Browse without wallet
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
