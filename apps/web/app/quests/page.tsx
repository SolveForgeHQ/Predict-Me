"use client";

import { useState, useEffect, useCallback } from "react";
import {
  Target,
  CheckCircle2,
  Clock,
  RefreshCw,
  Wallet,
  Star,
  Zap,
  TrendingUp,
  Trophy,
  Gift,
  BarChart2,
  Lock,
} from "lucide-react";
import { useWallet } from "@/context/WalletContext";
import { useChain } from "@/context/ChainContext";
import StellarComingSoon from "@/components/StellarComingSoon";
import {
  fetchQuestDefinitions,
  fetchWalletQuests,
  timeUntil,
  type QuestDefinition,
  type QuestProgress,
} from "@/lib/quests";
import SpinCard from "@/components/SpinCard";

// ── Coming-soon quests (not built yet, no progress, no points) ──

const COMING_SOON: QuestDefinition[] = [
  {
    id: "high_volume",
    title: "High Volume Trader",
    description: "Trade over $500 in a single day.",
    points: 0,
    period: "once",
    target: 1,
  },
  {
    id: "top_10",
    title: "Top 10 Finish",
    description: "Reach the top 10 on the leaderboard.",
    points: 0,
    period: "once",
    target: 1,
  },
];

// ── Icon map — assign an icon to each quest id ─────────────────

function QuestIcon({ questId, size = 16 }: { questId: string; size?: number }) {
  const color = "#8B93A7";
  const props = { size, color, strokeWidth: 1.8 };
  switch (questId) {
    case "first_prediction": return <Zap {...props} />;
    case "three_markets":    return <TrendingUp {...props} />;
    case "multi_outcome":    return <Target {...props} />;
    case "first_claim":      return <Star {...props} />;
    case "early_bird":       return <Clock {...props} />;
    case "three_profitable": return <Trophy {...props} />;
    case "weekly_player":    return <RefreshCw {...props} />;
    case "spin_wheel":
    case "daily_spin":       return <Gift {...props} />;
    case "high_volume":      return <BarChart2 {...props} />;
    case "top_10":           return <Trophy {...props} />;
    default:                 return <Target {...props} />;
  }
}

// ── Progress bar ────────────────────────────────────────────────

function ProgressBar({
  current,
  target,
  completed,
}: {
  current: number;
  target: number;
  completed: boolean;
}) {
  const pct = completed ? 100 : Math.min(100, Math.round((current / target) * 100));
  return (
    <div
      className="w-full rounded-full overflow-hidden"
      style={{ height: "4px", backgroundColor: "#1E2435" }}
      role="progressbar"
      aria-valuenow={pct}
      aria-valuemin={0}
      aria-valuemax={100}
    >
      <div
        className="h-full rounded-full transition-all duration-500"
        style={{
          width: `${pct}%`,
          backgroundColor: completed ? "#00D084" : "#3B82F6",
          boxShadow: completed ? "0 0 6px rgba(0,208,132,0.5)" : "none",
        }}
      />
    </div>
  );
}

// ── Skeleton ────────────────────────────────────────────────────

function SkeletonCard() {
  return (
    <div
      className="rounded-xl px-4 py-3.5 flex items-start gap-3"
      style={{ backgroundColor: "#161B26", border: "1px solid #1E2435" }}
    >
      <div className="skeleton w-9 h-9 rounded-full shrink-0" />
      <div className="flex-1 space-y-2 pt-0.5">
        <div className="skeleton h-3.5 w-36" />
        <div className="skeleton h-3 w-48" />
        <div className="skeleton h-1 w-full mt-1" style={{ borderRadius: "9999px" }} />
      </div>
      <div className="skeleton h-6 w-14 rounded-full shrink-0" />
    </div>
  );
}

function SkeletonList() {
  return (
    <div className="flex flex-col gap-3">
      {Array.from({ length: 7 }).map((_, i) => <SkeletonCard key={i} />)}
    </div>
  );
}

// ── Live quest card ─────────────────────────────────────────────

