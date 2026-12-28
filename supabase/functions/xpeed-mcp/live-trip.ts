// The trip being driven right now, for xpeed-mcp (get_live_trip). No imports: unit-tested from src/
// and used unchanged in Deno.
//
// While a trip records, the phone sends its new samples every 15 s (src/contexts/ObdScannerContext.tsx,
// CLOUD_BACKUP_MS) to the trip-checkpoints bucket (api/trip-checkpoints.ts):
//   <userId>/<carId>/<recordingId>/meta.json        startedAt, endedAt (null while driving), columns,
//                                                   dtcs, faultCodes, lastSeen (ms of the last upload)
//   <userId>/<carId>/<recordingId>/000000050.json   { offset, samples: [{ t, values }] }, 50 at most
// The folder goes away once the finished trip is saved as a session.

export const LIVE_BUCKET = "trip-checkpoints";
/** No upload for this long while not ended: the phone stopped sending (app closed, no signal). */
export const STALE_AFTER_MS = 2 * 60 * 1000;
/** Most chunk files read for one answer (50 samples each). */
export const MAX_CHUNKS = 400;
/** Most recordings whose meta.json is read to find the newest one. */
export const MAX_RECORDINGS = 30;

const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const CHUNK = /^\d{9}\.json$/;
const SPEED = "Vehicle speed (km/h)";
const RPM = "Engine RPM (rpm)";
/** Samples further apart than this are a gap in the data, not driving. */
const MAX_STEP_S = 10;

export interface LiveSample { t: number; values: Record<string, number | null> }
export interface LiveMeta {
  startedAt: number;
  endedAt?: number | null;
  lastSeen?: number | null;
  columns?: string[];
  dtcs?: string[];
  faultCodes?: { stored?: string[]; pending?: string[]; permanent?: string[]; checked?: boolean; complete?: boolean; modules?: string[] } | null;
}

/** The recording folders among the names listed under <userId>/<carId>. */
export const recordingFolders = (names: string[]) => names.filter((name) => UUID.test(name));

/** The chunk files of a recording, in order, keeping only the newest MAX_CHUNKS. */
export function chunkFiles(names: string[]): { files: string[]; skipped: number } {
  const ordered = names.filter((name) => CHUNK.test(name)).sort();
  const skipped = Math.max(0, ordered.length - MAX_CHUNKS);
  return { files: ordered.slice(skipped), skipped };
}

/** The newest recording: the last one the phone sent to. */
export function pickLatest<T extends { meta: LiveMeta }>(items: T[]): T | null {
  const seen = (m: LiveMeta) => m.lastSeen ?? m.endedAt ?? m.startedAt;
  return items.reduce<T | null>((best, item) => (!best || seen(item.meta) > seen(best.meta) ? item : best), null);
}

export type LiveStatus = "recording" | "stale" | "ended";

export function liveStatus(meta: LiveMeta, now: number): LiveStatus {
  if (meta.endedAt) return "ended";
  return now - (meta.lastSeen ?? meta.startedAt) > STALE_AFTER_MS ? "stale" : "recording";
}

const round = (value: number, digits = 1) => Math.round(value * 10 ** digits) / 10 ** digits;

/**
 * What an MCP client needs to follow the drive: how long and how far so far, every sensor's latest
 * value (and how old it is), its min/average/max, the last minute of speed and RPM, and fault codes.
 */
export function summarizeLiveTrip(
  recordingId: string,
  meta: LiveMeta,
  chunks: { offset: number; samples: LiveSample[] }[],
  now: number,
  skippedChunks = 0,
) {
  const ordered = [...chunks].sort((a, b) => a.offset - b.offset);
  const samples: LiveSample[] = [];
  let gaps = skippedChunks > 0;
  for (const chunk of ordered) {
    if (samples.length && ordered[0].offset + samples.length !== chunk.offset) gaps = true;
    samples.push(...chunk.samples);
  }
  const status = liveStatus(meta, now);
  const lastT = samples.length ? samples[samples.length - 1].t : 0;

  const columns = meta.columns?.length ? meta.columns : [...new Set(samples.flatMap((s) => Object.keys(s.values)))];
  const sensors = columns.map((name) => {
    let min = Infinity, max = -Infinity, sum = 0, count = 0, latest: number | null = null, latestT = 0;
    for (const s of samples) {
      const v = s.values[name];
      if (typeof v !== "number" || !Number.isFinite(v)) continue;
      min = Math.min(min, v); max = Math.max(max, v); sum += v; count++;
      latest = v; latestT = s.t;
    }
    return count
      ? { name, now: round(latest!, 2), seconds_old: round(lastT - latestT), min: round(min, 2), avg: round(sum / count, 2), max: round(max, 2) }
      : { name, now: null, seconds_old: null, min: null, avg: null, max: null };
  });

  let distanceKm = 0, movingS = 0;
  for (let i = 1; i < samples.length; i++) {
    const dt = samples[i].t - samples[i - 1].t;
    const a = samples[i - 1].values[SPEED], b = samples[i].values[SPEED];
    if (dt <= 0 || dt > MAX_STEP_S || typeof a !== "number" || typeof b !== "number") continue;
    distanceKm += ((a + b) / 2) * (dt / 3600);
    if ((a + b) / 2 >= 3) movingS += dt;
  }

  // The last minute of data, at most 12 points.
  const recentAll = samples.filter((s) => s.t >= lastT - 60);
  const step = Math.max(1, Math.ceil(recentAll.length / 12));
  const lastMinute = recentAll
    .filter((_, i) => i % step === 0 || i === recentAll.length - 1)
    .map((s) => ({ t: round(s.t), speed_kmh: s.values[SPEED] ?? null, rpm: s.values[RPM] ?? null }));

  const lastSeen = meta.lastSeen ?? null;
  return {
    status,
    recording_id: recordingId,
    started_at: new Date(meta.startedAt).toISOString(),
    ended_at: meta.endedAt ? new Date(meta.endedAt).toISOString() : null,
    last_update_at: lastSeen ? new Date(lastSeen).toISOString() : null,
    seconds_since_update: lastSeen ? Math.max(0, Math.round((now - lastSeen) / 1000)) : null,
    elapsed_seconds: Math.round(((meta.endedAt ?? now) - meta.startedAt) / 1000),
    data_seconds: round(lastT),
    samples: samples.length,
    ...(gaps ? { partial: "Older or missing samples were left out; values cover what arrived." } : {}),
    distance_km: round(distanceKm, 2),
    moving_seconds: Math.round(movingS),
    fault_codes: {
      stored: meta.faultCodes?.stored ?? meta.dtcs ?? [],
      pending: meta.faultCodes?.pending ?? [],
      permanent: meta.faultCodes?.permanent ?? [],
      read_worked: meta.faultCodes?.checked ?? null,
    },
    sensors,
    last_minute: lastMinute,
  };
}
