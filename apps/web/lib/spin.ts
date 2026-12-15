/**
 * lib/spin.ts
 * Typed fetch helpers for the /spin backend endpoints.
 */

import { apiFetch, ApiError } from "./api";

// ── Types ─────────────────────────────────────────────────────

export interface SpinSlot {
  points: number;
  count: number;
}

export interface SpinConfig {
  total_slots: number;
  prizes: number[];
  slots: SpinSlot[];
  note: string;
}

export interface SpinResult {
  points: number;
  spin_date: string;
}

export interface SpinStatusResponse {
  eligible: boolean;
  already_spun: boolean;
  reason: string | null;
  result: SpinResult | null;
  next_spin_at: string;
}

export interface SpinResponse {
  already_spun: boolean;
  result: SpinResult | null;
  next_spin_at: string;
}

// ── Fetch helpers ─────────────────────────────────────────────

export async function fetchSpinConfig(): Promise<SpinConfig> {
  return apiFetch<SpinConfig>("/spin/config");
}

export async function fetchSpinStatus(chain: string): Promise<SpinStatusResponse> {
  return apiFetch<SpinStatusResponse>(`/spin/status?chain=${encodeURIComponent(chain)}`);
}

export async function postSpin(chain: string): Promise<SpinResponse> {
  return apiFetch<SpinResponse>(`/spin?chain=${encodeURIComponent(chain)}`, {
    method: "POST",
  });
}

/** Check if a backend session cookie exists. Returns wallet address or null. */
export async function checkSession(): Promise<string | null> {
  try {
    const data = await apiFetch<{ address: string }>("/auth/me");
    return data.address ?? null;
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) return null;
    return null;
  }
}

// ── Countdown helper ──────────────────────────────────────────

/**
 * Returns HH:MM:SS countdown string to a future ISO timestamp.
 */
export function countdownTo(isoTimestamp: string): string {
  const diffMs = new Date(isoTimestamp).getTime() - Date.now();
  if (diffMs <= 0) return "00:00:00";
  const totalSec = Math.floor(diffMs / 1000);
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}
