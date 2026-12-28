// Xpeed MCP Server — JSON-RPC 2.0 over HTTP (MCP protocol 2024-11-05)
//
// Auth — three accepted modes:
//   1. Xpeed OAuth JWT — Authorization: Bearer <our-issued-jwt>
//      Issued by /api/oauth/token after Dynamic Client Registration + PKCE flow.
//      HS256-signed with XPEED_OAUTH_JWT_SECRET. iss claim matches XPEED_APP_URL.
//   2. Supabase JWT   — Authorization: Bearer <supabase-jwt>
//      Any JWT issued by this Supabase project (email, Google OAuth, etc.)
//   3. API key token  — X-API-Key: <token> | Authorization: Bearer <token>
//      Opaque per-user tokens (SHA-256 hashed) from public.mcp_tokens. They expire
//      (expires_at) and can be revoked. NOT accepted in the URL (?key=): URLs get logged.
//
// This is the one MCP server. mcp-server and manage-mcp-tokens are retired (410).
//
// On 401, returns WWW-Authenticate header pointing to OAuth metadata so Claude.ai
// Custom Connector can discover the authorization server.
//
// deno-lint-ignore-file no-explicit-any
import { serve } from "https://deno.land/std@0.224.0/http/server.ts";
import { createClient, SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";
import { isMcpTokenUsable, tokenFromHeaders } from "./token.ts";
import { PROBLEM_STATUS_FILTERS, problemQuery, shapeProblem, type ProblemRow } from "./problems.ts";
import {
  LIVE_BUCKET, MAX_RECORDINGS, chunkFiles, pickLatest, recordingFolders, summarizeLiveTrip,
  type LiveMeta, type LiveSample,
} from "./live-trip.ts";
import {
  BODY_TYPES, COLORS, CONSUMPTION_UNITS, CURRENCIES, DISTANCE_UNITS, EMPTY_CARE, ENGINE_TYPES, LANGUAGES, MAINTENANCE_TYPES, MODES,
  PREFERENCE_FIELDS, PROBLEM_ACTIONS, TEMPERATURE_UNITS, VOLUME_UNITS,
  careChange, fuelPriceEntry, maintenanceFields, preferencesChange, problemChange, shapeCare, shapeFuelEntry, tripName, validCare, vehicleUpdate,
  type Care, type OwnerUnits, type Result,
} from "./writes.ts";

const APP_URL = Deno.env.get("XPEED_APP_URL") || "https://xpeed-skaleclub.vercel.app";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-api-key, content-type, mcp-protocol-version",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Expose-Headers": "WWW-Authenticate",
};

function withAuthChallenge(headers: Record<string, string>): Record<string, string> {
  return {
    ...headers,
    "WWW-Authenticate": `Bearer realm="xpeed-mcp", resource_metadata="${APP_URL}/.well-known/oauth-protected-resource"`,
  };
}

