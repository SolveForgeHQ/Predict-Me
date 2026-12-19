"use client";

import Link from "next/link";
import { useRef, useState, useEffect } from "react";
import { useWallet } from "@/context/WalletContext";
import { truncateAddress } from "@/lib/wallet";
import { LogOut, Copy, Check, Loader2, ExternalLink, Shield, User, Coins } from "lucide-react";
import {
  useChain,
  CHAIN_METADATA,
  SELECTABLE_CHAINS,
  getAccountExplorerUrl,
  getFriendbotUrl,
} from "@/context/ChainContext";
import ChainSwitcher from "@/components/ChainSwitcher";

function formatAddress(address: string): string {
  if (address.startsWith("0x")) {
    if (address.length <= 10) return address;
    return `${address.slice(0, 6)}...${address.slice(-4)}`;
  }
  return truncateAddress(address);
}

export default function TopBar() {
  const {
    publicKey,
    connected,
    connecting,
    isWrongNetwork,
    switchNetwork,
    error,
    connect,
    disconnect,
    clearError,
  } = useWallet();
  const { chain, chainMetadata, client, setChain } = useChain();

  const [dropdownOpen, setDropdownOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const [isAdmin, setIsAdmin] = useState(false);
  const dropdownRef = useRef<HTMLDivElement>(null);

  const isAvalanche = chain === "avalanche";
  const isSonic = chain === "sonic";
  const isEvm = isAvalanche || isSonic;

  // Check if connected address is admin/owner
  useEffect(() => {
    if (!connected || !publicKey) {
      setIsAdmin(false);
      return;
    }

    const envAdmin = isEvm
      ? (process.env.NEXT_PUBLIC_AVALANCHE_ADMIN_ADDRESS ??
         process.env.NEXT_PUBLIC_ADMIN_ADDRESS)
      : (process.env.NEXT_PUBLIC_STELLAR_ADMIN_ADDRESS ??
         process.env.NEXT_PUBLIC_ADMIN_ADDRESS ??
         "GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN");

    if (envAdmin && publicKey.toLowerCase() === envAdmin.toLowerCase()) {
      setIsAdmin(true);
      return;
    }

    if (isEvm && client.getOwner) {
      client.getOwner()
        .then((owner: string | null) => {
          if (owner && publicKey.toLowerCase() === owner.toLowerCase()) {
            setIsAdmin(true);
          } else {
            setIsAdmin(false);
          }
        })
        .catch(() => setIsAdmin(false));
    } else {
      setIsAdmin(false);
    }
  }, [connected, publicKey, isEvm, client]);

  // Close dropdown on outside click
  useEffect(() => {
    function handle(e: MouseEvent) {
      if (dropdownRef.current && !dropdownRef.current.contains(e.target as Node)) {
        setDropdownOpen(false);
      }
    }
    document.addEventListener("mousedown", handle);
    return () => document.removeEventListener("mousedown", handle);
  }, []);

  const handleCopy = () => {
    if (!publicKey) return;
    navigator.clipboard.writeText(publicKey);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  return (
    <>
      {/* ── Floating pill top bar ─────────────────────────── */}
      <div className="sticky top-0 z-50 flex justify-center px-4 pt-4 pb-2 pointer-events-none">
        <header
          className="pointer-events-auto w-full max-w-2xl flex items-center justify-between px-5 rounded-full"
          style={{
            background: "rgba(13,17,23,0.75)",
            backdropFilter: "blur(20px)",
            WebkitBackdropFilter: "blur(20px)",
            border: "1px solid rgba(255,255,255,0.08)",
            boxShadow: "0 4px 24px rgba(0,0,0,0.5), inset 0 1px 0 rgba(255,255,255,0.04)",
            height: "52px",
          }}
        >
          {/* Logo */}
          <Link href="/" className="flex items-center select-none">
            <span className="text-lg font-extrabold tracking-tight" style={{ color: "#00D084" }}>
              predict
            </span>
            <span className="text-lg font-extrabold tracking-tight" style={{ color: "#F2F4F7" }}>
              -me
            </span>
          </Link>

          {/* Controls: Admin shortcut (admin only), Chain Switcher & Wallet */}
          <div className="flex items-center gap-2">
            {connected && isAdmin && (
              <Link
                href="/admin"
                title="Admin Panel"
                className="text-xs font-semibold px-2.5 py-1.5 rounded-full border transition-all flex items-center gap-1.5"
                style={{
                  borderColor: "rgba(255,255,255,0.12)",
                  color: "#8B93A7",
                  backgroundColor: "rgba(255,255,255,0.03)",
                }}
                onMouseEnter={(e) => {
                  e.currentTarget.style.color = "#F2F4F7";
                  e.currentTarget.style.borderColor = "rgba(255,255,255,0.25)";
                }}
                onMouseLeave={(e) => {
                  e.currentTarget.style.color = "#8B93A7";
                  e.currentTarget.style.borderColor = "rgba(255,255,255,0.12)";
                }}
              >
                <Shield size={12} color="#00D084" />
                <span className="hidden sm:inline">Admin</span>
              </Link>
            )}

            {/* Chain Switcher */}
            <ChainSwitcher />

            {/* Wallet button area */}
            <div className="relative" ref={dropdownRef}>
            {connected && publicKey ? (
              isWrongNetwork ? (
                  // Connected but on wrong EVM chain — prompt to switch network
                <button
                  onClick={switchNetwork}
                  title={`Wrong network selected. Click to switch to ${chainMetadata.name}.`}
                  className="text-xs font-bold px-3 py-1.5 rounded-full border transition-all duration-150 flex items-center gap-1.5 cursor-pointer"
                  style={{
                    borderColor: "#E84142",
                    color: "#FFFFFF",
                    backgroundColor: "#E84142",
                    boxShadow: "0 0 14px rgba(232, 65, 66, 0.4)",
                  }}
                >
                  <span className="w-2 h-2 rounded-full bg-white animate-ping" />
                  Switch to {chainMetadata.shortName}
                </button>
              ) : (
                // Connected — show truncated address with dropdown
                <button
                  onClick={() => setDropdownOpen((o) => !o)}
                  className="text-sm font-semibold px-3 py-1.5 rounded-full border transition-all duration-150 flex items-center gap-2"
                  style={{
                    borderColor: chainMetadata.borderColor,
                    color: chainMetadata.color,
                    backgroundColor: chainMetadata.badgeBg,
                  }}
                >
                  <span
                    className="w-2 h-2 rounded-full"
                    style={{
                      backgroundColor: chainMetadata.color,
                      boxShadow: `0 0 6px ${chainMetadata.color}`,
                    }}
                  />
                  {formatAddress(publicKey)}
                </button>
              )
            ) : (
              // Not connected
              <button
                onClick={connect}
                disabled={connecting}
                className="text-sm font-semibold px-4 py-1.5 rounded-full border transition-all duration-150 flex items-center gap-2"
                style={{
                  borderColor: chainMetadata.color,
                  color: chainMetadata.color,
                  backgroundColor: "transparent",
                  opacity: connecting ? 0.7 : 1,
                }}
                onMouseEnter={(e) => {
                  if (connecting) return;
                  const b = e.currentTarget;
                  b.style.backgroundColor = `${chainMetadata.color}22`;
                  b.style.boxShadow = `0 0 16px ${chainMetadata.color}50`;
                }}
                onMouseLeave={(e) => {
                  const b = e.currentTarget;
                  b.style.backgroundColor = "transparent";
                  b.style.boxShadow = "none";
                }}
              >
                {connecting && <Loader2 size={13} className="animate-spin" />}
                {connecting ? "Connecting…" : "Connect Wallet"}
              </button>
            )}

            {/* Dropdown */}
            {dropdownOpen && publicKey && (
              <div
                className="absolute right-0 mt-2 rounded-xl overflow-hidden py-1 z-50"
                style={{
                  backgroundColor: "#161B26",
                  border: "1px solid #1E2435",
                  boxShadow: "0 8px 32px rgba(0,0,0,0.5)",
                  minWidth: "220px",
                }}
              >
                {/* Full address (read-only) */}
                <div className="px-4 py-2.5" style={{ borderBottom: "1px solid #1E2435" }}>
                  <div className="flex items-center justify-between mb-1">
                    <p className="text-xs font-medium" style={{ color: "#8B93A7" }}>
                      Connected on {chainMetadata.shortName}
                    </p>
                    <span
                      className="w-1.5 h-1.5 rounded-full"
                      style={{ backgroundColor: chainMetadata.color }}
                    />
                  </div>
                  <p className="text-xs font-mono break-all" style={{ color: "#F2F4F7" }}>
                    {formatAddress(publicKey)}
                  </p>
                </div>

                {/* Copy address */}
                <button
                  onClick={handleCopy}
                  className="w-full flex items-center gap-2.5 px-4 py-2.5 text-sm transition-colors text-left"
                  style={{ color: "#F2F4F7" }}
                  onMouseEnter={(e) => (e.currentTarget.style.backgroundColor = "#1E2435")}
                  onMouseLeave={(e) => (e.currentTarget.style.backgroundColor = "transparent")}
                >
                  {copied ? <Check size={14} color={chainMetadata.color} /> : <Copy size={14} />}
                  {copied ? "Copied!" : "Copy address"}
                </button>

                {/* Profile */}
                <Link
                  href="/profile"
                  onClick={() => setDropdownOpen(false)}
                  className="w-full flex items-center gap-2.5 px-4 py-2.5 text-sm transition-colors text-left"
                  style={{ color: "#F2F4F7" }}
                  onMouseEnter={(e) => (e.currentTarget.style.backgroundColor = "#1E2435")}
                  onMouseLeave={(e) => (e.currentTarget.style.backgroundColor = "transparent")}
                >
                  <User size={14} />
                  My Profile
                </Link>

                {/* View on explorer */}
                {publicKey && (
                  <a
                    href={getAccountExplorerUrl(chain, publicKey)}
                    target="_blank"
                    rel="noopener noreferrer"
                    onClick={() => setDropdownOpen(false)}
                    className="w-full flex items-center gap-2.5 px-4 py-2.5 text-sm transition-colors text-left"
                    style={{ color: "#F2F4F7" }}
                    onMouseEnter={(e) => (e.currentTarget.style.backgroundColor = "#1E2435")}
                    onMouseLeave={(e) => (e.currentTarget.style.backgroundColor = "transparent")}
                  >
                    <ExternalLink size={14} />
                    View on {chainMetadata.explorerLabel}
                  </a>
                )}

                {/* Get test XLM via Friendbot (Stellar) */}
                {chain === "stellar" && publicKey && (
                  <a
                    href={getFriendbotUrl(publicKey)}
                    target="_blank"
                    rel="noopener noreferrer"
                    onClick={() => setDropdownOpen(false)}
                    className="w-full flex items-center gap-2.5 px-4 py-2.5 text-sm transition-colors text-left"
                    style={{ color: "#00D084" }}
                    onMouseEnter={(e) => (e.currentTarget.style.backgroundColor = "#1E2435")}
                    onMouseLeave={(e) => (e.currentTarget.style.backgroundColor = "transparent")}
                  >
                    <Coins size={14} />
                    Get test XLM
                  </a>
                )}

                {/* Switch chain (inline mini-selector) */}
                <div style={{ borderTop: "1px solid #1E2435", marginTop: "2px", paddingTop: "2px" }}>
                  <div className="px-4 py-1.5">
                    <p className="text-[10px] font-semibold uppercase tracking-wider" style={{ color: "#8B93A7" }}>
                      Switch Network
                    </p>
                  </div>
                  {SELECTABLE_CHAINS.map((id) => {
                    const m = CHAIN_METADATA[id];
                    const isActive = id === chain;
                    return (
                      <button
                        key={id}
                        onClick={() => {
                          setChain(id);
                          setDropdownOpen(false);
                        }}
                        className="w-full flex items-center gap-2.5 px-4 py-2 text-sm transition-colors text-left"
                        style={{ color: isActive ? m.color : "#8B93A7" }}
                        onMouseEnter={(e) => (e.currentTarget.style.backgroundColor = "#1E2435")}
                        onMouseLeave={(e) => (e.currentTarget.style.backgroundColor = "transparent")}
                      >
                        <span className="w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: m.color }} />
                        {m.name}
                        {isActive && <Check size={12} style={{ marginLeft: "auto" }} />}
                      </button>
                    );
                  })}
                </div>

                {/* Admin Panel (admin only) */}
                {isAdmin && (
                  <Link
                    href="/admin"
                    onClick={() => setDropdownOpen(false)}
                    className="w-full flex items-center gap-2.5 px-4 py-2.5 text-sm transition-colors text-left"
                    style={{ color: "#F2F4F7" }}
                    onMouseEnter={(e) => (e.currentTarget.style.backgroundColor = "#1E2435")}
                    onMouseLeave={(e) => (e.currentTarget.style.backgroundColor = "transparent")}
                  >
                    <Shield size={14} color="#00D084" />
                    Admin Panel
                  </Link>
                )}

                {/* Disconnect */}
                <button
                  onClick={() => { disconnect(); setDropdownOpen(false); }}
                  className="w-full flex items-center gap-2.5 px-4 py-2.5 text-sm transition-colors text-left"
                  style={{ color: "#FF4D5E" }}
                  onMouseEnter={(e) => (e.currentTarget.style.backgroundColor = "#FF4D5E18")}
                  onMouseLeave={(e) => (e.currentTarget.style.backgroundColor = "transparent")}
                >
                  <LogOut size={14} />
                  Disconnect
                </button>
              </div>
            )}
            </div>
          </div>
        </header>
      </div>

      {/* ── Error toast ──────────────────────────────────────── */}
      {error && (
        <div
          className="fixed top-20 left-0 right-0 z-50 flex justify-center px-4 pointer-events-none"
        >
          <div
            className="pointer-events-auto rounded-2xl px-5 py-4 max-w-sm w-full"
            style={{
              backgroundColor: "#1A0F14",
              border: "1px solid #FF4D5E44",
              boxShadow: "0 8px 32px rgba(0,0,0,0.5)",
            }}
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="text-sm font-bold mb-1" style={{ color: "#FF4D5E" }}>
                  {error.code === "NOT_INSTALLED"
                    ? "Wallet not found"
                    : error.code === "REJECTED"
                    ? "Connection cancelled"
                    : error.code === "WRONG_NETWORK"
                    ? "Wrong network"
                    : error.code === "AUTH_FAILED"
                    ? "Login failed"
                    : "Connection failed"}
                </p>
                <p className="text-xs leading-relaxed" style={{ color: "#8B93A7" }}>
                  {error.message}
                </p>
              </div>
              <button
                onClick={clearError}
                className="text-xs shrink-0 mt-0.5"
                style={{ color: "#8B93A7" }}
              >
                ✕
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
