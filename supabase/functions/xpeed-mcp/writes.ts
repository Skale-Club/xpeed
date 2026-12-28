// What the MCP server may change, checked and converted before anything is written. No imports:
// unit-tested from src/ (against the app's own rules) and used unchanged in Deno.
//
// The MCP creates and edits; it never deletes (trips, cars, records and the account are deleted in the
// app only). Distances are stored in km and fuel prices per litre, as the app does; the client may
// speak in miles and US gallons, and when it doesn't say, the owner's own units are used.

export const KM_PER_MILE = 1.609344; // src/lib/vehicle-care.ts
export const US_GALLON = 3.785411784; // src/lib/fuel-units.ts

export const ENGINE_TYPES = ["flex", "petrol", "diesel", "hybrid", "electric"] as const;
export const BODY_TYPES = ["hatch", "sedan", "suv", "pickup", "wagon", "minivan", "coupe"] as const;
export const COLORS = ["white", "silver", "gray", "black", "red", "wine", "blue", "navy", "green", "beige", "brown", "yellow", "orange"] as const;
export const MAINTENANCE_TYPES = [
  "oil_change", "coolant_flush", "brake_pads_front", "brake_pads_rear", "brake_fluid", "transmission_fluid", "air_filter",
  "cabin_filter", "spark_plugs", "battery_12v", "battery_hv", "tires", "tire_rotation", "wheel_alignment", "timing_belt",
  "serpentine_belt", "inspection", "other",
] as const;
export const CURRENCIES = ["USD", "BRL", "EUR"] as const;
export const DISTANCE_UNITS = ["km", "mi"] as const;
export const VOLUME_UNITS = ["L", "US gal"] as const;
export const CONSUMPTION_UNITS = ["MPG", "km/L", "L/100km"] as const;
export const TEMPERATURE_UNITS = ["C", "F"] as const;
export const LANGUAGES = ["en", "pt-BR", "es-ES"] as const;
export const MODES = ["real", "virtual"] as const;
export const PROBLEM_ACTIONS = ["resolve", "ignore", "reopen"] as const;

/** The owner's saved choices (public.user_preferences); any of them may be unset. */
export interface OwnerUnits { distance_unit?: string | null; volume_unit?: string | null; currency?: string | null; timezone?: string | null }

export type Result<T> = { ok: true; value: T } | { ok: false; error: string };
const ok = <T>(value: T): Result<T> => ({ ok: true, value });
const fail = <T>(error: string): Result<T> => ({ ok: false, error });

const has = (args: Record<string, unknown>, key: string) => Object.prototype.hasOwnProperty.call(args, key) && args[key] !== undefined;
const oneOf = <T extends string>(list: readonly T[], value: unknown): value is T => typeof value === "string" && (list as readonly string[]).includes(value);
const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

export function distanceUnit(arg: unknown, owner?: OwnerUnits | null): "km" | "mi" {
  if (oneOf(DISTANCE_UNITS, arg)) return arg;
  return owner?.distance_unit === "mi" ? "mi" : "km";
}
export function volumeUnit(arg: unknown, owner?: OwnerUnits | null): "L" | "US gal" {
  if (oneOf(VOLUME_UNITS, arg)) return arg;
  return owner?.volume_unit === "US gal" ? "US gal" : "L";
}
export function currencyOf(arg: unknown, owner?: OwnerUnits | null): (typeof CURRENCIES)[number] | null {
  if (arg === undefined || arg === null) return oneOf(CURRENCIES, owner?.currency) ? owner!.currency as (typeof CURRENCIES)[number] : "USD";
  return oneOf(CURRENCIES, arg) ? arg : null;
}
/** A reading in km, rounded to whole km, or an error message. */
export function toKm(value: unknown, unit: "km" | "mi"): Result<number> {
  if (!finite(value) || value < 0) return fail("Distance must be a number of 0 or more.");
  const km = Math.round(value * (unit === "mi" ? KM_PER_MILE : 1));
  return km <= 10_000_000 ? ok(km) : fail("Distance is too large.");
}
/** A stored km reading in the owner's unit, whole numbers like the app shows them. */
export const fromKm = (km: number | null | undefined, unit: "km" | "mi") =>
  km == null ? null : Math.round(unit === "mi" ? km / KM_PER_MILE : km);

