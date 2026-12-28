// The car's problem list (vehicle_issues) for xpeed-mcp. No imports: unit-tested from src/ and
// used unchanged in Deno.
//
// A "Read car fault codes" reading is not a trip: it never becomes a session, it only updates this
// list (src/lib/issue-reconciler-core.ts, syncFaultCodes with sessionId null). Trips update it too,
// so this is the one place that holds every fault code the car reported, from any source.
// Keep these in line with src/lib/problems.ts (DTC_PREFIX, AI_PREFIX, PENDING_SUFFIX).

const DTC_PREFIX = "dtc:";
const AI_PREFIX = "ai:";
const PENDING_SUFFIX = " (pending)";

export const PROBLEM_STATUS_FILTERS = ["open", "all", "active", "recurred", "resolved", "ignored"] as const;
export type ProblemStatusFilter = typeof PROBLEM_STATUS_FILTERS[number];

export interface ProblemQuery {
  /** Statuses to keep; null means every status. */
  statuses: string[] | null;
  limit: number;
}

/** Defaults to the open problems (active or come back), newest first. */
export function problemQuery(args: Record<string, unknown>): ProblemQuery {
  const status = (PROBLEM_STATUS_FILTERS as readonly string[]).includes(args.status as string)
    ? args.status as ProblemStatusFilter
    : "open";
  const statuses = status === "all" ? null : status === "open" ? ["active", "recurred"] : [status];
  const requested = Math.floor(Number(args.limit));
  const limit = Number.isFinite(requested) && requested > 0 ? Math.min(requested, 100) : 50;
  return { statuses, limit };
}

export interface ProblemRow {
  id: string;
  canonical_key: string;
  title: string;
  severity: string;
  status: string;
  first_seen_at: string;
  last_seen_at: string;
  last_session_id?: string | null;
  resolved_at?: string | null;
  recurrence_count?: number | null;
  details?: { modules?: string[]; meaning?: string; action?: string } | null;
}

/** One problem as the MCP client sees it: what it is, where it came from, and when. */
export function shapeProblem(row: ProblemRow) {
  const kind = row.canonical_key.startsWith(DTC_PREFIX) ? "fault_code" : row.canonical_key.startsWith(AI_PREFIX) ? "ai_warning" : "rule";
  return {
    id: row.id,
    kind,
    ...(kind === "fault_code"
      ? { code: row.canonical_key.slice(DTC_PREFIX.length), pending: row.title.endsWith(PENDING_SUFFIX) }
      : {}),
    title: row.title,
    severity: row.severity,
    status: row.status,
    first_seen_at: row.first_seen_at,
    last_seen_at: row.last_seen_at,
    // Null when it was last seen in a code reading outside a trip.
    last_seen_in_session: row.last_session_id ?? null,
    recurrence_count: row.recurrence_count ?? 0,
    resolved_at: row.resolved_at ?? null,
    ...(row.details?.modules?.length ? { modules: row.details.modules } : {}),
    ...(row.details?.meaning ? { meaning: row.details.meaning } : {}),
    ...(row.details?.action ? { action: row.details.action } : {}),
  };
}
