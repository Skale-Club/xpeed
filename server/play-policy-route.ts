import { createHash } from 'node:crypto';
import { asIdentity, asServiceTransaction, databaseConfigured } from './db';
import { corsHeaders } from './cors';
import { bearerToken, identityFromRequest, type IdentityOptions } from './identity';
import { REPORT_KINDS, REPORT_REASONS, TERMS_VERSION, isPrivateReport, type ReportKind } from '../shared/play-policy';

const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const SHARE_TOKEN = /^[A-Za-z0-9_-]{22,64}$/;
const MAX_BODY = 512;
const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');

async function readObject(request: Request): Promise<Record<string, unknown> | null> {
  if (request.headers.get('content-type')?.split(';')[0] !== 'application/json') return null;
  try {
    const content = await request.text();
    if (Buffer.byteLength(content) > MAX_BODY) return null;
    const body: unknown = JSON.parse(content);
    return body && typeof body === 'object' && !Array.isArray(body) ? body as Record<string, unknown> : null;
  } catch {
    return null;
  }
}

const accountSql = 'SELECT public.current_app_user_id() AS id';
const targetSql: Record<ReportKind, string> = {
  assistant: `SELECT m.id FROM public.chat_messages m
    JOIN public.chat_conversations c ON c.id = m.conversation_id
    WHERE m.id = $1::uuid AND c.user_id = $2::uuid AND m.role = 'assistant'`,
  trip_summary: `SELECT id FROM public.sessions WHERE id = $1::uuid AND user_id = $2::uuid
    AND jsonb_typeof(gemini_analysis->'summary') = 'string'
    AND NULLIF(btrim(gemini_analysis->>'summary'), '') IS NOT NULL
    AND summary->'analysis_outdated' IS DISTINCT FROM 'true'::jsonb`,
  trip_share: `SELECT id FROM public.shared_reports WHERE id = $1::uuid
    AND (expires_at IS NULL OR expires_at > now())`,
  racing_share: `SELECT id FROM public.sim_shares WHERE token_hash = $1
    AND public.sim_share_view($1) IS NOT NULL`,
};

