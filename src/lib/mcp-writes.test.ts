// xpeed-mcp changes: every value the MCP writes must pass the same rules the app and the database use.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  BODY_TYPES, COLORS, CURRENCIES, EMPTY_CARE, KM_PER_MILE as MCP_KM_PER_MILE, LANGUAGES as MCP_LANGUAGES, MAINTENANCE_TYPES, MODES as MCP_MODES,
  US_GALLON as MCP_US_GALLON, careChange, fuelPriceEntry, maintenanceFields, preferencesChange, problemChange, shapeCare, shapeFuelEntry,
  toKm, tripName, validCare as mcpValidCare, vehicleUpdate,
} from '../../supabase/functions/xpeed-mcp/writes';
import { validateFuelEntry } from './fuel-ledger';
import { US_GALLON } from './fuel-units';
import { EMPTY_VEHICLE_CARE, KM_PER_MILE, validCare } from './vehicle-care';
import { LANGUAGES } from './languages';
import { MODES } from './modes';

const migration = (name: string) => readFileSync(resolve(__dirname, '../../supabase/migrations', name), 'utf8');
const quoted = (sql: string) => [...sql.matchAll(/'([^']+)'/g)].map((m) => m[1]);
const now = Date.parse('2026-12-28T15:00:00Z');

describe('the MCP uses the app and database lists', () => {
  it('has the same conversions', () => {
    expect(MCP_KM_PER_MILE).toBe(KM_PER_MILE);
    expect(MCP_US_GALLON).toBe(US_GALLON);
  });
  it('has the same service types, body types and colours as the database checks', () => {
    const maint = migration('20260517140000_maintenance_log.sql');
    expect(quoted(maint.slice(maint.indexOf('event_type'), maint.indexOf('performed_at')))).toEqual([...MAINTENANCE_TYPES]);
    const look = migration('20261029100000_car_look.sql');
    const check = (name: string) => quoted(look.slice(look.indexOf(`ADD CONSTRAINT car_profiles_${name}_check`)).split(';')[0]);
    expect(check('body_type')).toEqual([...BODY_TYPES]);
    expect(check('color')).toEqual([...COLORS]);
  });
  it('has the same languages and modes as the app', () => {
    expect([...MCP_LANGUAGES]).toEqual(LANGUAGES.map((l) => l.code));
    expect([...MCP_MODES]).toEqual([...MODES]);
  });
});

describe('set_fuel_price', () => {
  it('saves $3.00 a gallon as a manual price the app accepts', () => {
    const entry = fuelPriceEntry({ price: 3, per: 'US gal', currency: 'USD' }, null);
    expect(entry.ok).toBe(true);
    if (!entry.ok) return;
    expect(validateFuelEntry(entry.value)).toBe(true);
    expect(entry.value).toMatchObject({ kind: 'reference', source: 'manual', currency: 'USD', totalPaid: null, litres: 0 });
    expect(shapeFuelEntry({ ...entry.value, id: 'x' })).toMatchObject({ price_per_us_gallon: 3, price_per_litre: 0.793 });
  });
  it("uses the owner's volume unit and currency when not told", () => {
    const entry = fuelPriceEntry({ price: 6.2 }, { volume_unit: 'L', currency: 'BRL' }, now);
    expect(entry.ok && entry.value).toMatchObject({ pricePerLitre: 6.2, currency: 'BRL' });
    expect(fuelPriceEntry({ price: 3 }, { volume_unit: 'US gal' }, now)).toMatchObject({ ok: true, value: { pricePerLitre: 3 / US_GALLON } });
  });
  it('refuses nonsense and future dates', () => {
    expect(fuelPriceEntry({ price: 0 }, null, now).ok).toBe(false);
    expect(fuelPriceEntry({ price: 3, currency: 'GBP' }, null, now).ok).toBe(false);
    expect(fuelPriceEntry({ price: 3, at: '2027-06-01T00:00:00Z' }, null, now).ok).toBe(false);
  });
});

describe('add_maintenance and update_maintenance', () => {
  it('logs a mechanic visit in miles and dollars', () => {
    const row = maintenanceFields({ event_type: 'other', performed_at: '2026-12-28', odometer: 150000, odometer_unit: 'mi', cost: 200, shop: " Joe's ", notes: 'Cylinder 1 coil' }, null, true, now);
    expect(row).toEqual({ ok: true, value: { event_type: 'other', performed_at: '2026-12-28', odometer_km: 241402, cost: 200, currency: 'USD', shop: "Joe's", notes: 'Cylinder 1 coil' } });
  });
  it("defaults the date to the owner's today and leaves currency empty without a cost", () => {
    const row = maintenanceFields({ event_type: 'spark_plugs' }, { timezone: 'America/New_York' }, true, now);
    expect(row).toEqual({ ok: true, value: { event_type: 'spark_plugs', performed_at: '2026-12-28', currency: null } });
  });
  it('refuses unknown types, future dates and an empty correction', () => {
    expect(maintenanceFields({ event_type: 'coil' }, null, true, now).ok).toBe(false);
    expect(maintenanceFields({ event_type: 'other', performed_at: '2027-01-05' }, null, true, now).ok).toBe(false);
    expect(maintenanceFields({}, null, false, now).ok).toBe(false);
    expect(maintenanceFields({ cost: null }, null, false, now)).toEqual({ ok: true, value: { cost: null, currency: null } });
  });
});

