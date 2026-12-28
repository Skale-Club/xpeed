import { describe, expect, it, vi } from 'vitest';
import type { AccountPreferencesPatch, UserPreferencesRow } from './account-preferences';
import { patchToRow } from './account-preferences';
import { createAccountPreferencesSync, PENDING_KEY, type AccountPreferencesSyncDeps } from './account-preferences-sync';

type Local = Required<AccountPreferencesPatch>;
const LOCAL: Local = {
  distanceUnit: 'km', volumeUnit: 'L', consumptionUnit: 'km/L', currency: 'USD', temperatureUnit: 'C',
  timezone: 'UTC', advancedTools: false, language: 'en', modes: ['real'],
};
const row = (patch: AccountPreferencesPatch, at: string): UserPreferencesRow => ({
  distance_unit: null, volume_unit: null, consumption_unit: null, currency: null, temperature_unit: null,
  timezone: null, language: null, advanced_tools: null, modes: null, ...patchToRow('u1', patch), updated_at: at,
} as UserPreferencesRow);
const T = (second: number) => `2026-12-28T12:00:${String(second).padStart(2, '0')}Z`;

function deferred<V>() {
  let resolve!: (value: V) => void, reject!: (cause: unknown) => void;
  const promise = new Promise<V>((ok, fail) => { resolve = ok; reject = fail; });
  return { promise, resolve, reject };
}

function setup(overrides: Partial<AccountPreferencesSyncDeps> = {}) {
  const local: Local = { ...LOCAL };
  const store = new Map<string, string>();
  const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); }, removeItem: (k: string) => { store.delete(k); } };
  const apply = vi.fn((patch: AccountPreferencesPatch) => Object.assign(local, patch));
  const warn = vi.fn();
  const deps: AccountPreferencesSyncDeps = {
    userId: 'u1',
    load: vi.fn(async () => null),
    save: vi.fn(async (_id: string, patch: AccountPreferencesPatch) => row(patch, T(1))),
    readLocal: () => ({ ...local }),
    apply, storage, warn, ...overrides,
  };
  return { sync: createAccountPreferencesSync(deps), deps, local, apply, warn, store };
}