function jsonRpc(id: unknown, result: unknown, status = 200): Response {
  return new Response(JSON.stringify({ jsonrpc: "2.0", id, result }), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

function jsonRpcError(id: unknown, code: number, message: string, status = 200, challenge = false): Response {
  const headers = { ...corsHeaders, "Content-Type": "application/json" };
  return new Response(JSON.stringify({ jsonrpc: "2.0", id, error: { code, message } }), {
    status,
    headers: challenge ? withAuthChallenge(headers) : headers,
  });
}

async function sha256Hex(input: string): Promise<string> {
  const bytes = new TextEncoder().encode(input);
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(hash)).map(b => b.toString(16).padStart(2, "0")).join("");
}

function b64urlDecode(input: string): Uint8Array {
  const pad = (4 - (input.length % 4)) % 4;
  const b64 = input.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat(pad);
  const bin = atob(b64);
  return Uint8Array.from(bin, c => c.charCodeAt(0));
}

function b64urlEncode(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function looksLikeJwt(token: string): boolean {
  const parts = token.split(".");
  return parts.length === 3 && parts.every(p => p.length > 0);
}

interface JWTPayload {
  iss?: string;
  sub?: string;
  aud?: string | string[];
  exp?: number;
  iat?: number;
  scope?: string;
  token_use?: string;
}

function decodeJWTPayload(token: string): JWTPayload | null {
  try {
    const [, payloadB64] = token.split(".");
    const json = new TextDecoder().decode(b64urlDecode(payloadB64));
    return JSON.parse(json);
  } catch {
    return null;
  }
}

async function verifyXpeedJWT(token: string, secret: string): Promise<JWTPayload | null> {
  const [headerB64, payloadB64, sigB64] = token.split(".");
  if (!headerB64 || !payloadB64 || !sigB64) return null;

  const data = `${headerB64}.${payloadB64}`;
  const key = await crypto.subtle.importKey(
    "raw", new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" }, false, ["verify"],
  );
  const sig = new Uint8Array(b64urlDecode(sigB64)).buffer;
  const valid = await crypto.subtle.verify("HMAC", key, sig, new TextEncoder().encode(data));
  if (!valid) return null;

  const payload = decodeJWTPayload(token);
  if (!payload) return null;
  if (payload.exp && payload.exp < Math.floor(Date.now() / 1000)) return null;
  return payload;
}

class QueryError extends Error {}

/** Throws on a database error (surfaced as a JSON-RPC error) instead of pretending nothing was found. */
async function ownsVehicle(db: SupabaseClient, userId: string, vehicleId: string): Promise<boolean> {
  const { data, error } = await db
    .from("car_profiles")
    .select("id")
    .eq("id", vehicleId)
    .eq("user_id", userId)
    .maybeSingle();
  if (error) throw new QueryError(error.message);
  return !!data;
}

const TOOLS = [
  {
    name: "list_vehicles",
    description: "List all vehicle profiles owned by the authenticated user. Returns id, name, make, model, year, engine_type.",
    inputSchema: { type: "object", properties: {}, required: [] },
  },
  {
    name: "list_sessions",
    description: "List recent sessions (recorded trips) for a vehicle. Returns id, filename, upload date, row count, the DTCs active during that trip, and AI analysis summary. A 'Read car fault codes' reading outside a trip is not a session: for the car's current fault codes use list_problems.",
    inputSchema: {
      type: "object",
      properties: {
        vehicle_id: { type: "string", description: "Car profile UUID" },
        limit: { type: "number", description: "Max sessions (default 10, max 50)" },
      },
      required: ["vehicle_id"],
    },
  },
  {
    name: "get_session_detail",
    description: "Full detail for one session: AI analysis, key findings, recommended action, and all diagnostic flags.",
    inputSchema: {
      type: "object",
      properties: { session_id: { type: "string", description: "Session UUID" } },
      required: ["session_id"],
    },
  },
  {
    name: "get_vehicle_health",
    description: "Parameter baselines (per parameter and window: mean, stddev, sample_count) plus recent critical/attention flags for a vehicle.",
    inputSchema: {
      type: "object",
      properties: { vehicle_id: { type: "string", description: "Car profile UUID" } },
      required: ["vehicle_id"],
    },
  },
  {
    name: "list_maintenance",
    description: "List maintenance events for a vehicle (event_type, performed_at, odometer_km, cost, shop, notes).",
    inputSchema: {
      type: "object",
      properties: {
        vehicle_id: { type: "string", description: "Car profile UUID" },
        limit: { type: "number", description: "Max events (default 20, max 100)" },
      },
      required: ["vehicle_id"],
    },
  },
  {
    name: "list_flags",
    description: "Recent diagnostic flags across all sessions for a vehicle, ordered by severity.",
    inputSchema: {
      type: "object",
      properties: {
        vehicle_id: { type: "string", description: "Car profile UUID" },
        severity: { type: "string", enum: ["critical", "attention", "normal"], description: "Filter by severity (optional)" },
        limit: { type: "number", description: "Max flags (default 30, max 100)" },
      },
      required: ["vehicle_id"],
    },
  },
  {
    name: "list_problems",
    description: "The car's problem list, as the app's Problems page shows it: every fault code (DTC) the car reported, from trips and from 'Read car fault codes' readings outside a trip, plus AI and rule warnings. Use this for the car's current fault codes. Each item: kind (fault_code, ai_warning, rule), code and pending for fault codes, severity, status, first/last seen, and the trip it was last seen in (null for a code reading outside a trip).",
    inputSchema: {
      type: "object",
      properties: {
        vehicle_id: { type: "string", description: "Car profile UUID" },
        status: { type: "string", enum: [...PROBLEM_STATUS_FILTERS], description: "open (default: active or came back), all, or one status" },
        limit: { type: "number", description: "Max problems (default 50, max 100)" },
      },
      required: ["vehicle_id"],
    },
  },
  {
    name: "get_live_trip",
    description: "The trip being driven right now (or the newest one not yet saved), about 15 seconds behind the car: the phone uploads new readings every 15 s while it records. Returns status (recording, stale = phone stopped sending for 2+ minutes, ended = finished and waiting to be saved; null trip = nothing recording), elapsed time, distance so far, every sensor's latest value with its age and min/avg/max, the last minute of speed and RPM, and the fault codes read during the drive. Call again to follow the drive.",
    inputSchema: {
      type: "object",
      properties: { vehicle_id: { type: "string", description: "Car profile UUID" } },
      required: ["vehicle_id"],
    },
  },
  // ---- Changes. The MCP creates and edits; it never deletes (deleting stays in the app). ----
  {
    name: "get_preferences",
    description: "The owner's display preferences, saved on the account and used by the app on every device: distance unit, volume unit, fuel economy unit, currency, temperature unit, timezone, language, advanced tools and modes. null = not chosen yet (the app uses its default).",
    inputSchema: { type: "object", properties: {}, required: [] },
  },
  {
    name: "update_preferences",
    description: "Change the owner's display preferences. The app picks up the change on every device (when it is reopened or within about a minute). Pass only what changes. Each unit is independent: to show miles, gallons and MPG pass all three.",
    inputSchema: {
      type: "object",
      properties: {
        distance_unit: { type: "string", enum: [...DISTANCE_UNITS] },
        volume_unit: { type: "string", enum: [...VOLUME_UNITS] },
        consumption_unit: { type: "string", enum: [...CONSUMPTION_UNITS] },
        currency: { type: "string", enum: [...CURRENCIES], description: "Currency for new records" },
        temperature_unit: { type: "string", enum: [...TEMPERATURE_UNITS] },
        timezone: { type: "string", description: "IANA name, e.g. America/New_York" },
        language: { type: "string", enum: [...LANGUAGES] },
        advanced_tools: { type: "boolean" },
        modes: { type: "array", items: { type: "string", enum: [...MODES] }, description: "Which sides of the app are on (at least one)" },
      },
      required: [],
    },
  },
  {
    name: "update_vehicle",
    description: "Edit a car's profile. Pass only what changes; null clears an optional field (country can be changed, not cleared).",
    inputSchema: {
      type: "object",
      properties: {
        vehicle_id: { type: "string", description: "Car profile UUID" },
        name: { type: "string" }, notes: { type: ["string", "null"] }, make: { type: ["string", "null"] }, model: { type: ["string", "null"] },
        trim: { type: ["string", "null"] }, year: { type: ["integer", "null"] }, vin: { type: ["string", "null"], description: "17 characters" },
        engine_type: { type: ["string", "null"], enum: [...ENGINE_TYPES, null] },
        body_type: { type: ["string", "null"], enum: [...BODY_TYPES, null] },
        color: { type: ["string", "null"], enum: [...COLORS, null] },
        country: { type: "string", description: "Two-letter code, e.g. US" },
      },
      required: ["vehicle_id"],
    },
  },
  {
    name: "get_vehicle_care",
    description: "The car's odometer as the owner last recorded it, and its oil-change plan (due mileage and/or date, how early to warn, reminder on/off), in the owner's distance unit.",
    inputSchema: { type: "object", properties: { vehicle_id: { type: "string", description: "Car profile UUID" } }, required: ["vehicle_id"] },
  },
  {
    name: "update_vehicle_care",
    description: "Record the car's current odometer reading and/or change its oil-change plan. Distances use distance_unit, or the owner's unit when omitted. Pass only what changes; null clears a value.",
    inputSchema: {
      type: "object",
      properties: {
        vehicle_id: { type: "string", description: "Car profile UUID" },
        distance_unit: { type: "string", enum: [...DISTANCE_UNITS] },
        odometer: { type: ["number", "null"], description: "Current reading on the dashboard" },
        oil_due_odometer: { type: ["number", "null"], description: "Next oil change at this reading" },
        oil_due_date: { type: ["string", "null"], description: "Next oil change by this date, YYYY-MM-DD" },
        warn_before_distance: { type: "number", description: "Warn this far before the due reading (0 = only when due)" },
        warn_before_days: { type: "integer", description: "Warn this many days before the due date (0–365)" },
        reminder_enabled: { type: "boolean" },
      },
      required: ["vehicle_id"],
    },
  },
  {
    name: "add_maintenance",
    description: "Log a service or repair (for example a mechanic visit): type, date, odometer, cost, shop and notes such as what was found and done. Odometer uses odometer_unit, or the owner's unit when omitted; currency defaults to the owner's. Date defaults to today. An oil_change also completes the car's oil-change plan in the app.",
    inputSchema: {
      type: "object",
      properties: {
        vehicle_id: { type: "string", description: "Car profile UUID" },
        event_type: { type: "string", enum: [...MAINTENANCE_TYPES], description: "Use 'other' (with notes) for repairs that fit no type, e.g. an ignition coil" },
        performed_at: { type: "string", description: "YYYY-MM-DD, not in the future" },
        odometer: { type: "number" }, odometer_unit: { type: "string", enum: [...DISTANCE_UNITS] },
        cost: { type: "number" }, currency: { type: "string", enum: [...CURRENCIES] },
        shop: { type: "string" }, notes: { type: "string", description: "What was found and done, parts, warranty…" },
      },
      required: ["vehicle_id", "event_type"],
    },
  },
  {
    name: "update_maintenance",
    description: "Correct a logged service (find its id with list_maintenance). Pass only what changes; null clears an optional field.",
    inputSchema: {
      type: "object",
      properties: {
        maintenance_id: { type: "string", description: "Maintenance event UUID" },
        event_type: { type: "string", enum: [...MAINTENANCE_TYPES] }, performed_at: { type: "string" },
        odometer: { type: ["number", "null"] }, odometer_unit: { type: "string", enum: [...DISTANCE_UNITS] },
        cost: { type: ["number", "null"] }, currency: { type: "string", enum: [...CURRENCIES] },
        shop: { type: ["string", "null"] }, notes: { type: ["string", "null"] },
      },
      required: ["maintenance_id"],
    },
  },
  {
    name: "update_problem",
    description: "Change a problem on the car's list (ids from list_problems): resolve it (with an optional note such as what the mechanic fixed), ignore it, or reopen it. A resolved fault code that the car reports again comes back as 'recurred'.",
    inputSchema: {
      type: "object",
      properties: {
        problem_id: { type: "string", description: "Problem UUID from list_problems" },
        action: { type: "string", enum: [...PROBLEM_ACTIONS] },
        note: { type: "string", description: "For resolve: what was done" },
      },
      required: ["problem_id", "action"],
    },
  },
  {
    name: "list_fuel",
    description: "The car's fuel records, newest first: prices the owner set and fill-ups from receipts, with the price per litre and per US gallon.",
    inputSchema: {
      type: "object",
      properties: { vehicle_id: { type: "string", description: "Car profile UUID" }, limit: { type: "number", description: "Max records (default 20, max 100)" } },
      required: ["vehicle_id"],
    },
  },
  {
    name: "set_fuel_price",
    description: "Save the fuel price the owner pays now (e.g. $3.00 per US gallon). The app costs trips with the latest price known at the time of each trip. per = 'US gal' or 'L' (default: the owner's volume unit). Fill-ups are not added here: in the app a fill-up comes from a receipt photo.",
    inputSchema: {
      type: "object",
      properties: {
        vehicle_id: { type: "string", description: "Car profile UUID" },
        price: { type: "number" }, per: { type: "string", enum: [...VOLUME_UNITS] },
        currency: { type: "string", enum: [...CURRENCIES] },
        at: { type: "string", description: "When this price applied (ISO date-time); default now" },
        note: { type: "string", description: "e.g. the station" },
      },
      required: ["vehicle_id", "price"],
    },
  },
  {
    name: "rename_trip",
    description: "Rename a recorded trip (ids from list_sessions).",
    inputSchema: {
      type: "object",
      properties: { session_id: { type: "string", description: "Session UUID" }, name: { type: "string" } },
      required: ["session_id", "name"],
    },
  },
];

const FUEL_BUCKET = "vehicle-fuel-records";
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const text = (value: unknown) => ({ content: [{ type: "text", text: typeof value === "string" ? value : JSON.stringify(value, null, 2) }] });

/** The owner's units, or null when none are saved (or the table is not there yet): callers then use km, litres, USD. */
async function ownerUnits(db: SupabaseClient, userId: string): Promise<OwnerUnits | null> {
  const { data, error } = await db.from("user_preferences").select(PREFERENCE_FIELDS.join(", ")).eq("user_id", userId).maybeSingle();
  if (error) {
    console.warn("xpeed-mcp preferences lookup failed:", error.message);
    return null;
  }
  return data as OwnerUnits | null;
}

/** A Result that failed becomes a JSON-RPC "invalid params" error the client can read and fix. */
function invalid(id: unknown, result: Result<unknown>): Response {
  return jsonRpcError(id, -32602, (result as { error: string }).error);
}

async function readCare(db: SupabaseClient, userId: string, vehicleId: string) {
  const { data, error } = await db.from("app_settings").select("id, setting_value, updated_at")
    .eq("setting_key", `vehicle-care:${vehicleId}`).eq("user_id", userId).maybeSingle();
  if (error) throw new QueryError(error.message);
  const care = data?.setting_value ? JSON.parse(data.setting_value) as Care : { ...EMPTY_CARE };
  if (!validCare(care)) throw new QueryError("Invalid stored care settings");
  return { row: data as { id: string; updated_at: string } | null, care };
}

async function listFuel(db: SupabaseClient, userId: string, vehicleId: string, limit: number) {
  const prefix = `${userId}/${vehicleId}`;
  const names: string[] = [];
  for (let offset = 0; offset <= 10000; offset += 100) {
    const { data, error } = await db.storage.from(FUEL_BUCKET).list(prefix, { limit: 100, offset, sortBy: { column: "name", order: "asc" } } as any);
    if (error) throw new QueryError(error.message);
    names.push(...(data ?? []).map((f: { name: string }) => f.name).filter((n: string) => /^[0-9a-f-]+\.json$/i.test(n)));
    if ((data ?? []).length < 100) break;
  }
  const items: Record<string, any>[] = [];
  for (let i = 0; i < names.length; i += 15) {
    items.push(...await Promise.all(names.slice(i, i + 15).map(async (name) => {
      const { data, error } = await (db.storage.from(FUEL_BUCKET) as any).download(`${prefix}/${name}`, {}, { cache: "no-store" });
      if (error || !data) throw new QueryError(error?.message ?? "Missing fuel record");
      return JSON.parse(await data.text());
    })));
  }
  return items.sort((a, b) => String(b.at).localeCompare(String(a.at))).slice(0, limit).map(shapeFuelEntry);
}

/** Reads a JSON file from the trip-checkpoints bucket, never from a cache (meta.json changes all drive long). */
async function readLiveJson(db: SupabaseClient, path: string): Promise<any> {
  const { data, error } = await (db.storage.from(LIVE_BUCKET) as any).download(path, {}, { cache: "no-store" });
  if (error || !data) throw new QueryError(error?.message ?? `Missing ${path}`);
  return JSON.parse(await data.text());
}

async function listLive(db: SupabaseClient, prefix: string): Promise<string[]> {
  const { data, error } = await db.storage.from(LIVE_BUCKET).list(prefix, { limit: 1000, offset: 0 });
  if (error) throw new QueryError(error.message);
  return (data ?? []).map((f: { name: string }) => f.name);
}

async function getLiveTrip(db: SupabaseClient, userId: string, vehicleId: string): Promise<unknown> {
  const root = `${userId}/${vehicleId}`;
  const folders = recordingFolders(await listLive(db, root));
  if (!folders.length) return { trip: null, message: "Nothing is recording for this car. A trip appears here once the app is recording it." };

  // A recording the owner deleted can leave its folder behind for a while.
  const deleted = await db.from("session_deletions").select("recording_id").eq("user_id", userId).eq("car_profile_id", vehicleId);
  if (deleted.error) throw new QueryError(deleted.error.message);
  const tombstones = new Set((deleted.data ?? []).map((d: any) => d.recording_id));

  const candidates = folders.filter((id) => !tombstones.has(id)).slice(-MAX_RECORDINGS);
  const metas: { id: string; meta: LiveMeta }[] = [];
  for (let i = 0; i < candidates.length; i += 8) {
    const batch = await Promise.all(candidates.slice(i, i + 8).map(async (id) => {
      try { return { id, meta: await readLiveJson(db, `${root}/${id}/meta.json`) as LiveMeta }; }
      catch { return null; } // no meta.json yet: the first upload is still on its way
    }));
    metas.push(...batch.filter((m): m is { id: string; meta: LiveMeta } => !!m && Number.isFinite(m.meta?.startedAt)));
  }
  const latest = pickLatest(metas);
  if (!latest) return { trip: null, message: "Nothing is recording for this car. A trip appears here once the app is recording it." };

  const { files, skipped } = chunkFiles(await listLive(db, `${root}/${latest.id}`));
  const chunks: { offset: number; samples: LiveSample[] }[] = [];
  for (let i = 0; i < files.length; i += 8) {
    chunks.push(...await Promise.all(files.slice(i, i + 8).map((name) => readLiveJson(db, `${root}/${latest.id}/${name}`))));
  }
  const trip = summarizeLiveTrip(latest.id, latest.meta, chunks, Date.now(), skipped);

  // Already saved as a session: say so, so the client can read it with get_session_detail.
  const saved = await db.from("sessions").select("id").eq("id", latest.id).eq("user_id", userId).maybeSingle();
  if (saved.error) throw new QueryError(saved.error.message);
  return { trip: { ...trip, saved_session_id: saved.data?.id ?? null } };
}

serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") {
    return new Response("Method Not Allowed", { status: 405, headers: corsHeaders });
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY")!;
  const jwtSecret = Deno.env.get("XPEED_OAUTH_JWT_SECRET");

  const rawToken = tokenFromHeaders(req.headers);

  if (!rawToken) {
    return jsonRpcError(null, -32001, "Unauthorized: missing token", 401, true);
  }

  const db = createClient(supabaseUrl, serviceKey, { auth: { persistSession: false } });

  let userId: string | null = null;

  if (looksLikeJwt(rawToken)) {
    const payload = decodeJWTPayload(rawToken);

    // Path A: our own OAuth JWT (iss === APP_URL)
    if (payload && payload.iss === APP_URL && jwtSecret) {
      const verified = await verifyXpeedJWT(rawToken, jwtSecret);
      if (!verified || typeof verified.sub !== "string" || !verified.sub) {
        return jsonRpcError(null, -32001, "Unauthorized: invalid Xpeed OAuth JWT", 401, true);
      }
      // A previously issued access token can outlive the account.
      try {
        const { data: account, error } = await db
          .from("app_accounts")
          .select("id")
          .eq("id", verified.sub)
          .maybeSingle();
        if (error) throw error;
        if (account?.id !== verified.sub) {
          return jsonRpcError(null, -32001, "Unauthorized: invalid Xpeed OAuth JWT", 401, true);
        }
        userId = verified.sub;
      } catch (error) {
        console.error("xpeed-mcp OAuth account lookup failed:", error instanceof Error ? error.message : "database lookup failed");
        return jsonRpcError(null, -32603, "Internal error", 500);
      }
    } else {
      // Path B: Google Cloud ID token (or a legacy session during rollout)
      const userClient = createClient(supabaseUrl, anonKey, {
        global: { headers: { Authorization: `Bearer ${rawToken}` } },
        auth: { persistSession: false },
      });
      const { data: appUserId, error } = await userClient.rpc("current_app_user_id");
      if (error || typeof appUserId !== "string") {
        return jsonRpcError(null, -32001, "Unauthorized: invalid or expired JWT", 401, true);
      }
      userId = appUserId;
    }
  } else {
    // Path C: API key token (opaque)
    const tokenHash = await sha256Hex(rawToken);
    const { data: tokenRow, error: tokenErr } = await db
      .from("mcp_tokens")
      .select("id, user_id, revoked_at, expires_at")
      .eq("token_hash", tokenHash)
      .maybeSingle();
    if (tokenErr) {
      console.error("xpeed-mcp token lookup failed:", tokenErr.message);
      return jsonRpcError(null, -32603, "Internal error", 500);
    }

    if (!isMcpTokenUsable(tokenRow)) {
      return jsonRpcError(null, -32001, "Unauthorized: invalid, expired or revoked API key", 401, true);
    }

    userId = tokenRow!.user_id as string;

    db.from("mcp_tokens")
      .update({ last_used_at: new Date().toISOString() })
      .eq("id", tokenRow!.id)
      .then(() => {}, () => {});
  }

  if (!userId) {
    return jsonRpcError(null, -32001, "Unauthorized", 401, true);
  }

  // --- Parse JSON-RPC body ---
  let body: { jsonrpc?: string; id?: unknown; method?: string; params?: Record<string, unknown> };
  try {
    body = await req.json();
  } catch {
    return jsonRpcError(null, -32700, "Parse error", 400);
  }

  const { id = null, method, params = {} } = body;
  if (!method) return jsonRpcError(id, -32600, "Invalid Request: missing method");

  try {
    return await handleRpc(db, userId, id, method, params);
  } catch (err) {
    if (err instanceof QueryError) {
      console.error("xpeed-mcp query failed:", err.message);
      return jsonRpcError(id, -32603, "Database error");
    }
    console.error("xpeed-mcp error:", err);
    return jsonRpcError(id, -32603, "Internal error");
  }
});