function QuestCard({ quest }: { quest: QuestProgress }) {
  const completed = quest.completed;

  return (
    <div
      className="rounded-xl px-4 py-3.5 flex items-start gap-3 transition-all"
      style={{
        backgroundColor: "#161B26",
        border: `1px solid ${completed ? "#00D08433" : "#1E2435"}`,
      }}
    >
      {/* Icon circle */}
      <div
        className="w-9 h-9 rounded-full flex items-center justify-center shrink-0 mt-0.5"
        style={{
          backgroundColor: completed ? "#00D08418" : "#1E2435",
          border: completed ? "1px solid #00D08433" : "1px solid transparent",
        }}
      >
        {completed ? (
          <CheckCircle2 size={16} color="#00D084" strokeWidth={2} />
        ) : (
          <QuestIcon questId={quest.quest_id} />
        )}
      </div>

      {/* Body */}
      <div className="flex-1 min-w-0">
        <div className="flex items-start justify-between gap-2 mb-0.5">
          <p
            className="text-sm font-semibold leading-snug"
            style={{ color: completed ? "#00D084" : "#F2F4F7" }}
          >
            {quest.title}
          </p>
          {/* Points badge */}
          <span
            className="text-xs font-bold px-2 py-0.5 rounded-full shrink-0"
            style={{
              backgroundColor: completed ? "#00D08420" : "#1E2435",
              color: completed ? "#00D084" : "#8B93A7",
            }}
          >
            {quest.points} pts
          </span>
        </div>

        <p className="text-xs mb-2 leading-relaxed" style={{ color: "#8B93A7" }}>
          {quest.description}
        </p>

        {/* Progress bar + label */}
        <ProgressBar
          current={quest.current}
          target={quest.target}
          completed={completed}
        />
        <div className="flex items-center justify-between mt-1.5">
          <span className="text-xs" style={{ color: "#8B93A7" }}>
            {completed
              ? "Completed"
              : `${quest.current} / ${quest.target}`}
          </span>

          {/* Weekly reset timer */}
          {quest.period === "weekly" && quest.next_reset && !completed && (
            <span
              className="text-xs flex items-center gap-1"
              style={{ color: "#8B93A7" }}
            >
              <Clock size={11} />
              Resets in {timeUntil(quest.next_reset)}
            </span>
          )}

          {/* Weekly fallback label when disconnected */}
          {quest.period === "weekly" && !quest.next_reset && (
            <span
              className="text-xs flex items-center gap-1"
              style={{ color: "#8B93A7" }}
            >
              <Clock size={11} />
              Resets weekly
            </span>
          )}

          {/* Weekly — show next reset even when complete */}
          {quest.period === "weekly" && quest.next_reset && completed && (
            <span
              className="text-xs flex items-center gap-1"
              style={{ color: "#00D08488" }}
            >
              <Clock size={11} />
              Next in {timeUntil(quest.next_reset)}
            </span>
          )}
        </div>
      </div>
    </div>
  );
}

// ── Coming-soon card ────────────────────────────────────────────

function ComingSoonCard({ quest }: { quest: QuestDefinition }) {
  return (
    <div
      className="rounded-xl px-4 py-3.5 flex items-start gap-3 opacity-50"
      style={{ backgroundColor: "#161B26", border: "1px solid #1E2435" }}
    >
      <div
        className="w-9 h-9 rounded-full flex items-center justify-center shrink-0 mt-0.5"
        style={{ backgroundColor: "#1E2435" }}
      >
        <Lock size={14} color="#8B93A7" strokeWidth={1.8} />
      </div>
      <div className="flex-1 min-w-0">
        <div className="flex items-start justify-between gap-2 mb-0.5">
          <p className="text-sm font-semibold" style={{ color: "#8B93A7" }}>
            {quest.title}
          </p>
          <span
            className="text-xs font-bold px-2 py-0.5 rounded-full shrink-0"
            style={{ backgroundColor: "#1E2435", color: "#8B93A7" }}
          >
            Coming soon
          </span>
        </div>
        <p className="text-xs" style={{ color: "#8B93A7" }}>
          {quest.description}
        </p>
      </div>
    </div>
  );
}

// ── Connect banner ──────────────────────────────────────────────

