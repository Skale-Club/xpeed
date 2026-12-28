// Keeps the display choices of the signed-in account and this device in step (src/lib/account-preferences-sync.ts).
// Renders nothing. It sits inside AuthProvider, SettingsProvider and ModesProvider.
//
// - Signed in (and not in the Virtual example): reads the account once, then again when the page comes back
//   (visibilitychange, focus) and every minute while it is shown.
// - Signed out, or in the example: nothing goes to the account; the choices stay on this device as before.
import { useEffect, useRef } from 'react';
import { useAuth } from '@/contexts/AuthContext';
import { useSettings } from '@/contexts/SettingsContext';
import i18n from '@/lib/i18n';
import { currentLanguage } from '@/lib/languages';
import { readModes } from '@/lib/modes';
import { useDemoMode } from '@/lib/sim/demo/mode';
import { loadAccountPreferences, saveAccountPreferences, type AccountPreferencesPatch } from '@/lib/account-preferences';
import {
  createAccountPreferencesSync, emitAccountPreferences, setActiveAccountSync, activeAccountSync,
} from '@/lib/account-preferences-sync';
import type { Preferences } from '@/lib/preferences';

/** How often the account is read again while the page is shown. */
export const ACCOUNT_REFRESH_MS = 60_000;
/** A focus right after a visibility change (both fire on return) reads the account once. */
const RETURN_GAP_MS = 2_000;

export function AccountPreferencesSync() {
  const { user } = useAuth();
  const userId = user?.id ?? null;
  const demo = useDemoMode();
  const settings = useSettings();
  const local = useRef<Preferences>(settings);
  useEffect(() => { local.current = settings; });

  useEffect(() => {
    if (!userId || demo) return;
    let applyingLanguage = 0;
    const sync = createAccountPreferencesSync({
      userId,
      load: loadAccountPreferences,
      save: saveAccountPreferences,
      readLocal: () => {
        const { distanceUnit, volumeUnit, consumptionUnit, currency, temperatureUnit, timezone, advancedTools } = local.current;
        return {
          distanceUnit, volumeUnit, consumptionUnit, currency, temperatureUnit, timezone, advancedTools,
          language: currentLanguage(i18n.resolvedLanguage ?? i18n.language).code,
          modes: readModes(userId),
        };
      },
      apply: (patch: AccountPreferencesPatch) => {
        // The providers (and an open Settings page) take their part; the language is i18n's.
        emitAccountPreferences(patch, userId);
        const { language } = patch;
        if (language) {
          applyingLanguage++;
          void i18n.changeLanguage(language).catch(() => undefined).finally(() => { applyingLanguage--; });
        }
      },
    });
    setActiveAccountSync(sync);

    // A language picked anywhere in the app (Settings, the menu, a legal page) goes to the account.
    const onLanguage = (lng: string) => {
      if (applyingLanguage > 0) return;
      sync.push({ language: currentLanguage(lng).code });
    };
    i18n.on('languageChanged', onLanguage);

    let lastReturn = 0;
    const comeBack = () => {
      if (document.visibilityState !== 'visible') return;
      const now = Date.now();
      if (now - lastReturn < RETURN_GAP_MS) return;
      lastReturn = now;
      void sync.refresh();
    };
    const tick = () => { if (document.visibilityState === 'visible') void sync.refresh(); };
    document.addEventListener('visibilitychange', comeBack);
    window.addEventListener('focus', comeBack);
    const timer = window.setInterval(tick, ACCOUNT_REFRESH_MS);
    void sync.start();

    return () => {
      sync.stop();
      if (activeAccountSync() === sync) setActiveAccountSync(null);
      i18n.off('languageChanged', onLanguage);
      document.removeEventListener('visibilitychange', comeBack);
      window.removeEventListener('focus', comeBack);
      window.clearInterval(timer);
    };
  }, [userId, demo]);

  return null;
}
