/**
 * lib/quests.ts
 * Typed fetch helpers for the /quests backend endpoints.
 */

import { apiFetch } from "./api";

// ── Types ─────────────────────────────────────────────────────

export type QuestPeriod = "once" | "weekly";

export interface QuestDefinition {
  id: string;
  title: string;
  description: string;
  points: number;
  period: QuestPeriod;
  target: number;
}

export interface QuestProgress {
  quest_id: string;
  title: string;
  description: string;
  points: number;
  period: QuestPeriod;
  current: number;
  target: number;
  completed: boolean;
  awarded_now: boolean;
  /** ISO timestamp of next weekly reset, null for once-quests */
  next_reset: string | null;
}

export interface QuestsDefinitionsResponse {
  quests: QuestDefinition[];
}

export interface QuestsWalletResponse {
  wallet: string;
  chain: string;
  quests: QuestProgress[];
  total_points: number;
  next_weekly_reset: string;
}

// ── Fetch helpers ─────────────────────────────────────────────

export async function fetchQuestDefinitions(
  chain: string
): Promise<QuestsDefinitionsResponse> {
  return apiFetch<QuestsDefinitionsResponse>(`/quests?chain=${encodeURIComponent(chain)}`);
}

export async function fetchWalletQuests(
  chain: string,
  wallet: string
): Promise<QuestsWalletResponse> {
  return apiFetch<QuestsWalletResponse>(
    `/quests/${encodeURIComponent(wallet)}?chain=${encodeURIComponent(chain)}`
  );
}

// ── Formatting helpers ────────────────────────────────────────

/**
 * Returns a human-readable time-left string until a future ISO timestamp.
 * e.g. "6d 4h", "3h 12m", "< 1m"
 */
export function timeUntil(isoTimestamp: string): string {
  const diffMs = new Date(isoTimestamp).getTime() - Date.now();
  if (diffMs <= 0) return "Now";
  const totalSec = Math.floor(diffMs / 1000);
  const days = Math.floor(totalSec / 86400);
  const hours = Math.floor((totalSec % 86400) / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${mins}m`;
  if (mins > 0) return `${mins}m`;
  return "< 1m";
}
