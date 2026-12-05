import { useSyncExternalStore } from "react";
import type { AccountStatus } from "../shared/types";
import { api } from "./api";
import type { OAuthFlags } from "./sign-in";

export interface AccountSnapshot {
  accounts: AccountStatus[];
  oauth: OAuthFlags;
  ready: boolean;
}

const empty: AccountSnapshot = {
  accounts: [],
  oauth: { google: false, twitch: false, kick: false },
  ready: false,
};

let snapshot: AccountSnapshot = empty;
const listeners = new Set<() => void>();
let generation = 0;

function emit() {
  for (const listener of listeners) listener();
}

export function getAccountSnapshot() {
  return snapshot;
}

export function subscribeAccounts(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useAccountStore() {
  return useSyncExternalStore(subscribeAccounts, getAccountSnapshot, getAccountSnapshot);
}

export function replaceAccounts(accounts: AccountStatus[]) {
  snapshot = { ...snapshot, accounts, ready: true };
  emit();
}

/** Last request wins, so a refresh that started before sign-in cannot overwrite the newer one. */
export function refreshAccounts() {
  const ticket = ++generation;
  return api.accounts().then((data) => {
    if (ticket !== generation) return data;
    snapshot = {
      accounts: data.accounts,
      oauth: data.oauth ?? snapshot.oauth,
      ready: true,
    };
    emit();
    return data;
  }).catch((error) => {
    if (ticket === generation) {
      snapshot = { ...snapshot, ready: true };
      emit();
    }
    throw error;
  });
}

const PENDING_KEY = "harbor.ytPending";

export function rememberYouTubeCode(accountId: string, deviceCode: string) {
  sessionStorage.setItem(PENDING_KEY, JSON.stringify({ accountId, deviceCode }));
}

export function youtubePending(): { accountId: string; deviceCode: string } | null {
  try {
    const raw = sessionStorage.getItem(PENDING_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { accountId?: string; deviceCode?: string };
    if (!parsed.accountId || !parsed.deviceCode) return null;
    return { accountId: parsed.accountId, deviceCode: parsed.deviceCode };
  } catch {
    return null;
  }
}

export function clearYouTubePending() {
  sessionStorage.removeItem(PENDING_KEY);
}