function ConnectBanner({ onConnect }: { onConnect: () => void }) {
  return (
    <div
      className="rounded-2xl p-4 sm:p-5 mb-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4"
      style={{
        background: "linear-gradient(135deg, #0D1A12, #161B26)",
        border: "1px solid #00D08433",
      }}
    >
      <div className="flex items-center gap-3.5">
        <div
          className="w-10 h-10 rounded-full flex items-center justify-center shrink-0"
          style={{ backgroundColor: "#1E2435", border: "1px solid #2A3148" }}
        >
          <Wallet size={18} color="#00D084" strokeWidth={1.8} />
        </div>
        <div>
          <p className="text-sm font-bold" style={{ color: "#F2F4F7" }}>
            Connect wallet to track progress
          </p>
          <p className="text-xs" style={{ color: "#8B93A7" }}>
            Your on-chain activity is used to evaluate quest completion.
          </p>
        </div>
      </div>
      <button
        onClick={onConnect}
        className="w-full sm:w-auto px-5 py-2.5 rounded-full text-xs font-bold transition-all shrink-0"
        style={{
          backgroundColor: "#00D084",
          color: "#0B0E14",
        }}
        onMouseEnter={(e) => {
          e.currentTarget.style.boxShadow = "0 0 20px rgba(0,208,132,0.4)";
        }}
        onMouseLeave={(e) => {
          e.currentTarget.style.boxShadow = "none";
        }}
      >
        Connect Wallet
      </button>
    </div>
  );
}

// ── Empty state ─────────────────────────────────────────────────

function EmptyState() {
  return (
    <div
      className="rounded-2xl p-8 mb-6 flex flex-col items-center text-center gap-3"
      style={{ background: "#161B26", border: "1px solid #1E2435" }}
    >
      <div
        className="w-11 h-11 rounded-full flex items-center justify-center"
        style={{ backgroundColor: "#1E2435" }}
      >
        <Target size={20} color="#8B93A7" strokeWidth={1.8} />
      </div>
      <p className="text-sm font-semibold" style={{ color: "#F2F4F7" }}>
        No quests available
      </p>
      <p className="text-xs" style={{ color: "#8B93A7" }}>
        Check back soon for new on-chain quests on this network.
      </p>
    </div>
  );
}

// ── Error state ─────────────────────────────────────────────────

function ErrorState({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div
      className="rounded-2xl p-8 flex flex-col items-center text-center gap-4"
      style={{ background: "#161B26", border: "1px solid #FF4D5E44" }}
    >
      <p className="text-sm font-semibold" style={{ color: "#FF4D5E" }}>
        Failed to load quests
      </p>
      <p className="text-xs" style={{ color: "#8B93A7" }}>
        {message}
      </p>
      <button
        onClick={onRetry}
        className="flex items-center gap-2 text-xs font-semibold px-4 py-2 rounded-full transition-opacity hover:opacity-80"
        style={{ background: "#FF4D5E22", color: "#FF4D5E" }}
      >
        <RefreshCw size={12} />
        Retry
      </button>
    </div>
  );
}

// ── Points header ───────────────────────────────────────────────

function PointsHeader({ totalPoints }: { totalPoints: number }) {
  return (
    <div
      className="rounded-2xl p-5 mb-5 flex items-center gap-4"
      style={{
        background: "linear-gradient(135deg, #0D1A12, #161B26)",
        border: "1px solid #00D08433",
      }}
    >
      <div
        className="w-12 h-12 rounded-full flex items-center justify-center shrink-0"
        style={{ backgroundColor: "#00D08422", border: "1.5px solid #00D08444" }}
      >
        <Star size={22} color="#00D084" strokeWidth={1.8} />
      </div>
      <div>
        <p className="text-xs font-semibold uppercase tracking-wider mb-0.5" style={{ color: "#00D08488" }}>
          Total points earned
        </p>
        <p className="text-3xl font-extrabold tabular-nums" style={{ color: "#00D084" }}>
          {totalPoints.toLocaleString()}
          <span className="text-base font-semibold ml-1.5" style={{ color: "#00D08488" }}>pts</span>
        </p>
      </div>
    </div>
  );
}

// ── Main page ───────────────────────────────────────────────────

