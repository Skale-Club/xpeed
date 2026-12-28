// The person's display choices on their account (public.user_preferences), so every device, the
// server and the MCP server read and change the same values. The browser keeps its own copy in
// localStorage (preferences.ts, i18n's `app_language`, modes.ts) and this module moves values
// between that copy and the account row. NULL in a column means "not chosen yet".
import type { SupabaseClient } from '@supabase/supabase-js';
import { supabase } from '@/integrations/supabase/client';
import { LANGUAGES } from '@/lib/languages';
import { MODES, type Mode } from '@/lib/modes';
import type { Preferences } from '@/lib/preferences';

export type AccountLanguage = (typeof LANGUAGES)[number]['code'];

/** Every choice kept on the account, flat. A missing key is "not part of this change" or "not chosen yet". */
export type AccountPreferencesPatch = Partial<Preferences> & { language?: AccountLanguage; modes?: Mode[] };
export type AccountPreferenceKey = keyof AccountPreferencesPatch;

/** The row as stored (supabase/migrations/20261228120000_user_preferences.sql). */
export interface UserPreferencesRow {
  user_id: string;
  distance_unit: Preferences['distanceUnit'] | null;
  volume_unit: Preferences['volumeUnit'] | null;
  consumption_unit: Preferences['consumptionUnit'] | null;
  currency: Preferences['currency'] | null;
  temperature_unit: Preferences['temperatureUnit'] | null;
  timezone: string | null;
  language: AccountLanguage | null;
  advanced_tools: boolean | null;
  modes: string[] | null;
  updated_at: string;
}

export const USER_PREFERENCES_TABLE = 'user_preferences';
const COLUMNS = 'user_id,distance_unit,volume_unit,consumption_unit,currency,temperature_unit,timezone,language,advanced_tools,modes,updated_at';

const ALLOWED = {
  distanceUnit: ['km', 'mi'],
  volumeUnit: ['L', 'US gal'],
  consumptionUnit: ['MPG', 'km/L', 'L/100km'],
  currency: ['USD', 'EUR', 'BRL'],
  temperatureUnit: ['C', 'F'],
  language: LANGUAGES.map((l) => l.code) as string[],
} as const satisfies Partial<Record<AccountPreferenceKey, readonly string[]>>;

/** Which column holds each choice. */
export const COLUMN_OF: Record<AccountPreferenceKey, Exclude<keyof UserPreferencesRow, 'user_id' | 'updated_at'>> = {
  distanceUnit: 'distance_unit', volumeUnit: 'volume_unit', consumptionUnit: 'consumption_unit', currency: 'currency',
  temperatureUnit: 'temperature_unit', timezone: 'timezone', language: 'language', advancedTools: 'advanced_tools', modes: 'modes',
};

const oneOf = (list: readonly string[], value: unknown): boolean => typeof value === 'string' && list.includes(value);

export function validTimezone(value: unknown): value is string {
  if (typeof value !== 'string' || value.length < 1 || value.length > 64) return false;
  try { new Intl.DateTimeFormat('en', { timeZone: value }).format(); return true; } catch { return false; }
}

/** Modes as the account keeps them: known ones only, Real first, nothing repeated; null when none is left. */
function accountModes(value: unknown): Mode[] | null {
  if (!Array.isArray(value)) return null;
  const picked = MODES.filter((mode) => value.includes(mode));
  return picked.length > 0 ? picked : null;
}

/** The choices a row holds. Columns that are NULL (not chosen yet) or hold a value this app does not know are left out. */
export function rowToPatch(row: Partial<UserPreferencesRow> | null | undefined): AccountPreferencesPatch {
  const patch: AccountPreferencesPatch = {};
  if (!row) return patch;
  if (oneOf(ALLOWED.distanceUnit, row.distance_unit)) patch.distanceUnit = row.distance_unit as Preferences['distanceUnit'];
  if (oneOf(ALLOWED.volumeUnit, row.volume_unit)) patch.volumeUnit = row.volume_unit as Preferences['volumeUnit'];
  if (oneOf(ALLOWED.consumptionUnit, row.consumption_unit)) patch.consumptionUnit = row.consumption_unit as Preferences['consumptionUnit'];
  if (oneOf(ALLOWED.currency, row.currency)) patch.currency = row.currency as Preferences['currency'];
  if (oneOf(ALLOWED.temperatureUnit, row.temperature_unit)) patch.temperatureUnit = row.temperature_unit as Preferences['temperatureUnit'];
  if (validTimezone(row.timezone)) patch.timezone = row.timezone;
  if (oneOf(ALLOWED.language, row.language)) patch.language = row.language as AccountLanguage;
  if (typeof row.advanced_tools === 'boolean') patch.advancedTools = row.advanced_tools;
  const modes = accountModes(row.modes);
  if (modes) patch.modes = modes;
  return patch;
}

/** The columns to write for a change: only the choices in it, and only valid values. */
export function patchToRow(userId: string, patch: AccountPreferencesPatch): Partial<UserPreferencesRow> & { user_id: string } {
  const row: Partial<UserPreferencesRow> & { user_id: string } = { user_id: userId };
  const clean = rowToPatch({
    distance_unit: patch.distanceUnit, volume_unit: patch.volumeUnit, consumption_unit: patch.consumptionUnit,
    currency: patch.currency, temperature_unit: patch.temperatureUnit, timezone: patch.timezone,
    language: patch.language, advanced_tools: patch.advancedTools, modes: patch.modes,
  });
  for (const [key, value] of Object.entries(clean) as [AccountPreferenceKey, unknown][]) {
    (row as Record<string, unknown>)[COLUMN_OF[key]] = Array.isArray(value) ? [...value] : value;
  }
  return row;
}

/** Only the valid choices of a change (drops unknown keys and bad values). */
export const cleanPatch = (patch: AccountPreferencesPatch): AccountPreferencesPatch => rowToPatch(patchToRow('', patch));

// user_preferences is not in the generated database types: the same untyped cast as vehicle_issues.
const db = () => supabase as unknown as SupabaseClient;

/** The account's row, or null when the account has none yet. Throws when the account cannot be read. */
export async function loadAccountPreferences(userId: string): Promise<UserPreferencesRow | null> {
  const { data, error } = await db().from(USER_PREFERENCES_TABLE).select(COLUMNS).eq('user_id', userId).maybeSingle();
  if (error) throw error;
  return (data as UserPreferencesRow | null) ?? null;
}

/**
 * Writes the choices in `patch` to the account and returns the row as saved. Other columns keep what
 * they hold (another device or the MCP server may have changed them). With `seed`, the row is created
 * only when there is none yet, and null comes back when one already existed.
 */
export async function saveAccountPreferences(
  userId: string, patch: AccountPreferencesPatch, options: { seed?: boolean } = {},
): Promise<UserPreferencesRow | null> {
  const { data, error } = await db().from(USER_PREFERENCES_TABLE)
    .upsert(patchToRow(userId, patch), { onConflict: 'user_id', ignoreDuplicates: options.seed === true })
    .select(COLUMNS).maybeSingle();
  if (error) throw error;
  return (data as UserPreferencesRow | null) ?? null;
}
