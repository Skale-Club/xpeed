import { refuse, reply } from '../api/sim/_shared';
import { corsHeaders } from './cors';
import { asIdentity, databaseConfigured, type getPool } from './db';
import { identityFromRequest, type IdentityOptions } from './identity';

export const ACCOUNT_DELETION_BODY_BYTES = 256;
const confirmation = 'delete-xpeed-account';

export function createAccountDeletionRoute(options: IdentityOptions & { pool?: ReturnType<typeof getPool> } = {}) {
  return async (request: Request): Promise<Response> => {
    const origin = request.headers.get('origin');
    const sameOrigin = new URL(request.url).origin;
    const cors = corsHeaders(request, 'POST, OPTIONS', [sameOrigin]);
    const deny = (status: number, error: string, headers: Record<string, string> = {}) =>
      refuse({ error }, status, status === 429 || status === 503, { ...cors, ...headers });

    if (origin && !cors['Access-Control-Allow-Origin']) return deny(403, 'origin_rejected');
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    if (request.method !== 'POST') return deny(405, 'method_not_allowed', { Allow: 'POST, OPTIONS' });
    if (request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
      return deny(415, 'expected_json');
    }
    if (Number(request.headers.get('content-length')) > ACCOUNT_DELETION_BODY_BYTES) return deny(413, 'too_large');

    const claims = await identityFromRequest(request, options);
    if (!claims) return deny(401, 'unauthorized');
    const body = await request.arrayBuffer().catch(() => null);
    if (!body) return deny(400, 'invalid_confirmation');
    if (body.byteLength > ACCOUNT_DELETION_BODY_BYTES) return deny(413, 'too_large');
    try {
      const data = JSON.parse(new TextDecoder().decode(body));
      if (!data || Object.keys(data).length !== 1 || data.confirmation !== confirmation) {
        return deny(400, 'invalid_confirmation');
      }
    } catch { return deny(400, 'invalid_confirmation'); }

    if (!options.pool && !databaseConfigured()) return deny(503, 'unavailable');
    try {
      const result = await asIdentity(claims, (client) => client.query(
        'SELECT public.request_account_deletion($1) AS receipt', [confirmation],
      ), options.pool);
      const receipt = result.rows[0]?.receipt;
      if (!receipt) return deny(403, 'account_required');
      if (receipt.wait > 0) return deny(429, 'too_many_requests', { 'Retry-After': String(receipt.wait) });
      return reply(receipt, 202, cors);
    } catch {
      console.error(JSON.stringify({ event: 'account_deletion_request_failed' }));
      return deny(503, 'unavailable');
    }
  };
}