export default function QuestsPage() {
  const { publicKey, connected, connect } = useWallet();
  const { chain } = useChain();

  const [definitions, setDefinitions] = useState<QuestDefinition[] | null>(null);
  const [walletData, setWalletData] = useState<{
    quests: QuestProgress[];
    totalPoints: number;
  } | null>(null);
  const [retryTick, setRetryTick] = useState(0);
  const [settledKey, setSettledKey] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [bonusPoints, setBonusPoints] = useState(0);

  const fetchKey = `${chain}:${connected && publicKey ? publicKey : "anon"}:${retryTick}`;
  const loading = settledKey !== fetchKey;

  const handleRetry = useCallback(() => {
    setError(null);
    setRetryTick((t) => t + 1);
  }, []);

  useEffect(() => {
    let cancelled = false;

    async function run() {
      try {
        if (connected && publicKey) {
          // Wallet connected — fetch live progress (definitions come back inside this response too)
          const data = await fetchWalletQuests(chain, publicKey);
          if (cancelled) return;
          setWalletData({
            quests: data.quests,
            totalPoints: data.total_points,
          });
          setDefinitions(
            data.quests.map((q) => ({
              id: q.quest_id,
              title: q.title,
              description: q.description,
              points: q.points,
              period: q.period,
              target: q.target,
            }))
          );
          setError(null);
        } else {
          // No wallet — load quest definitions so users can inspect available quests
          const data = await fetchQuestDefinitions(chain);
          if (cancelled) return;
          setDefinitions(data.quests);
          setWalletData(null);
          setError(null);
        }
      } catch (err) {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : "Unknown error");
      } finally {
        if (!cancelled) {
          setSettledKey(fetchKey);
        }
      }
    }

    void run();

    return () => {
      cancelled = true;
    };
  }, [chain, connected, publicKey, fetchKey]);

  const displayedQuests: QuestProgress[] =
    connected && walletData
      ? walletData.quests
      : (definitions ?? []).map((def) => ({
          quest_id: def.id,
          title: def.title,
          description: def.description,
          points: def.points,
          period: def.period,
          current: 0,
          target: def.target,
          completed: false,
          awarded_now: false,
          next_reset: null,
        }));

  return (
    <div className="max-w-2xl mx-auto px-4 py-6 pb-28">
      {/* Page header */}
      <div className="flex items-center gap-3 mb-1">
        <Target size={22} color="#00D084" />
        <h1 className="text-2xl font-extrabold" style={{ color: "#F2F4F7" }}>
          Quests
        </h1>
      </div>
      <p className="text-sm mb-5" style={{ color: "#8B93A7" }}>
        Complete on-chain actions to earn status points.
      </p>

      {/* Error / Coming soon for Stellar */}
      {error && !loading && (
        <div className="mb-5">
          {chain === "stellar" ? (
            <StellarComingSoon feature="Quests" />
          ) : (
            <ErrorState message={error} onRetry={handleRetry} />
          )}
        </div>
      )}

      {/* Loading skeletons */}
      {loading && !error && <SkeletonList />}

      {/* Loaded */}
      {!loading && !error && (
        <>
          {/* Points header when connected, or connect prompt when disconnected */}
          {connected && walletData ? (
            <PointsHeader totalPoints={walletData.totalPoints + bonusPoints} />
          ) : (
            <ConnectBanner onConnect={connect} />
          )}

          {/* Quest list or empty state */}
          {displayedQuests.length > 0 ? (
            <div className="flex flex-col gap-3 mb-6">
              {displayedQuests.map((quest) => (
                <QuestCard key={quest.quest_id} quest={quest} />
              ))}
            </div>
          ) : (
            <EmptyState />
          )}

          {/* Daily Spin wheel */}
          <div className="mb-5">
            <p
              className="text-xs font-semibold uppercase tracking-wider mb-3 px-1"
              style={{ color: "#8B93A7" }}
            >
              Daily spin
            </p>
            <SpinCard
              chain={chain}
              onPointsEarned={(pts) => setBonusPoints((b) => b + pts)}
            />
          </div>

          {/* Coming soon group */}
          <div className="mb-5">
            <p
              className="text-xs font-semibold uppercase tracking-wider mb-3 px-1"
              style={{ color: "#8B93A7" }}
            >
              Coming soon
            </p>
            <div className="flex flex-col gap-3">
              {COMING_SOON.map((quest) => (
                <ComingSoonCard key={quest.id} quest={quest} />
              ))}
            </div>
          </div>

          {/* Points disclaimer */}
          <p
            className="text-xs text-center px-4 py-3 rounded-xl"
            style={{
              color: "#8B93A7",
              background: "#161B26",
              border: "1px solid #1E2435",
            }}
          >
            Points have no cash value and are for status only.
          </p>
        </>
      )}
    </div>
  );
}
