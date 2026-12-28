import { describe, expect, it } from 'vitest';
import { cleanPatch, patchToRow, rowToPatch, type UserPreferencesRow } from './account-preferences';

const full: UserPreferencesRow = {
  user_id: 'u1', distance_unit: 'mi', volume_unit: 'US gal', consumption_unit: 'MPG', currency: 'BRL', temperature_unit: 'F',
  timezone: 'America/Sao_Paulo', language: 'pt-BR', advanced_tools: true, modes: ['virtual', 'real'], updated_at: '2026-12-28T12:00:00Z',
};

describe('account preference mapping', () => {
  it('reads every chosen column of the row', () => {
    expect(rowToPatch(full)).toEqual({
      distanceUnit: 'mi', volumeUnit: 'US gal', consumptionUnit: 'MPG', currency: 'BRL', temperatureUnit: 'F',
      timezone: 'America/Sao_Paulo', language: 'pt-BR', advancedTools: true, modes: ['real', 'virtual'],
    });
  });

  it('leaves out what is not chosen yet (NULL) and values the app does not know', () => {
    expect(rowToPatch({ ...full, distance_unit: null, currency: 'JPY' as never, timezone: 'Not/AZone', language: 'fr' as never,
      advanced_tools: null, modes: ['other'] })).toEqual({ volumeUnit: 'US gal', consumptionUnit: 'MPG', temperatureUnit: 'F' });
    expect(rowToPatch(null)).toEqual({});
    expect(rowToPatch({ advanced_tools: false })).toEqual({ advancedTools: false });
  });

  it('writes only the choices of a change, under their column names', () => {
    expect(patchToRow('u1', { currency: 'EUR' })).toEqual({ user_id: 'u1', currency: 'EUR' });
    expect(patchToRow('u1', { advancedTools: false, modes: ['real'], language: 'es-ES', timezone: 'UTC' }))
      .toEqual({ user_id: 'u1', advanced_tools: false, modes: ['real'], language: 'es-ES', timezone: 'UTC' });
    expect(patchToRow('u1', { distanceUnit: 'km', volumeUnit: 'L', consumptionUnit: 'L/100km', temperatureUnit: 'C' }))
      .toEqual({ user_id: 'u1', distance_unit: 'km', volume_unit: 'L', consumption_unit: 'L/100km', temperature_unit: 'C' });
  });

  it('never writes a value the database would refuse', () => {
    expect(patchToRow('u1', { distanceUnit: 'yards' as never, timezone: 'x'.repeat(65), modes: [] })).toEqual({ user_id: 'u1' });
    expect(cleanPatch({ currency: 'USD', unknown: 1 } as never)).toEqual({ currency: 'USD' });
  });

  it('round-trips a full set of choices', () => {
    expect(rowToPatch({ ...patchToRow('u1', rowToPatch(full)), updated_at: full.updated_at })).toEqual(rowToPatch(full));
  });
});