/** YYYY-MM-DD that is a real date and not after tomorrow (covers every timezone). */
export function validDay(value: unknown, now = Date.now()): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const at = Date.parse(value);
  return Number.isFinite(at) && new Date(at).toISOString().slice(0, 10) === value && at <= now + 86_400_000;
}
/** Today's date in a timezone (falls back to UTC). */
export function today(timezone?: string | null, now = new Date()): string {
  try {
    return new Intl.DateTimeFormat("en-CA", { timeZone: timezone || "UTC", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
  } catch {
    return now.toISOString().slice(0, 10);
  }
}
function text(value: unknown, max: number, label: string, required = false): Result<string | null> {
  if (value === null) return required ? fail(`${label} cannot be empty.`) : ok(null);
  if (typeof value !== "string") return fail(`${label} must be text.`);
  const trimmed = value.trim();
  if (!trimmed) return required ? fail(`${label} cannot be empty.`) : ok(null);
  return trimmed.length <= max ? ok(trimmed) : fail(`${label} is longer than ${max} characters.`);
}

// --- Car profile -----------------------------------------------------------------------------

export function vehicleUpdate(args: Record<string, unknown>): Result<Record<string, unknown>> {
  const update: Record<string, unknown> = {};
  const texts: [string, number, string, boolean][] = [["name", 120, "Name", true], ["notes", 2000, "Notes", false], ["make", 80, "Make", false], ["model", 80, "Model", false], ["trim", 80, "Trim", false]];
  for (const [key, max, label, required] of texts) {
    if (!has(args, key)) continue;
    const value = text(args[key], max, label, required);
    if (!value.ok) return value;
    update[key] = value.value;
  }
  if (has(args, "year")) {
    if (args.year !== null && !(Number.isInteger(args.year) && (args.year as number) >= 1900 && (args.year as number) <= 2100)) return fail("Year must be between 1900 and 2100.");
    update.year = args.year;
  }
  if (has(args, "vin")) {
    if (args.vin === null || args.vin === "") update.vin = null;
    else if (typeof args.vin === "string" && /^[A-HJ-NPR-Z0-9]{17}$/i.test(args.vin.trim())) update.vin = args.vin.trim().toUpperCase();
    else return fail("VIN must have 17 letters and numbers (no I, O or Q).");
  }
  if (has(args, "engine_type")) {
    if (args.engine_type !== null && !oneOf(ENGINE_TYPES, args.engine_type)) return fail(`Engine type must be one of: ${ENGINE_TYPES.join(", ")}.`);
    update.engine_type = args.engine_type;
  }
  if (has(args, "body_type")) {
    if (args.body_type !== null && !oneOf(BODY_TYPES, args.body_type)) return fail(`Body type must be one of: ${BODY_TYPES.join(", ")}.`);
    update.body_type = args.body_type;
  }
  if (has(args, "color")) {
    if (args.color !== null && !oneOf(COLORS, args.color)) return fail(`Color must be one of: ${COLORS.join(", ")}.`);
    update.color = args.color;
  }
  if (has(args, "country")) {
    // NOT NULL in the database: it can be changed, never cleared.
    if (typeof args.country !== "string" || !/^[A-Z]{2}$/i.test(args.country.trim())) return fail("Country must be a two-letter code such as US or BR.");
    update.country = args.country.trim().toUpperCase();
  }
  return Object.keys(update).length ? ok(update) : fail("Nothing to change: pass at least one field.");
}

// --- Maintenance -----------------------------------------------------------------------------

export function maintenanceFields(args: Record<string, unknown>, owner: OwnerUnits | null, creating: boolean, now = Date.now()): Result<Record<string, unknown>> {
  const row: Record<string, unknown> = {};
  if (creating || has(args, "event_type")) {
    if (!oneOf(MAINTENANCE_TYPES, args.event_type)) return fail(`Service type must be one of: ${MAINTENANCE_TYPES.join(", ")}.`);
    row.event_type = args.event_type;
  }
  if (creating || has(args, "performed_at")) {
    const day = args.performed_at ?? (creating ? today(owner?.timezone, new Date(now)) : undefined);
    if (!validDay(day, now)) return fail("Date must be YYYY-MM-DD and not in the future.");
    row.performed_at = day;
  }
  if (has(args, "odometer")) {
    if (args.odometer === null) row.odometer_km = null;
    else {
      const km = toKm(args.odometer, distanceUnit(args.odometer_unit, owner));
      if (!km.ok) return km;
      row.odometer_km = km.value;
    }
  }
  if (has(args, "cost")) {
    if (args.cost === null) { row.cost = null; row.currency = null; }
    else {
      if (!finite(args.cost) || args.cost < 0 || args.cost >= 100_000_000) return fail("Cost must be a number of 0 or more.");
      const currency = currencyOf(args.currency, owner);
      if (!currency) return fail(`Currency must be one of: ${CURRENCIES.join(", ")}.`);
      row.cost = Math.round(args.cost * 100) / 100;
      row.currency = currency;
    }
  } else if (creating) {
    row.currency = null; // as the app: a currency only goes with a cost
  } else if (has(args, "currency")) {
    const currency = currencyOf(args.currency, owner);
    if (!currency) return fail(`Currency must be one of: ${CURRENCIES.join(", ")}.`);
    row.currency = currency;
  }
  for (const [key, max, label] of [["shop", 120, "Shop"], ["notes", 2000, "Notes"]] as const) {
    if (!has(args, key)) continue;
    const value = text(args[key], max, label);
    if (!value.ok) return value;
    row[key] = value.value;
  }
  return creating || Object.keys(row).length ? ok(row) : fail("Nothing to change: pass at least one field.");
}

// --- Problems --------------------------------------------------------------------------------

export function problemChange(action: unknown, note: unknown, now = new Date()): Result<Record<string, unknown>> {
  if (!oneOf(PROBLEM_ACTIONS, action)) return fail(`Action must be one of: ${PROBLEM_ACTIONS.join(", ")}.`);
  if (action === "ignore") return ok({ status: "ignored" });
  if (action === "reopen") return ok({ status: "active", resolved_at: null, resolved_note: null });
  // Same as the app (src/lib/db-issues.ts resolveIssue).
  const value = note === undefined ? ok(null) : text(note, 1000, "Note");
  if (!value.ok) return value;
  return ok({ status: "resolved", resolved_at: now.toISOString(), resolved_note: value.value });
}

// --- Fuel price ------------------------------------------------------------------------------

/**
 * A price the owner tells (kind "reference", source "manual"), as the app's fuel page saves it. A fill-up
 * is not created here: in the app a fill-up always comes from a receipt (validateFuelEntry).
 */
export function fuelPriceEntry(args: Record<string, unknown>, owner: OwnerUnits | null, now = Date.now()): Result<Record<string, unknown>> {
  if (!finite(args.price) || args.price <= 0) return fail("Price must be a number above 0.");
  const unit = volumeUnit(args.per, owner);
  const perLitre = unit === "US gal" ? args.price / US_GALLON : args.price;
  if (perLitre >= 1000) return fail("Price is too high.");
  const currency = currencyOf(args.currency, owner);
  if (!currency) return fail(`Currency must be one of: ${CURRENCIES.join(", ")}.`);
  let at = new Date(now).toISOString();
  if (has(args, "at")) {
    const parsed = typeof args.at === "string" ? Date.parse(args.at) : NaN;
    if (!Number.isFinite(parsed) || parsed > now + 60_000) return fail("Date must be a valid date and time, not in the future.");
    at = new Date(parsed).toISOString();
  }
  const note = has(args, "note") ? text(args.note, 1000, "Note") : ok(null);
  if (!note.ok) return note;
  return ok({
    kind: "reference", at, litres: 0, pricePerLitre: perLitre, totalPaid: null, currency, odometerKm: null, fullTank: false,
    source: "manual", region: "", sourceUrl: "", note: note.value ?? "",
  });
}

/** One saved fuel record, with its price in both units. */
export function shapeFuelEntry(entry: Record<string, any>) {
  return {
    id: entry.id, kind: entry.kind, at: entry.at, source: entry.source, currency: entry.currency,
    price_per_litre: Math.round(entry.pricePerLitre * 1000) / 1000,
    price_per_us_gallon: Math.round(entry.pricePerLitre * US_GALLON * 1000) / 1000,
    ...(entry.kind === "fill" ? { total_paid: entry.totalPaid, litres: entry.litres, us_gallons: Math.round(entry.litres / US_GALLON * 100) / 100, odometer_km: entry.odometerKm, full_tank: entry.fullTank } : {}),
    ...(entry.region ? { region: entry.region } : {}),
    ...(entry.note ? { note: entry.note } : {}),
  };
}

// --- Odometer and oil-change plan (app_settings "vehicle-care:<carId>") ----------------------

export interface Care {
  odometerKm: number | null; odometerAt: string | null; oilDueKm: number | null; oilDueDate: string | null;
  warnBeforeKm: number; warnBeforeDays: number; enabled: boolean; oilPlanAt: string | null;
}
export const EMPTY_CARE: Care = { odometerKm: null, odometerAt: null, oilDueKm: null, oilDueDate: null, warnBeforeKm: 0, warnBeforeDays: 14, enabled: true, oilPlanAt: null };

export function validCare(value: unknown): value is Care {
  const item = value as Care;
  const distance = (v: unknown) => v === null || (finite(v) && v >= 0 && v <= 10_000_000);
  const timestamp = (v: unknown) => v === null || (typeof v === "string" && Number.isFinite(Date.parse(v)));
  return !!item && typeof item === "object" && distance(item.odometerKm) && distance(item.oilDueKm)
    && (item.oilDueDate === null || (typeof item.oilDueDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(item.oilDueDate) && Number.isFinite(Date.parse(item.oilDueDate)) && new Date(item.oilDueDate).toISOString().slice(0, 10) === item.oilDueDate))
    && typeof item.warnBeforeKm === "number" && distance(item.warnBeforeKm)
    && Number.isInteger(item.warnBeforeDays) && item.warnBeforeDays >= 0 && item.warnBeforeDays <= 365
    && typeof item.enabled === "boolean" && timestamp(item.odometerAt) && timestamp(item.oilPlanAt);
}

/** The next state, with the same bookkeeping as api/vehicle-care.ts (when the odometer and the plan were set). */
export function careChange(current: Care, args: Record<string, unknown>, owner: OwnerUnits | null, now = new Date()): Result<Care> {
  const unit = distanceUnit(args.distance_unit, owner);
  const next: Care = { ...current };
  let changed = false;
  for (const [arg, key] of [["odometer", "odometerKm"], ["oil_due_odometer", "oilDueKm"], ["warn_before_distance", "warnBeforeKm"]] as const) {
    if (!has(args, arg)) continue;
    changed = true;
    if (args[arg] === null) {
      if (key === "warnBeforeKm") return fail("warn_before_distance cannot be empty; use 0.");
      next[key] = null as never;
      continue;
    }
    const km = toKm(args[arg], unit);
    if (!km.ok) return km;
    next[key] = km.value;
  }
  if (has(args, "oil_due_date")) {
    changed = true;
    if (args.oil_due_date === null) next.oilDueDate = null;
    else if (typeof args.oil_due_date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(args.oil_due_date) && new Date(Date.parse(args.oil_due_date)).toISOString().slice(0, 10) === args.oil_due_date) next.oilDueDate = args.oil_due_date;
    else return fail("oil_due_date must be YYYY-MM-DD.");
  }
  if (has(args, "warn_before_days")) {
    changed = true;
    if (!Number.isInteger(args.warn_before_days) || (args.warn_before_days as number) < 0 || (args.warn_before_days as number) > 365) return fail("warn_before_days must be a whole number from 0 to 365.");
    next.warnBeforeDays = args.warn_before_days as number;
  }
  if (has(args, "reminder_enabled")) {
    changed = true;
    if (typeof args.reminder_enabled !== "boolean") return fail("reminder_enabled must be true or false.");
    next.enabled = args.reminder_enabled;
  }
  if (!changed) return fail("Nothing to change: pass at least one field.");
  const stamp = now.toISOString();
  next.odometerAt = next.odometerKm === current.odometerKm ? current.odometerAt : next.odometerKm === null ? null : stamp;
  next.oilPlanAt = next.oilDueKm !== current.oilDueKm || next.oilDueDate !== current.oilDueDate || next.enabled !== current.enabled ? stamp : current.oilPlanAt;
  return validCare(next) ? ok(next) : fail("These values are not valid.");
}

export function shapeCare(care: Care, owner: OwnerUnits | null) {
  const unit = distanceUnit(undefined, owner);
  return {
    distance_unit: unit,
    odometer: fromKm(care.odometerKm, unit), odometer_set_at: care.odometerAt,
    oil_due_odometer: fromKm(care.oilDueKm, unit), oil_due_date: care.oilDueDate,
    warn_before_distance: fromKm(care.warnBeforeKm, unit), warn_before_days: care.warnBeforeDays,
    reminder_enabled: care.enabled, oil_plan_set_at: care.oilPlanAt,
  };
}

// --- Trips -----------------------------------------------------------------------------------

export function tripName(value: unknown): Result<string> {
  const name = text(value, 200, "Name", true);
  return name.ok ? ok(name.value as string) : name;
}

// --- Preferences (public.user_preferences) ---------------------------------------------------

export const PREFERENCE_FIELDS = ["distance_unit", "volume_unit", "consumption_unit", "currency", "temperature_unit", "timezone", "language", "advanced_tools", "modes"] as const;

export function validTimezone(value: unknown): value is string {
  if (typeof value !== "string" || value.length < 1 || value.length > 64) return false;
  try { new Intl.DateTimeFormat("en", { timeZone: value }).format(); return true; } catch { return false; }
}

export function preferencesChange(args: Record<string, unknown>): Result<Record<string, unknown>> {
  const row: Record<string, unknown> = {};
  const lists: [string, readonly string[]][] = [["distance_unit", DISTANCE_UNITS], ["volume_unit", VOLUME_UNITS], ["consumption_unit", CONSUMPTION_UNITS], ["currency", CURRENCIES], ["temperature_unit", TEMPERATURE_UNITS], ["language", LANGUAGES]];
  for (const [key, list] of lists) {
    if (!has(args, key)) continue;
    if (!oneOf(list, args[key])) return fail(`${key} must be one of: ${list.join(", ")}.`);
    row[key] = args[key];
  }
  if (has(args, "timezone")) {
    if (!validTimezone(args.timezone)) return fail("timezone must be an IANA name such as America/New_York.");
    row.timezone = args.timezone;
  }
  if (has(args, "advanced_tools")) {
    if (typeof args.advanced_tools !== "boolean") return fail("advanced_tools must be true or false.");
    row.advanced_tools = args.advanced_tools;
  }
  if (has(args, "modes")) {
    const modes = Array.isArray(args.modes) ? [...new Set(args.modes)] : null;
    if (!modes?.length || !modes.every((m) => oneOf(MODES, m))) return fail(`modes must be a non-empty list of: ${MODES.join(", ")}.`);
    row.modes = MODES.filter((m) => modes.includes(m));
  }
  // Each unit is its own choice, as in the app's Settings: changing distance never changes volume.
  return Object.keys(row).length ? ok(row) : fail("Nothing to change: pass at least one preference.");
}
