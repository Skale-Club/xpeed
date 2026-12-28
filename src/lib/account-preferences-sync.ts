// Keeps this device's copy of the display choices and the account's row in step.
//
// - Start (signed in): read the row. Its chosen values replace the local ones; with no row yet, the
//   local values create it (the first device seeds the account).
// - A change in the app is kept locally at once (the caller does that) and sent here with push(): it is
//   saved to the account in the background. A failed save never undoes the local change; it is kept
//   (also across a reload) and tried again on the next change or refresh.
// - refresh() reads the row again (the app calls it when the page comes back and every minute while it
//   is shown), so a change made on another device or by the MCP server shows up.
// - An answer never overwrites a change that is still being saved, and an older row (updated_at, set by
//   the database) never overwrites a newer one already seen.
//
// No React here: AccountPreferencesSync (src/components) wires it to the page, and the providers listen
// with subscribeAccountPreferences().
import {
  cleanPatch, rowToPatch, type AccountPreferenceKey, type AccountPreferencesPatch, type UserPreferencesRow,
} from '@/lib/account-preferences';
import { normalizeModes } from '@/lib/modes';

export interface AccountPreferencesSyncDeps {
  userId: string;
  load: (userId: string) => Promise<UserPreferencesRow | null>;
  save: (userId: string, patch: AccountPreferencesPatch, options?: { seed?: boolean }) => Promise<UserPreferencesRow | null>;
  /** Every value as this device has it now. */
  readLocal: () => Required<AccountPreferencesPatch>;
  /** Puts account values on this device (only the ones that differ). Must not call push(). */
  apply: (patch: AccountPreferencesPatch) => void;
  /** Where an unsaved change waits across a reload; null to keep it in memory only. */
  storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null;
  warn?: (message: string, cause?: unknown) => void;
}

export interface AccountPreferencesSync {
  readonly userId: string;
  /** First read of the account (and the seed when it has no row). Resolves even when it fails. */
  start: () => Promise<void>;
  push: (patch: AccountPreferencesPatch) => void;
  refresh: () => Promise<void>;
  stop: () => void;
}

export const PENDING_KEY = 'xpeed.preferences.account-pending.v1';

const same = (key: AccountPreferenceKey, a: unknown, b: unknown): boolean => {
  if (key === 'modes') return normalizeModes(a).join() === normalizeModes(b).join();
  return a === b;
};

export function createAccountPreferencesSync(deps: AccountPreferencesSyncDeps): AccountPreferencesSync {
  const { userId } = deps;
  const warn = deps.warn ?? ((message: string, cause?: unknown) => console.warn(`[account-preferences] ${message}`, cause));
  const storage = deps.storage === undefined ? safeLocalStorage() : deps.storage;
  const pendingKey = `${PENDING_KEY}:${userId}`;

  let stopped = false;
  let loaded = false;
  let lastSeen = Number.NEGATIVE_INFINITY;
  let pending: AccountPreferencesPatch = readPending();
  let inFlight: AccountPreferencesPatch | null = null;
  let flushing: Promise<void> | null = null;
  let refreshing: Promise<void> | null = null;
  let starting: Promise<void> | null = null;

  function readPending(): AccountPreferencesPatch {
    try { return cleanPatch(JSON.parse(storage?.getItem(pendingKey) ?? 'null') ?? {}); } catch { return {}; }
  }
  function storePending() {
    const unsaved = { ...(inFlight ?? {}), ...pending };
    try {
      if (Object.keys(unsaved).length > 0) storage?.setItem(pendingKey, JSON.stringify(unsaved));
      else storage?.removeItem(pendingKey);
    } catch { /* Kept in memory: still saved on the next try in this page. */ }
  }
  const hasPending = () => Object.keys(pending).length > 0;

  /** Takes a row from the account: newer than anything seen, and never over a change still being saved. */
  function take(row: UserPreferencesRow | null) {
    if (!row || stopped) return;
    const at = Date.parse(row.updated_at);
    if (!Number.isFinite(at) || at <= lastSeen) return;
    lastSeen = at;
    const server = rowToPatch(row);
    const busy = new Set([...Object.keys(pending), ...Object.keys(inFlight ?? {})]);
    const local = deps.readLocal();
    const changes: AccountPreferencesPatch = {};
    for (const [key, value] of Object.entries(server) as [AccountPreferenceKey, never][]) {
      if (busy.has(key) || same(key, value, local[key])) continue;
      changes[key] = value;
    }
    if (Object.keys(changes).length > 0) deps.apply(changes);
  }

  async function firstRead() {
    try {
      const row = await deps.load(userId);
      if (stopped) return;
      if (row) take(row);
      else {
        // No row yet: this device's values (with any change still waiting) become the account's.
        const seed = { ...deps.readLocal(), ...pending };
        const created = await deps.save(userId, seed, { seed: true });
        if (stopped) return;
        if (created) { pending = {}; storePending(); take(created); } else take(await deps.load(userId)); // Another device was first.
      }
      loaded = true;
    } catch (cause) {
      warn('Could not read the account preferences; this device keeps its own until the next try.', cause);
    }
    if (loaded && hasPending()) await flush();
  }

  function start() {
    if (!starting) starting = firstRead().finally(() => { starting = null; });
    return starting;
  }

  function flush(): Promise<void> {
    // Nothing is written before the account has been read: a lone change must not stand in for the seed.
    if (flushing) return flushing;
    if (!loaded || stopped || !hasPending()) return Promise.resolve();
    flushing = (async () => {
      while (!stopped && hasPending()) {
        inFlight = pending; pending = {};
        storePending();
        try {
          const row = await deps.save(userId, inFlight);
          inFlight = null; storePending();
          take(row);
        } catch (cause) {
          pending = { ...inFlight, ...pending }; inFlight = null; storePending();
          warn('Could not save the preferences to the account; kept on this device and tried again later.', cause);
          break;
        }
      }
    })().finally(() => { flushing = null; });
    return flushing;
  }

  function push(patch: AccountPreferencesPatch) {
    if (stopped) return;
    const clean = cleanPatch(patch);
    if (Object.keys(clean).length === 0) return;
    pending = { ...pending, ...clean };
    storePending();
    void flush();
  }

  function refresh(): Promise<void> {
    if (stopped) return Promise.resolve();
    if (!loaded) return start();
    if (!refreshing) {
      refreshing = (async () => {
        await flush();
        try { take(await deps.load(userId)); } catch (cause) { warn('Could not refresh the account preferences.', cause); }
      })().finally(() => { refreshing = null; });
    }
    return refreshing;
  }

  return { userId, start, push, refresh, stop: () => { stopped = true; } };
}

function safeLocalStorage(): Storage | null {
  try { return typeof localStorage === 'undefined' ? null : localStorage; } catch { return null; }
}

// ---------------------------------------------------------------- the one sync of this page

type Listener = (patch: AccountPreferencesPatch, userId: string) => void;
let active: AccountPreferencesSync | null = null;
const listeners = new Set<Listener>();

/** The sync for the signed-in account, or null (signed out, the example): then changes stay on this device. */
export function setActiveAccountSync(sync: AccountPreferencesSync | null) { active = sync; }
export function activeAccountSync() { return active; }

/** Called by the app after a change it has already kept locally. Does nothing without an active account. */
export function pushAccountPreferences(patch: AccountPreferencesPatch) { active?.push(patch); }

/** The providers listen here to put account values on screen. */
export function subscribeAccountPreferences(listener: Listener): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
export function emitAccountPreferences(patch: AccountPreferencesPatch, userId: string) {
  listeners.forEach((listener) => listener(patch, userId));
}