export function createPlayPolicyRoute(route: 'terms' | 'reports', options: IdentityOptions = {}) {
  return async (request: Request): Promise<Response> => {
    const cors = corsHeaders(request, 'GET, POST, PATCH, OPTIONS');
    const headers = { ...cors, 'Cache-Control': 'no-store' };
    const reply = (status: number, body: unknown, extra: Record<string, string> = {}) =>
      Response.json(body, { status, headers: { ...headers, ...extra } });
    const methods = route === 'terms' ? ['GET', 'POST'] : ['GET', 'POST', 'PATCH'];
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers });
    if (!methods.includes(request.method)) {
      return reply(405, { error: 'method_not_allowed' }, { Allow: methods.join(', ') });
    }
    if (!databaseConfigured()) return reply(503, { error: 'unavailable' });

    const body = request.method === 'GET' ? null : await readObject(request);
    if (request.method !== 'GET' && !body) return reply(400, { error: 'invalid_request' });

    try {
      if (route === 'terms') {
        const claims = await identityFromRequest(request, options);
        if (!claims) return reply(401, { error: 'unauthorized' });
        const accepting = request.method === 'POST';
        if (accepting && (!body || Object.keys(body).length !== 1 || body.version !== TERMS_VERSION)) {
          return reply(400, { error: 'invalid_version' });
        }
        const accepted = await asIdentity(claims, async (client) => {
          const query = accepting
            ? 'SELECT public.accept_play_terms($1::text) AS accepted'
            : 'SELECT public.my_play_terms() AS accepted';
          const result = await client.query<{ accepted: boolean }>(query, accepting ? [TERMS_VERSION] : []);
          return result.rows[0].accepted;
        });
        return reply(accepting && !accepted ? 403 : 200, { version: TERMS_VERSION, accepted });
      }

      if (request.method === 'GET' || request.method === 'PATCH') {
        const claims = await identityFromRequest(request, options);
        if (!claims) return reply(401, { error: 'unauthorized' });
        const admin = await asIdentity(claims, async (client) => {
          const result = await client.query<{ id: string | null }>(
            'SELECT public.current_app_user_id() AS id WHERE public.is_admin_user()',
          );
          return result.rows[0]?.id;
        });
        if (!admin) return reply(403, { error: 'forbidden' });

        if (request.method === 'GET') {
          const reports = await asServiceTransaction(async (client) => {
            const result = await client.query(`SELECT r.id, r.target_kind AS kind, r.target_id AS target,
              r.reason, r.created_at AS "createdAt", s.lap_id AS "lapId", s.session_id AS "sessionId",
              CASE WHEN r.target_kind = 'trip_summary' THEN left(t.gemini_analysis->>'summary', 1600)
              WHEN r.target_kind = 'assistant' THEN (
                SELECT left(string_agg(left(part.value->>'text', 1600), ' '), 1600)
                FROM (
                  SELECT value FROM jsonb_array_elements(
                    CASE WHEN jsonb_typeof(m.parts) = 'array' THEN m.parts ELSE '[]'::jsonb END
                  ) LIMIT 25
                ) AS part WHERE part.value->>'type' = 'text'
              ) END AS excerpt
              FROM public.play_content_reports r
              LEFT JOIN public.sessions t ON r.target_kind = 'trip_summary' AND t.id = r.target_id AND t.user_id = r.reporter_id
              LEFT JOIN public.chat_messages m ON r.target_kind = 'assistant' AND m.id = r.target_id
              LEFT JOIN public.sim_shares s ON r.target_kind = 'racing_share' AND s.id = r.target_id
              WHERE r.status = 'open' ORDER BY r.created_at, r.id LIMIT 50`);
            return result.rows;
          });
          return reply(200, { reports });
        }

        if (!body || Object.keys(body).length !== 2 || typeof body.id !== 'string' || !UUID.test(body.id)
            || (body.decision !== 'dismiss' && body.decision !== 'disable')) {
          return reply(400, { error: 'invalid_request' });
        }
        const { id, decision } = body;
        const changed = await asServiceTransaction(async (client) => {
          const report = await client.query<{ target_kind: ReportKind; target_id: string }>(
            "SELECT target_kind, target_id FROM public.play_content_reports WHERE id = $1 AND status = 'open' FOR UPDATE",
            [id],
          );
          const target = report.rows[0];
          if (!target) return 'missing';
          if (decision === 'disable') {
            if (isPrivateReport(target.target_kind)) return 'invalid';
            if (target.target_kind === 'trip_share') {
              await client.query(`UPDATE public.shared_reports SET expires_at = now()
                WHERE id = $1 AND (expires_at IS NULL OR expires_at > now())`, [target.target_id]);
            } else {
              await client.query('UPDATE public.sim_shares SET revoked_at = now() WHERE id = $1 AND revoked_at IS NULL', [target.target_id]);
            }
          }
          await client.query(`UPDATE public.play_content_reports SET status = $2, reviewed_at = now(), reviewed_by = $3
            WHERE id = $1`, [id, decision === 'disable' ? 'actioned' : 'dismissed', admin]);
          return 'changed';
        });
        if (changed === 'missing') return reply(404, { error: 'not_found' });
        if (changed === 'invalid') return reply(400, { error: 'invalid_decision' });
        return reply(200, { reviewed: true });
      }

      if (!body || Object.keys(body).length !== 3 || typeof body.target !== 'string'
          || !REPORT_KINDS.some((kind) => kind === body.kind) || !REPORT_REASONS.some((reason) => reason === body.reason)) {
        return reply(400, { error: 'invalid_request' });
      }
      const { target, reason } = body;
      const kind = body.kind as ReportKind;
      if (!(kind === 'racing_share' ? SHARE_TOKEN : UUID).test(target)) return reply(400, { error: 'invalid_target' });

      // IP is supplied by the trusted server adapter. The queue stores neither the IP nor the public token.
      const address = request.headers.get('x-real-ip') || 'unknown';
      const privateTarget = isPrivateReport(kind);
      const idToken = privateTarget ? bearerToken(request) : '';
      const claims = idToken ? await identityFromRequest(request, options) : null;
      if (idToken && !claims) return reply(401, { error: 'unauthorized' });
      const reporter = claims
        ? await asIdentity(claims, async (client) => (await client.query<{ id: string | null }>(accountSql)).rows[0].id)
        : null;
      if (privateTarget && !reporter) return reply(401, { error: 'unauthorized' });

      const result = await asServiceTransaction(async (client) => {
        const caller = reporter ? 'account:' + reporter : 'address:' + sha256(address);
        const limited = await client.query<{ wait: number }>(
          'SELECT public.sim_rate_hit($1, 10, 3600) AS wait', ['play-report:' + caller],
        );
        if (limited.rows[0].wait > 0) return { wait: limited.rows[0].wait };
        const key = kind === 'racing_share' ? sha256(target) : target;
        const found = await client.query<{ id: string }>(targetSql[kind], privateTarget ? [key, reporter] : [key]);
        if (!found.rows[0]) return {};
        await client.query(`INSERT INTO public.play_content_reports (reporter_id, target_kind, target_id, reason)
          VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING`, [reporter, kind, found.rows[0].id, reason]);
        return { reported: true };
      });
      if (result.wait) return reply(429, { error: 'too_many_requests' }, { 'Retry-After': String(result.wait) });
      return result.reported ? reply(201, { reported: true }) : reply(404, { error: 'not_found' });
    } catch {
      return reply(503, { error: 'unavailable' });
    }
  };
}