describe('update_problem', () => {
  it('resolves, ignores and reopens like the Problems page', () => {
    const at = new Date(now);
    expect(problemChange('resolve', 'Coil replaced', at)).toEqual({ ok: true, value: { status: 'resolved', resolved_at: at.toISOString(), resolved_note: 'Coil replaced' } });
    expect(problemChange('ignore', undefined)).toEqual({ ok: true, value: { status: 'ignored' } });
    expect(problemChange('reopen', undefined)).toEqual({ ok: true, value: { status: 'active', resolved_at: null, resolved_note: null } });
    expect(problemChange('delete', undefined).ok).toBe(false);
  });
});

describe('update_vehicle_care', () => {
  it('starts from the same empty plan and passes the app rules', () => {
    expect(EMPTY_CARE).toEqual(EMPTY_VEHICLE_CARE);
    const next = careChange(EMPTY_CARE, { odometer: 150000, distance_unit: 'mi', oil_due_odometer: 155000, warn_before_days: 30 }, null, new Date(now));
    expect(next.ok).toBe(true);
    if (!next.ok) return;
    expect(validCare(next.value)).toBe(true);
    expect(mcpValidCare(next.value)).toBe(true);
    expect(next.value).toMatchObject({ odometerKm: 241402, oilDueKm: 249448, warnBeforeDays: 30, odometerAt: new Date(now).toISOString(), oilPlanAt: new Date(now).toISOString() });
    expect(shapeCare(next.value, { distance_unit: 'mi' })).toMatchObject({ distance_unit: 'mi', odometer: 150000, oil_due_odometer: 155000 });
  });
  it('keeps the plan date when only the odometer changes', () => {
    const before = { ...EMPTY_CARE, oilDueKm: 1000, oilPlanAt: '2026-01-01T00:00:00.000Z' };
    const next = careChange(before, { odometer: 900 }, null, new Date(now));
    expect(next.ok && next.value.oilPlanAt).toBe('2026-01-01T00:00:00.000Z');
    expect(careChange(before, {}, null).ok).toBe(false);
    expect(careChange(before, { warn_before_days: 400 }, null).ok).toBe(false);
  });
});

describe('update_vehicle, rename_trip and update_preferences', () => {
  it('edits only known car fields within the database checks', () => {
    expect(vehicleUpdate({ name: 'Prius', vin: 'jtdkn3du7a0123456', color: 'silver', year: 2010 })).toEqual({ ok: true, value: { name: 'Prius', vin: 'JTDKN3DU7A0123456', color: 'silver', year: 2010 } });
    expect(vehicleUpdate({ color: 'pink' }).ok).toBe(false);
    expect(vehicleUpdate({ name: '' }).ok).toBe(false);
    expect(vehicleUpdate({ country: null }).ok).toBe(false);
    expect(vehicleUpdate({}).ok).toBe(false);
  });
  it('renames a trip', () => {
    expect(tripName('  Morning commute ')).toEqual({ ok: true, value: 'Morning commute' });
    expect(tripName('').ok).toBe(false);
  });
  it('changes each unit on its own and checks every value', () => {
    expect(preferencesChange({ distance_unit: 'mi' })).toEqual({ ok: true, value: { distance_unit: 'mi' } });
    expect(preferencesChange({ distance_unit: 'mi', volume_unit: 'US gal', consumption_unit: 'MPG', temperature_unit: 'F', timezone: 'America/New_York', language: 'en', modes: ['virtual', 'real', 'real'] }))
      .toEqual({ ok: true, value: { distance_unit: 'mi', volume_unit: 'US gal', consumption_unit: 'MPG', temperature_unit: 'F', timezone: 'America/New_York', language: 'en', modes: ['real', 'virtual'] } });
    expect(preferencesChange({ distance_unit: 'miles' }).ok).toBe(false);
    expect(preferencesChange({ timezone: 'Mars/Base' }).ok).toBe(false);
    expect(preferencesChange({ modes: [] }).ok).toBe(false);
    expect(preferencesChange({ currency: CURRENCIES[0] }).ok).toBe(true);
  });
  it('rounds distances to whole km and refuses negatives', () => {
    expect(toKm(10, 'mi')).toEqual({ ok: true, value: 16 });
    expect(toKm(-1, 'km').ok).toBe(false);
  });
});
