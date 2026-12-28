import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { SettingsProvider, useSettings } from './SettingsContext';

afterEach(() => { cleanup(); vi.restoreAllMocks(); localStorage.clear(); });

it('validates stored units and timezones before exposing them', () => {
  localStorage.setItem('settings_distanceUnit', 'yards');
  localStorage.setItem('settings_timezone', 'invalid/zone');
  const { result } = renderHook(useSettings, { wrapper: SettingsProvider });
  expect(result.current.distanceUnit).toBe('km');
  expect(() => new Intl.DateTimeFormat('en', { timeZone: result.current.timezone })).not.toThrow();
  act(() => result.current.setTimezone('invalid/zone'));
  expect(result.current.timezone).not.toBe('invalid/zone');
});

it('keeps preferences working when browser storage is blocked', () => {
  vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked'); });
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('full'); });
  const { result } = renderHook(useSettings, { wrapper: SettingsProvider });
  act(() => {
    result.current.setDistanceUnit('mi');
    result.current.setTimezone('UTC');
    result.current.setAdvancedTools(true);
  });
  expect(result.current).toMatchObject({ distanceUnit: 'mi', timezone: 'UTC', advancedTools: true });
});

it('sends only the changed choice to the account, and takes account values without sending them back', async () => {
  const sync = await import('@/lib/account-preferences-sync');
  const push = vi.fn();
  sync.setActiveAccountSync({ userId: 'u1', push, start: async () => {}, refresh: async () => {}, stop: () => {} });
  try {
    const { result } = renderHook(useSettings, { wrapper: SettingsProvider });
    act(() => result.current.setCurrency('EUR'));
    expect(push).toHaveBeenLastCalledWith({ currency: 'EUR' });
    act(() => result.current.savePreferences({ ...result.current, temperatureUnit: 'F' }));
    expect(push).toHaveBeenLastCalledWith({ temperatureUnit: 'F' });
    push.mockClear();
    act(() => sync.emitAccountPreferences({ distanceUnit: 'mi', language: 'pt-BR', modes: ['real'] }, 'u1'));
    expect(result.current.distanceUnit).toBe('mi');
    expect(JSON.parse(localStorage.getItem('xpeed.preferences.v1') ?? '{}').distanceUnit).toBe('mi');
    expect(push).not.toHaveBeenCalled();
  } finally { sync.setActiveAccountSync(null); }
});

it('keeps a change local when no account is signed in', () => {
  const { result } = renderHook(useSettings, { wrapper: SettingsProvider });
  act(() => result.current.setCurrency('BRL'));
  expect(result.current.currency).toBe('BRL');
});