describe('account preference sync', () => {
  it('applies the values the account has chosen, and leaves the others as they are here', async () => {
    const { sync, local, apply, deps } = setup({ load: vi.fn(async () => row({ currency: 'EUR', distanceUnit: 'mi', language: 'pt-BR', modes: ['real'] }, T(5))) });
    await sync.start();
    expect(apply).toHaveBeenCalledTimes(1);
    expect(apply).toHaveBeenCalledWith({ currency: 'EUR', distanceUnit: 'mi', language: 'pt-BR' }); // modes already equal
    expect(local).toMatchObject({ currency: 'EUR', distanceUnit: 'mi', language: 'pt-BR', temperatureUnit: 'C' });
    expect(deps.save).not.toHaveBeenCalled();
  });

  it('seeds the account from this device when it has no row yet', async () => {
    const { sync, deps, apply } = setup();
    await sync.start();
    expect(deps.save).toHaveBeenCalledWith('u1', LOCAL, { seed: true });
    expect(apply).not.toHaveBeenCalled();
  });

  it('takes the row of the device that seeded first', async () => {
    const load = vi.fn().mockResolvedValueOnce(null).mockResolvedValueOnce(row({ currency: 'BRL' }, T(3)));
    const { sync, local } = setup({ load, save: vi.fn(async () => null) });
    await sync.start();
    expect(local.currency).toBe('BRL');
  });

  it('saves a change in the background with only what changed', async () => {
    const { sync, deps } = setup({ load: vi.fn(async () => row({ currency: 'USD' }, T(1))) });
    await sync.start();
    sync.push({ temperatureUnit: 'F' });
    await vi.waitFor(() => expect(deps.save).toHaveBeenCalledWith('u1', { temperatureUnit: 'F' }));
  });

  it('keeps the local value when the account save fails, and tries again on the next refresh', async () => {
    const save = vi.fn().mockRejectedValueOnce(new Error('offline')).mockImplementation(async (_id, patch) => row(patch, T(9)));
    const load = vi.fn(async () => row({ currency: 'USD' }, T(1)));
    const { sync, local, warn, apply, store } = setup({ load, save });
    await sync.start();
    local.currency = 'EUR'; // the provider kept it locally
    sync.push({ currency: 'EUR' });
    await vi.waitFor(() => expect(warn).toHaveBeenCalled());
    expect(local.currency).toBe('EUR');
    expect(JSON.parse(store.get(`${PENDING_KEY}:u1`) ?? '{}')).toEqual({ currency: 'EUR' });
    // The refresh reads the old row (USD, T1) but must not undo the unsaved change: it saves it first.
    await sync.refresh();
    expect(save).toHaveBeenLastCalledWith('u1', { currency: 'EUR' });
    expect(apply).not.toHaveBeenCalled();
    expect(local.currency).toBe('EUR');
    expect(store.has(`${PENDING_KEY}:u1`)).toBe(false);
  });

  it('ignores a row older than one already seen', async () => {
    const load = vi.fn().mockResolvedValueOnce(row({ currency: 'EUR' }, T(10))).mockResolvedValueOnce(row({ currency: 'BRL' }, T(4)));
    const { sync, local } = setup({ load });
    await sync.start();
    expect(local.currency).toBe('EUR');
    await sync.refresh();
    expect(local.currency).toBe('EUR');
  });

  it('takes a newer server row once the change has been saved', async () => {
    const saving = deferred<UserPreferencesRow | null>();
    const reading = deferred<UserPreferencesRow | null>();
    const load = vi.fn().mockResolvedValueOnce(row({}, T(1))).mockReturnValueOnce(reading.promise);
    const save = vi.fn().mockReturnValueOnce(saving.promise);
    const { sync, local } = setup({ load, save });
    await sync.start();
    local.distanceUnit = 'mi';
    sync.push({ distanceUnit: 'mi' });
    const refreshed = sync.refresh(); // waits for the save, then reads
    // The MCP server changed the currency meanwhile; the row still says km for the distance.
    saving.resolve(row({ distanceUnit: 'mi' }, T(5)));
    reading.resolve(row({ distanceUnit: 'km', currency: 'BRL' }, T(7)));
    await refreshed;
    expect(local).toMatchObject({ distanceUnit: 'km', currency: 'BRL' }); // a newer server row wins once nothing is pending
  });

  it('keeps a change made while an older read is on its way', async () => {
    const reading = deferred<UserPreferencesRow | null>();
    const saving = deferred<UserPreferencesRow | null>();
    const load = vi.fn().mockResolvedValueOnce(row({}, T(1))).mockReturnValueOnce(reading.promise);
    const save = vi.fn().mockReturnValueOnce(saving.promise);
    const { sync, local } = setup({ load, save });
    await sync.start();
    const refreshed = sync.refresh(); // read starts (row still USD at T2)
    local.currency = 'EUR';
    sync.push({ currency: 'EUR' }); // save in flight
    reading.resolve(row({ currency: 'USD', temperatureUnit: 'F' }, T(2)));
    await refreshed;
    expect(local).toMatchObject({ currency: 'EUR', temperatureUnit: 'F' }); // the in-flight key is left alone
    saving.resolve(row({ currency: 'EUR', temperatureUnit: 'F' }, T(3)));
    await vi.waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    expect(local.currency).toBe('EUR');
  });

  it('writes nothing before the account has been read, and keeps the change for later', async () => {
    const load = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(row({ currency: 'USD', language: 'es-ES' }, T(2)));
    const save = vi.fn(async (_id: string, patch: AccountPreferencesPatch) => row(patch, T(3)));
    const { sync, local } = setup({ load, save });
    await sync.start();
    local.currency = 'BRL';
    sync.push({ currency: 'BRL' });
    expect(save).not.toHaveBeenCalled();
    await sync.refresh(); // reads now, keeps BRL, takes the language, then saves BRL
    expect(local).toMatchObject({ currency: 'BRL', language: 'es-ES' });
    expect(save).toHaveBeenCalledWith('u1', { currency: 'BRL' });
  });

  it('saves a change left unsaved by an earlier visit', async () => {
    const { store } = setup();
    store.set(`${PENDING_KEY}:u1`, JSON.stringify({ advancedTools: true }));
    const save = vi.fn(async (_id: string, patch: AccountPreferencesPatch) => row(patch, T(3)));
    const local: Local = { ...LOCAL, advancedTools: true };
    const sync = createAccountPreferencesSync({
      userId: 'u1', load: async () => row({ advancedTools: false }, T(1)), save, readLocal: () => local, apply: (p) => Object.assign(local, p),
      storage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => { store.set(k, v); }, removeItem: (k) => { store.delete(k); } },
    });
    await sync.start();
    expect(local.advancedTools).toBe(true);
    expect(save).toHaveBeenCalledWith('u1', { advancedTools: true });
  });

  it('does nothing after it is stopped', async () => {
    const reading = deferred<UserPreferencesRow | null>();
    const { sync, apply, deps } = setup({ load: vi.fn(() => reading.promise) });
    const started = sync.start();
    sync.stop();
    reading.resolve(row({ currency: 'EUR' }, T(1)));
    await started;
    sync.push({ currency: 'BRL' });
    expect(apply).not.toHaveBeenCalled();
    expect(deps.save).not.toHaveBeenCalled();
  });
});
