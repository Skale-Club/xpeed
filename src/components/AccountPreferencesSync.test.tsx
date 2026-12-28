import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import i18n from '@/lib/i18n';
import { SettingsProvider, useSettings } from '@/contexts/SettingsContext';
import { enterDemo, leaveDemo } from '@/lib/sim/demo/mode';
import { activeAccountSync } from '@/lib/account-preferences-sync';
import { ACCOUNT_REFRESH_MS, AccountPreferencesSync } from './AccountPreferencesSync';

const auth = vi.hoisted(() => ({ user: null as { id: string } | null }));
const account = vi.hoisted(() => ({ load: vi.fn(), save: vi.fn() }));
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ user: auth.user }) }));
vi.mock('@/lib/account-preferences', async (original) => ({
  ...(await original<typeof import('@/lib/account-preferences')>()),
  loadAccountPreferences: account.load,
  saveAccountPreferences: account.save,
}));

const row = (values: Record<string, unknown>, at: string) => ({
  user_id: 'u1', distance_unit: null, volume_unit: null, consumption_unit: null, currency: null, temperature_unit: null,
  timezone: null, language: null, advanced_tools: null, modes: null, updated_at: at, ...values,
});

function Shown() {
  const { currency } = useSettings();
  return <p data-testid="currency">{currency}</p>;
}
const renderSync = () => render(<SettingsProvider><AccountPreferencesSync /><Shown /></SettingsProvider>);
const setVisibility = (state: DocumentVisibilityState) => Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });

beforeEach(async () => {
  localStorage.clear();
  sessionStorage.clear();
  leaveDemo();
  setVisibility('visible');
  auth.user = { id: 'u1' };
  account.load.mockReset().mockResolvedValue(null);
  account.save.mockReset().mockResolvedValue(row({}, '2026-12-28T12:00:01Z'));
  await i18n.changeLanguage('en');
});
afterEach(() => { cleanup(); vi.useRealTimers(); leaveDemo(); });

describe('AccountPreferencesSync', () => {
  it('puts the account values on screen after sign-in, language included', async () => {
    account.load.mockResolvedValue(row({ currency: 'BRL', language: 'pt-BR' }, '2026-12-28T12:00:05Z'));
    renderSync();
    expect(await screen.findByText('BRL')).toBeInTheDocument();
    await vi.waitFor(() => expect(i18n.resolvedLanguage).toBe('pt-BR'));
    expect(account.save).not.toHaveBeenCalled(); // applying the account's language does not send it back
  });

  it('creates the account row from this device when there is none', async () => {
    localStorage.setItem('xpeed.preferences.v1', JSON.stringify({ currency: 'EUR', distanceUnit: 'mi' }));
    renderSync();
    await vi.waitFor(() => expect(account.save).toHaveBeenCalledWith('u1', expect.objectContaining({ currency: 'EUR', distanceUnit: 'mi', language: 'en', modes: ['real'] }), { seed: true }));
  });

  it('sends a language picked in the app to the account', async () => {
    account.load.mockResolvedValue(row({ language: 'en' }, '2026-12-28T12:00:05Z'));
    renderSync();
    await vi.waitFor(() => expect(account.load).toHaveBeenCalled());
    await act(async () => { await i18n.changeLanguage('es-ES'); });
    await vi.waitFor(() => expect(account.save).toHaveBeenCalledWith('u1', { language: 'es-ES' }));
  });

  it('reads the account again when the page comes back, and every minute while it is shown', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
    account.load.mockResolvedValue(row({ currency: 'USD' }, '2026-12-28T12:00:05Z'));
    renderSync();
    await vi.waitFor(() => expect(account.load).toHaveBeenCalledTimes(1));

    account.load.mockResolvedValue(row({ currency: 'EUR' }, '2026-12-28T12:00:30Z'));
    act(() => { document.dispatchEvent(new Event('visibilitychange')); });
    expect(await screen.findByText('EUR')).toBeInTheDocument();

    account.load.mockResolvedValue(row({ currency: 'BRL' }, '2026-12-28T12:01:30Z'));
    await act(async () => { vi.advanceTimersByTime(ACCOUNT_REFRESH_MS); });
    expect(await screen.findByText('BRL')).toBeInTheDocument();

    setVisibility('hidden');
    const reads = account.load.mock.calls.length;
    await act(async () => { vi.advanceTimersByTime(ACCOUNT_REFRESH_MS); });
    expect(account.load).toHaveBeenCalledTimes(reads); // hidden: no reads
  });

  it('stays on this device when signed out or in the example', async () => {
    auth.user = null;
    const { unmount } = renderSync();
    expect(activeAccountSync()).toBeNull();
    unmount();
    auth.user = { id: 'u1' };
    enterDemo();
    renderSync();
    await act(async () => {});
    expect(activeAccountSync()).toBeNull();
    expect(account.load).not.toHaveBeenCalled();
  });
});
