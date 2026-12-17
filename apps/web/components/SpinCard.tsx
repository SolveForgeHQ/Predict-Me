"use client";

/**
 * SpinCard.tsx — chain-aware sign-in uses wagmi signMessage for EVM,
 * StellarWalletsKit for Stellar.
 */

import {
  useState,
  useEffect,
  useRef,
  useCallback,
} from "react";
import {
  Gift,
  RefreshCw,
  Wallet,
  LogIn,
  Clock,
  AlertCircle,
  Star,
  Lock,
  Loader2,
} from "lucide-react";
import { useWallet } from "@/context/WalletContext";
import { useChain } from "@/context/ChainContext";
import { apiFetch } from "@/lib/api";
import { useSignMessage } from "wagmi";
import {
  fetchSpinConfig,
  fetchSpinStatus,
  postSpin,
  checkSession,
  countdownTo,
  type SpinConfig,
} from "@/lib/spin";
import SpinWheel, { rotationForPrize } from "@/components/SpinWheel";

// ── Reduced-motion detection ──────────────────────────────────

function prefersReducedMotion(): boolean {
  if (typeof window === "undefined") return false;
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

// ── Types ─────────────────────────────────────────────────────

type SpinState =
  | "not_connected"
  | "no_session"
  | "signing_in"
  | "loading"
  | "no_bet"
  | "ready"
  | "spinning"
  | "result"
  | "already_spun"
  | "error";

interface SpinCardProps {
  chain: string;
  /** Called after a successful spin so the parent can refresh total_points. */
  onPointsEarned?: (points: number) => void;
}

// ── Countdown hook ────────────────────────────────────────────

function useCountdown(target: string | null): string {
  const [display, setDisplay] = useState(() =>
    target ? countdownTo(target) : "00:00:00"
  );
  useEffect(() => {
    if (!target) return;
    const id = setInterval(() => setDisplay(countdownTo(target)), 1000);
    return () => clearInterval(id);
  }, [target]);
  return display;
}

// ── Main component ────────────────────────────────────────────

export default function SpinCard({ chain, onPointsEarned }: SpinCardProps) {
  const { connected, publicKey, connect } = useWallet();
  const { chain: activeChain } = useChain();
  const { signMessageAsync } = useSignMessage();

  const [spinState, setSpinState] = useState<SpinState>("loading");
  const [config, setConfig] = useState<SpinConfig | null>(null);
  const [nextSpinAt, setNextSpinAt] = useState<string | null>(null);
  const [prizeWon, setPrizeWon] = useState<number | null>(null);
  const [errorMsg, setErrorMsg] = useState<string>("");
  const [hasSession, setHasSession] = useState<boolean>(false);
  const [rotation, setRotation] = useState(0);
  const [animStyle, setAnimStyle] = useState<React.CSSProperties>({});
  const wheelRef = useRef<HTMLDivElement>(null);

  const countdown = useCountdown(
    spinState === "already_spun" ? nextSpinAt : null
  );

  // ── Load config once ─────────────────────────────────────────
  useEffect(() => {
    fetchSpinConfig()
      .then(setConfig)
      .catch(() => {}); // non-fatal — wheel renders nothing without config
  }, []);

  // ── Load spin status when wallet/chain changes ───────────────
  const loadStatus = useCallback(async () => {
    if (!connected || !publicKey) {
      setSpinState("not_connected");
      return;
    }

    // Check session
    const sessionWallet = await checkSession();
    if (!sessionWallet) {
      setHasSession(false);
      setSpinState("no_session");
      return;
    }
    setHasSession(true);

    setSpinState("loading");
    try {
      const status = await fetchSpinStatus(chain);
      setNextSpinAt(status.next_spin_at);

      if (status.already_spun && status.result) {
        setSpinState("already_spun");
        return;
      }
      if (!status.eligible) {
        setSpinState("no_bet");
        return;
      }
      setSpinState("ready");
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Failed to load spin status.");
      setSpinState("error");
    }
  }, [connected, publicKey, chain]);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  // ── Sign in ──────────────────────────────────────────────────
  const handleSignIn = useCallback(async () => {
    if (!publicKey) return;
    setSpinState("signing_in");
    try {
      const nonce = Array.from(crypto.getRandomValues(new Uint8Array(16)))
        .map((b) => b.toString(16).padStart(2, "0"))
        .join("");
      const message = JSON.stringify({ address: publicKey, timestamp: Date.now(), nonce });

      let signedMessage: string;
      if (activeChain === "avalanche") {
        // EVM: wagmi personal_sign
        signedMessage = await signMessageAsync({ message });
      } else {
        // Stellar: StellarWalletsKit (dynamic import to avoid SSR issues)
        const { signMessage } = await import("@/lib/wallet");
        signedMessage = await signMessage(message);
      }

      await apiFetch<{ ok: boolean }>("/auth/login", {
        method: "POST",
        body: JSON.stringify({ address: publicKey, message, signedMessage }),
      });

      setHasSession(true);
      await loadStatus();
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Sign-in failed.";
      setErrorMsg(msg);
      setSpinState("error");
    }
  }, [publicKey, activeChain, signMessageAsync, loadStatus]);

  // ── Spin ─────────────────────────────────────────────────────
  const handleSpin = useCallback(async () => {
    if (!config) return;
    setSpinState("spinning");

    let prize = 5;
    let nextAt = nextSpinAt ?? "";
    let alreadySpun = false;

    try {
      const res = await postSpin(chain);
      prize = res.result?.points ?? 5;
      nextAt = res.next_spin_at;
      alreadySpun = res.already_spun;
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Spin failed.");
      setSpinState("error");
      return;
    }

    setNextSpinAt(nextAt);

    if (prefersReducedMotion()) {
      // Skip animation
      setPrizeWon(prize);
      setSpinState(alreadySpun ? "already_spun" : "result");
      if (!alreadySpun) onPointsEarned?.(prize);
      return;
    }

    // Calculate target rotation
    const prizes = config.slots.flatMap(({ points, count }) =>
      Array<number>(count).fill(points)
    );
    const targetRot = rotationForPrize(prizes, prize, rotation);

    // Animate with CSS transition on the wheel element
    const DURATION_MS = 4000;
    setAnimStyle({
      transition: `transform ${DURATION_MS}ms cubic-bezier(0.17, 0.67, 0.12, 0.99)`,
    });
    setRotation(targetRot);

    setTimeout(() => {
      setAnimStyle({});
      setPrizeWon(prize);
      setSpinState(alreadySpun ? "already_spun" : "result");
      if (!alreadySpun) onPointsEarned?.(prize);
    }, DURATION_MS + 100);
  }, [chain, config, rotation, nextSpinAt, onPointsEarned]);

  // ── Render helpers ───────────────────────────────────────────

  const cardStyle: React.CSSProperties = {
    backgroundColor: "#161B26",
    border: "1px solid #1E2435",
    borderRadius: "16px",
    padding: "20px",
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    gap: "16px",
  };

  const btnStyle = (
    variant: "primary" | "secondary" | "muted",
    disabled = false
  ): React.CSSProperties => ({
    display: "inline-flex",
    alignItems: "center",
    gap: "8px",
    padding: "10px 24px",
    borderRadius: "9999px",
    fontSize: "13px",
    fontWeight: 700,
    cursor: disabled ? "not-allowed" : "pointer",
    opacity: disabled ? 0.5 : 1,
    border: "none",
    transition: "opacity 0.15s, box-shadow 0.15s",
    ...(variant === "primary"
      ? { backgroundColor: "#00D084", color: "#0B0E14" }
      : variant === "secondary"
      ? { backgroundColor: "#1E2435", color: "#F2F4F7" }
      : { backgroundColor: "#1E2435", color: "#8B93A7" }),
  });

  // ── Wheel section (always rendered if config exists) ─────────

  const wheelSection = config ? (
    <div ref={wheelRef} style={{ position: "relative" }}>
      <div
        style={{
          ...animStyle,
          display: "contents",
        }}
      >
        {/* We pass the CSS transition via a wrapper div */}
      </div>
      <div
        style={{
          transform: `rotate(${rotation}deg)`,
          ...animStyle,
          display: "block",
        }}
      >
        <SpinWheel slots={config.slots} rotation={0} size={240} />
      </div>
    </div>
  ) : (
    // Placeholder circle while config loads
    <div
      style={{
        width: 240,
        height: 240,
        borderRadius: "50%",
        backgroundColor: "#1E2435",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      <Loader2 size={32} color="#8B93A7" className="animate-spin" />
    </div>
  );

  // ── State-specific bottom section ────────────────────────────

  let bottom: React.ReactNode = null;

  switch (spinState) {
    case "not_connected":
      bottom = (
        <div style={{ textAlign: "center" }}>
          <p className="text-sm mb-3" style={{ color: "#8B93A7" }}>
            Connect your wallet to spin
          </p>
          <button style={btnStyle("primary")} onClick={connect}>
            <Wallet size={14} />
            Connect Wallet
          </button>
        </div>
      );
      break;

    case "no_session":
      bottom = (
        <div style={{ textAlign: "center" }}>
          <p className="text-sm mb-1 font-semibold" style={{ color: "#F2F4F7" }}>
            Sign in to spin
          </p>
          <p className="text-xs mb-3" style={{ color: "#8B93A7" }}>
            One-time wallet signature to unlock your daily spin.
          </p>
          <button style={btnStyle("primary")} onClick={handleSignIn}>
            <LogIn size={14} />
            Sign In
          </button>
        </div>
      );
      break;

    case "signing_in":
      bottom = (
        <div style={{ textAlign: "center" }}>
          <p className="text-sm flex items-center gap-2 justify-center" style={{ color: "#8B93A7" }}>
            <Loader2 size={14} className="animate-spin" />
            Waiting for wallet signature…
          </p>
        </div>
      );
      break;

    case "loading":
      bottom = (
        <div style={{ textAlign: "center" }}>
          <p className="text-sm flex items-center gap-2 justify-center" style={{ color: "#8B93A7" }}>
            <Loader2 size={14} className="animate-spin" />
            Loading…
          </p>
        </div>
      );
      break;

    case "no_bet":
      bottom = (
        <div
          style={{
            textAlign: "center",
            padding: "12px 16px",
            borderRadius: "12px",
            backgroundColor: "#1E2435",
            border: "1px solid #2A3148",
          }}
        >
          <Lock size={16} color="#8B93A7" style={{ margin: "0 auto 8px" }} />
          <p className="text-sm font-semibold mb-1" style={{ color: "#F2F4F7" }}>
            Place your first bet to unlock spins
          </p>
          <p className="text-xs" style={{ color: "#8B93A7" }}>
            Make a qualifying prediction on any market to enable the daily spin.
          </p>
        </div>
      );
      break;

    case "ready":
      bottom = (
        <button
          style={btnStyle("primary")}
          onClick={handleSpin}
          onMouseEnter={(e) => {
            (e.currentTarget as HTMLButtonElement).style.boxShadow =
              "0 0 20px rgba(0,208,132,0.4)";
          }}
          onMouseLeave={(e) => {
            (e.currentTarget as HTMLButtonElement).style.boxShadow = "none";
          }}
        >
          <Gift size={14} />
          Spin
        </button>
      );
      break;

    case "spinning":
      bottom = (
        <button style={btnStyle("primary", true)} disabled>
          <Loader2 size={14} className="animate-spin" />
          Spinning…
        </button>
      );
      break;

    case "result":
      bottom = (
        <div style={{ textAlign: "center" }}>
          <div
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: "8px",
              padding: "10px 20px",
              borderRadius: "12px",
              backgroundColor: "#00D08420",
              border: "1px solid #00D08444",
              marginBottom: "10px",
            }}
          >
            <Star size={16} color="#00D084" />
            <span className="text-lg font-extrabold" style={{ color: "#00D084" }}>
              +{prizeWon} pts
            </span>
          </div>
          <p className="text-xs" style={{ color: "#8B93A7" }}>
            Next spin in{" "}
            <span style={{ color: "#F2F4F7", fontWeight: 600 }}>
              {nextSpinAt ? countdownTo(nextSpinAt) : "—"}
            </span>
          </p>
        </div>
      );
      break;

    case "already_spun":
      bottom = (
        <div style={{ textAlign: "center" }}>
          <div
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: "8px",
              padding: "8px 16px",
              borderRadius: "12px",
              backgroundColor: "#1E2435",
              marginBottom: "8px",
            }}
          >
            <Clock size={14} color="#8B93A7" />
            <span className="text-sm font-bold tabular-nums" style={{ color: "#F2F4F7" }}>
              {countdown}
            </span>
          </div>
          <p className="text-xs" style={{ color: "#8B93A7" }}>
            Already spun today — come back tomorrow
          </p>
        </div>
      );
      break;

    case "error":
      bottom = (
        <div style={{ textAlign: "center" }}>
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: "8px",
              color: "#FF4D5E",
              marginBottom: "10px",
              justifyContent: "center",
            }}
          >
            <AlertCircle size={14} />
            <span className="text-xs">{errorMsg}</span>
          </div>
          <button style={btnStyle("secondary")} onClick={loadStatus}>
            <RefreshCw size={12} />
            Retry
          </button>
        </div>
      );
      break;
  }

  return (
    <div style={cardStyle}>
      {/* Header */}
      <div style={{ width: "100%", display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
          <div
            style={{
              width: 36,
              height: 36,
              borderRadius: "50%",
              backgroundColor: "#1E2435",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            <Gift size={16} color="#D4A017" strokeWidth={1.8} />
          </div>
          <div>
            <p className="text-sm font-bold" style={{ color: "#F2F4F7" }}>
              Daily Spin
            </p>
            <p className="text-xs" style={{ color: "#8B93A7" }}>
              Once per day · resets at midnight UTC
            </p>
          </div>
        </div>
      </div>

      {/* Wheel */}
      {wheelSection}

      {/* State-specific controls */}
      <div style={{ width: "100%" }}>
        <div style={{ display: "flex", justifyContent: "center" }}>
          {bottom}
        </div>
      </div>

      {/* Disclaimer */}
      <p
        className="text-xs text-center"
        style={{ color: "#8B93A7", borderTop: "1px solid #1E2435", paddingTop: "12px", width: "100%" }}
      >
        Points have no cash value and are for status only.
      </p>
    </div>
  );
}