async function handleRpc(
  db: SupabaseClient,
  userId: string,
  id: unknown,
  method: string,
  params: Record<string, unknown>,
): Promise<Response> {

  switch (method) {
    case "initialize":
      return jsonRpc(id, {
        protocolVersion: "2024-11-05",
        capabilities: { tools: {} },
        serverInfo: { name: "xpeed-mcp", version: "4.0.0" },
      });

    case "notifications/initialized":
      return new Response(null, { status: 204, headers: corsHeaders });

    case "tools/list":
      return jsonRpc(id, { tools: TOOLS });

    case "tools/call": {
      const toolName = params.name as string;
      const args = (params.arguments || {}) as Record<string, unknown>;

      switch (toolName) {
        case "list_vehicles": {
          const { data, error } = await db
            .from("car_profiles")
            .select("id, name, make, model, year, engine_type, created_at")
            .eq("user_id", userId)
            .order("created_at", { ascending: false });
          if (error) return jsonRpcError(id, -32603, error.message);
          return jsonRpc(id, { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] });
        }

        case "list_sessions": {
          const vid = args.vehicle_id as string;
          if (!(await ownsVehicle(db, userId, vid))) {
            return jsonRpcError(id, -32004, "Forbidden: vehicle not owned by this user");
          }
          const limit = Math.min(Number(args.limit) || 10, 50);
          const { data, error } = await db
            .from("sessions")
            .select("id, source_filename, uploaded_at, row_count, duration_seconds, active_dtcs, gemini_analysis")
            .eq("car_profile_id", vid)
            .eq("user_id", userId)
            .order("uploaded_at", { ascending: false })
            .limit(limit);
          if (error) return jsonRpcError(id, -32603, error.message);
          return jsonRpc(id, { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] });
        }

        case "get_session_detail": {
          const sid = args.session_id as string;
          const sessionRes = await db
            .from("sessions")
            .select("id, source_filename, uploaded_at, row_count, duration_seconds, active_dtcs, columns, summary, gemini_analysis, user_id")
            .eq("id", sid)
            .eq("user_id", userId)
            .maybeSingle();
          if (sessionRes.error) return jsonRpcError(id, -32603, sessionRes.error.message);
          if (!sessionRes.data) return jsonRpcError(id, -32004, "Forbidden: session not found or not owned");

          const flagsRes = await db
            .from("session_flags")
            .select("severity, canonical_key, parameter_key, message, evidence, created_at")
            .eq("session_id", sid)
            .order("severity");
          if (flagsRes.error) return jsonRpcError(id, -32603, flagsRes.error.message);

          return jsonRpc(id, {
            content: [{ type: "text", text: JSON.stringify({ session: sessionRes.data, flags: flagsRes.data ?? [] }, null, 2) }],
          });
        }

        case "get_vehicle_health": {
          const vid = args.vehicle_id as string;
          if (!(await ownsVehicle(db, userId, vid))) {
            return jsonRpcError(id, -32004, "Forbidden: vehicle not owned by this user");
          }

          const [baselinesRes, recentSessionsRes] = await Promise.all([
            db
              .from("parameter_baselines")
              .select("canonical_key, window_days, mean, stddev, sample_count, computed_at")
              .eq("car_profile_id", vid)
              .order("computed_at", { ascending: false }),
            db
              .from("sessions")
              .select("id, uploaded_at")
              .eq("car_profile_id", vid)
              .eq("user_id", userId)
              .order("uploaded_at", { ascending: false })
              .limit(5),
          ]);

          if (baselinesRes.error) return jsonRpcError(id, -32603, baselinesRes.error.message);
          if (recentSessionsRes.error) return jsonRpcError(id, -32603, recentSessionsRes.error.message);

          let recentFlags: any[] = [];
          if (recentSessionsRes.data?.length) {
            const sessionIds = recentSessionsRes.data.map((s: any) => s.id);
            const { data: flags, error: flagsErr } = await db
              .from("session_flags")
              .select("severity, canonical_key, message, session_id, created_at")
              .in("session_id", sessionIds)
              .in("severity", ["critical", "attention"])
              .order("created_at", { ascending: false })
              .limit(30);
            if (flagsErr) return jsonRpcError(id, -32603, flagsErr.message);
            recentFlags = flags ?? [];
          }

          return jsonRpc(id, {
            content: [{ type: "text", text: JSON.stringify({ baselines: baselinesRes.data ?? [], recent_flags: recentFlags }, null, 2) }],
          });
        }

        case "list_maintenance": {
          const vid = args.vehicle_id as string;
          if (!(await ownsVehicle(db, userId, vid))) {
            return jsonRpcError(id, -32004, "Forbidden: vehicle not owned by this user");
          }
          const limit = Math.min(Number(args.limit) || 20, 100);
          const { data, error } = await db
            .from("maintenance_events")
            .select("id, event_type, performed_at, odometer_km, cost, currency, shop, notes, created_at")
            .eq("car_profile_id", vid)
            .eq("user_id", userId)
            .order("performed_at", { ascending: false })
            .limit(limit);
          if (error) return jsonRpcError(id, -32603, error.message);
          return jsonRpc(id, { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] });
        }

        case "list_flags": {
          const vid = args.vehicle_id as string;
          if (!(await ownsVehicle(db, userId, vid))) {
            return jsonRpcError(id, -32004, "Forbidden: vehicle not owned by this user");
          }
          const limit = Math.min(Number(args.limit) || 30, 100);

          const { data: sessions, error: sessionsErr } = await db
            .from("sessions")
            .select("id")
            .eq("car_profile_id", vid)
            .eq("user_id", userId);
          if (sessionsErr) return jsonRpcError(id, -32603, sessionsErr.message);

          if (!sessions?.length) {
            return jsonRpc(id, { content: [{ type: "text", text: "[]" }] });
          }

          const sessionIds = sessions.map((s: any) => s.id);
          let query = db
            .from("session_flags")
            .select("id, severity, canonical_key, parameter_key, message, evidence, session_id, created_at")
            .in("session_id", sessionIds)
            .order("severity")
            .order("created_at", { ascending: false })
            .limit(limit);

          if (args.severity) query = query.eq("severity", args.severity as string);

          const { data, error } = await query;
          if (error) return jsonRpcError(id, -32603, error.message);
          return jsonRpc(id, { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] });
        }

        case "list_problems": {
          const vid = args.vehicle_id as string;
          if (!(await ownsVehicle(db, userId, vid))) {
            return jsonRpcError(id, -32004, "Forbidden: vehicle not owned by this user");
          }
          const { statuses, limit } = problemQuery(args);
          let query = db
            .from("vehicle_issues")
            .select("id, canonical_key, title, severity, status, first_seen_at, last_seen_at, last_session_id, resolved_at, recurrence_count, details")
            .eq("car_profile_id", vid)
            .eq("user_id", userId)
            .order("last_seen_at", { ascending: false })
            .limit(limit);
          if (statuses) query = query.in("status", statuses);
          const { data, error } = await query;
          if (error) return jsonRpcError(id, -32603, error.message);
          const problems = ((data ?? []) as ProblemRow[]).map(shapeProblem);
          return jsonRpc(id, { content: [{ type: "text", text: JSON.stringify(problems, null, 2) }] });
        }

        case "get_live_trip": {
          const vid = args.vehicle_id as string;
          if (!(await ownsVehicle(db, userId, vid))) {
            return jsonRpcError(id, -32004, "Forbidden: vehicle not owned by this user");
          }
          const live = await getLiveTrip(db, userId, vid);
          return jsonRpc(id, { content: [{ type: "text", text: JSON.stringify(live, null, 2) }] });
        }

        case "get_preferences": {
          const { data, error } = await db.from("user_preferences").select(`${PREFERENCE_FIELDS.join(", ")}, updated_at`).eq("user_id", userId).maybeSingle();
          if (error) return jsonRpcError(id, -32603, error.message);
          const empty = Object.fromEntries(PREFERENCE_FIELDS.map((f) => [f, null]));
          return jsonRpc(id, text({ ...empty, ...((data ?? {}) as Record<string, unknown>), saved: !!data }));
        }

        case "update_preferences": {
          const change = preferencesChange(args);
          if (!change.ok) return invalid(id, change);
          const { data, error } = await db.from("user_preferences")
            // Only the changed columns; updated_at is set by the table's trigger.
            .upsert({ user_id: userId, ...change.value }, { onConflict: "user_id" })
            .select(`${PREFERENCE_FIELDS.join(", ")}, updated_at`).single();
          if (error) return jsonRpcError(id, -32603, error.message);
          return jsonRpc(id, text({ changed: Object.keys(change.value), preferences: data, note: "The app applies this on every device when it is reopened or within about a minute." }));
        }

        case "update_vehicle": {
          const vid = args.vehicle_id as string;
          if (!(await ownsVehicle(db, userId, vid))) return jsonRpcError(id, -32004, "Forbidden: vehicle not owned by this user");
          const { vehicle_id: _vid, ...fields } = args;
          const change = vehicleUpdate(fields);
          if (!change.ok) return invalid(id, change);
          const { data, error } = await db.from("car_profiles").update(change.value).eq("id", vid).eq("user_id", userId)
            .select("id, name, make, model, year, trim, vin, engine_type, body_type, color, country, notes").single();
          if (error) return jsonRpcError(id, -32603, error.message);
          return jsonRpc(id, text({ updated: Object.keys(change.value), vehicle: data }));
        }

        case "get_vehicle_care": {
          const vid = args.vehicle_id as string;
          if (!(await ownsVehicle(db, userId, vid))) return jsonRpcError(id, -32004, "Forbidden: vehicle not owned by this user");
          const [{ care }, owner] = await Promise.all([readCare(db, userId, vid), ownerUnits(db, userId)]);
          return jsonRpc(id, text(shapeCare(care, owner)));
        }

        case "update_vehicle_care": {
          const vid = args.vehicle_id as string;
          if (!(await ownsVehicle(db, userId, vid))) return jsonRpcError(id, -32004, "Forbidden: vehicle not owned by this user");
          const owner = await ownerUnits(db, userId);
          // Compare-and-swap on updated_at, like the app: a change made meanwhile is never overwritten.
          for (let attempt = 0; attempt < 3; attempt++) {
            const { row, care } = await readCare(db, userId, vid);
            const change = careChange(care, args, owner);
            if (!change.ok) return invalid(id, change);
            const value = { setting_key: `vehicle-care:${vid}`, setting_value: JSON.stringify(change.value), user_id: userId, encrypted: false };
            const saved = row
              ? await db.from("app_settings").update(value).eq("id", row.id).eq("user_id", userId).eq("updated_at", row.updated_at).select("updated_at").maybeSingle()
              : await db.from("app_settings").insert(value).select("updated_at").single();
            if (saved.error?.code === "23505" || (!saved.error && !saved.data)) continue;
            if (saved.error) return jsonRpcError(id, -32603, saved.error.message);
            return jsonRpc(id, text(shapeCare(change.value, { ...owner, distance_unit: (args.distance_unit as string) ?? owner?.distance_unit })));
          }
          return jsonRpcError(id, -32603, "The car's settings changed meanwhile; try again.");
        }

        case "add_maintenance": {
          const vid = args.vehicle_id as string;
          if (!(await ownsVehicle(db, userId, vid))) return jsonRpcError(id, -32004, "Forbidden: vehicle not owned by this user");
          const owner = await ownerUnits(db, userId);
          const row = maintenanceFields(args, owner, true);
          if (!row.ok) return invalid(id, row);
          const { data, error } = await db.from("maintenance_events").insert({ ...row.value, car_profile_id: vid, user_id: userId })
            .select("id, event_type, performed_at, odometer_km, cost, currency, shop, notes, created_at").single();
          if (error) return jsonRpcError(id, -32603, error.message);
          return jsonRpc(id, text({ added: data }));
        }

        case "update_maintenance": {
          const mid = args.maintenance_id as string;
          if (!UUID_RE.test(mid ?? "")) return jsonRpcError(id, -32602, "maintenance_id must be a UUID.");
          const owner = await ownerUnits(db, userId);
          const { maintenance_id: _mid, ...fields } = args;
          const row = maintenanceFields(fields, owner, false);
          if (!row.ok) return invalid(id, row);
          const { data, error } = await db.from("maintenance_events").update(row.value).eq("id", mid).eq("user_id", userId)
            .select("id, event_type, performed_at, odometer_km, cost, currency, shop, notes").maybeSingle();
          if (error) return jsonRpcError(id, -32603, error.message);
          if (!data) return jsonRpcError(id, -32004, "Forbidden: service record not found or not owned");
          return jsonRpc(id, text({ updated: data }));
        }

        case "update_problem": {
          const pid = args.problem_id as string;
          if (!UUID_RE.test(pid ?? "")) return jsonRpcError(id, -32602, "problem_id must be a UUID.");
          const change = problemChange(args.action, args.note);
          if (!change.ok) return invalid(id, change);
          const { data, error } = await db.from("vehicle_issues").update(change.value).eq("id", pid).eq("user_id", userId)
            .select("id, canonical_key, title, status, resolved_at, resolved_note").maybeSingle();
          if (error) return jsonRpcError(id, -32603, error.message);
          if (!data) return jsonRpcError(id, -32004, "Forbidden: problem not found or not owned");
          return jsonRpc(id, text({ updated: data }));
        }

        case "list_fuel": {
          const vid = args.vehicle_id as string;
          if (!(await ownsVehicle(db, userId, vid))) return jsonRpcError(id, -32004, "Forbidden: vehicle not owned by this user");
          const requested = Math.floor(Number(args.limit));
          const limit = Number.isFinite(requested) && requested > 0 ? Math.min(requested, 100) : 20;
          return jsonRpc(id, text(await listFuel(db, userId, vid, limit)));
        }

        case "set_fuel_price": {
          const vid = args.vehicle_id as string;
          if (!(await ownsVehicle(db, userId, vid))) return jsonRpcError(id, -32004, "Forbidden: vehicle not owned by this user");
          const entry = fuelPriceEntry(args, await ownerUnits(db, userId));
          if (!entry.ok) return invalid(id, entry);
          const record = { ...entry.value, id: crypto.randomUUID() };
          const { error } = await db.storage.from(FUEL_BUCKET).upload(`${userId}/${vid}/${record.id}.json`, JSON.stringify(record), { contentType: "application/json", upsert: false });
          if (error) return jsonRpcError(id, -32603, error.message);
          return jsonRpc(id, text({ saved: shapeFuelEntry(record) }));
        }

        case "rename_trip": {
          const sid = args.session_id as string;
          if (!UUID_RE.test(sid ?? "")) return jsonRpcError(id, -32602, "session_id must be a UUID.");
          const name = tripName(args.name);
          if (!name.ok) return invalid(id, name);
          const { data, error } = await db.from("sessions").update({ source_filename: name.value }).eq("id", sid).eq("user_id", userId)
            .select("id, source_filename").maybeSingle();
          if (error) return jsonRpcError(id, -32603, error.message);
          if (!data) return jsonRpcError(id, -32004, "Forbidden: trip not found or not owned");
          return jsonRpc(id, text({ renamed: data }));
        }

        default:
          return jsonRpcError(id, -32601, `Unknown tool: ${toolName}`);
      }
    }

    default:
      return jsonRpcError(id, -32601, `Method not found: ${method}`);
  }
}
