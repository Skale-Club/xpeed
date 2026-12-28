import { createContext, type Context, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { PREFERENCES_KEY, readPreferences, persistPreferences, type Preferences } from '@/lib/preferences';
import { pushAccountPreferences, subscribeAccountPreferences } from '@/lib/account-preferences-sync';

const PREFERENCE_KEYS: (keyof Preferences)[] = ['distanceUnit', 'volumeUnit', 'consumptionUnit', 'currency', 'temperatureUnit', 'timezone', 'advancedTools'];
/** The choices that differ between two records: only those go to the account (another device may own the rest). */
function changed(before: Preferences, after: Preferences): Partial<Preferences> {
  const out: Partial<Preferences> = {};
  for (const key of PREFERENCE_KEYS) if (before[key] !== after[key]) (out as Record<string, unknown>)[key] = after[key];
  return out;
}

type SettingsContextType = Preferences & {
  savePreferences: (next: Preferences) => void;
  setVolumeUnit: (unit: Preferences['volumeUnit']) => void;
  setConsumptionUnit: (unit: Preferences['consumptionUnit']) => void;
  setCurrency: (currency: Preferences['currency']) => void;
  setTemperatureUnit: (unit: Preferences['temperatureUnit']) => void;
  setDistanceUnit: (unit: Preferences['distanceUnit']) => void;
  setTimezone: (timezone: string) => void;
  setAdvancedTools: (on: boolean) => void;
};

// Keep the provider identity stable during development hot reloads.
const SettingsContext: Context<SettingsContextType | undefined> =
  import.meta.hot?.data.SettingsContext ?? createContext<SettingsContextType | undefined>(undefined);
if (import.meta.hot) import.meta.hot.data.SettingsContext = SettingsContext;

export function SettingsProvider({ children }: { children: ReactNode }) {
  const [preferences, setPreferences] = useState(readPreferences);
  const current = useRef(preferences);
  useEffect(() => {
    // Freeze the legacy fuel display once, before a later distance change.
    try {
      if (!localStorage.getItem(PREFERENCES_KEY)) localStorage.setItem(PREFERENCES_KEY, JSON.stringify(current.current));
      if (!localStorage.getItem('settings_volumeUnit')) localStorage.setItem('settings_volumeUnit', current.current.volumeUnit);
      if (!localStorage.getItem('settings_consumptionUnit')) localStorage.setItem('settings_consumptionUnit', current.current.consumptionUnit);
    } catch { /* In-memory preferences still work when storage is unavailable. */ }
  }, []);
  // Values from the account (another device, the MCP server): kept locally like a change made here, but not sent back.
  useEffect(() => subscribeAccountPreferences((incoming) => {
    const next: Partial<Preferences> = {};
    for (const key of PREFERENCE_KEYS) if (incoming[key] !== undefined) (next as Record<string, unknown>)[key] = incoming[key];
    if (Object.keys(changed(current.current, {...current.current, ...next})).length === 0) return;
    const updated = {...current.current, ...next};
    try { persistPreferences(updated); } catch { /* Shown from memory when storage is unavailable. */ }
    current.current = updated; setPreferences(updated);
  }), []);
  const savePreferences = (next: Preferences) => {
    persistPreferences(next); // A failed write leaves every in-memory choice unchanged.
    const diff = changed(current.current, next);
    current.current = next;
    setPreferences(next);
    pushAccountPreferences(diff); // In the background; a failed account save keeps the local choice.
  };
  const patch = (next: Partial<Preferences>) => {
    if (next.timezone) {
      try { new Intl.DateTimeFormat('en',{timeZone:next.timezone}); } catch { return; }
    }
    const updated = {...current.current,...next};
    try { persistPreferences(updated); } catch { /* Immediate controls remain usable in memory; explicit Save still reports storage failures. */ }
    const diff = changed(current.current, updated);
    current.current=updated; setPreferences(updated);
    pushAccountPreferences(diff);
  };
  return <SettingsContext.Provider value={{...preferences, savePreferences,
    setVolumeUnit: volumeUnit => patch({volumeUnit}), setConsumptionUnit: consumptionUnit => patch({consumptionUnit}),
    setCurrency: currency => patch({currency}), setTemperatureUnit: temperatureUnit => patch({temperatureUnit}),
    setDistanceUnit: distanceUnit => patch({distanceUnit}), setTimezone: timezone => patch({timezone}),
    setAdvancedTools: advancedTools => patch({advancedTools})}}>{children}</SettingsContext.Provider>;
}
export function useSettings() {
  const context = useContext(SettingsContext);
  if (context === undefined) throw new Error('useSettings must be used within a SettingsProvider');
  return context;
}
