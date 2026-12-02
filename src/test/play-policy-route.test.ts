import { createHash } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPlayPolicyRoute } from '../../server/play-policy-route';
import { TERMS_VERSION } from '../../shared/play-policy';

const db = vi.hoisted(() => ({ query: vi.fn(), verify: vi.fn() }));
vi.mock('../../server/db', () => ({
  asIdentity: vi.fn((_claims, work) => work({ query: db.query })),
  asServiceTransaction: vi.fn((work) => work({ query: db.query })),
  databaseConfigured: () => true,
}));
vi.mock('../../server/identity', () => ({
  bearerToken: (request: Request) => request.headers.get('Authorization')?.replace('Bearer ', '') ?? '',
  identityFromRequest: (request: Request) => db.verify(request),
}));

const reports = createPlayPolicyRoute('reports');
const terms = createPlayPolicyRoute('terms');
const target = '11111111-1111-4111-8111-111111111111';
const user = '22222222-2222-4222-8222-222222222222';

function request(method: string, body?: object, authenticated = false) {
  return new Request('https://xpeed.test/api/content-reports', {
    method,
    headers: {
      'Content-Type': 'application/json',
      'X-Real-IP': '192.0.2.4',
      ...(authenticated ? { Authorization: 'Bearer fake-id-token' } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
}
beforeEach(() => {
  vi.resetAllMocks();
  db.verify.mockImplementation((request: Request) => request.headers.has('Authorization') ? { sub: 'verified' } : null);
  db.query.mockImplementation(async (query: string) => ({
    rows: query.includes('sim_rate_hit') ? [{ wait: 0 }] : query.includes('current_app_user_id') ? [{ id: user }] : [{ id: target }],
  }));
});

describe('content reports', () => {
  it('rejects unbound targets, unsupported reasons and free-form data before database access', async () => {
    expect((await reports(request('POST', { kind: 'trip_share', target, reason: 'other', details: 'untrusted' }))).status).toBe(400);
    expect((await reports(request('POST', { kind: 'trip_share', target: 'https://external.example', reason: 'other' }))).status).toBe(400);
    expect((await reports(request('POST', { kind: 'trip_share', target, reason: 'made-up' }))).status).toBe(400);
    expect(db.query).not.toHaveBeenCalled();
  });

  it('requires identity and restricts assistant reports to stored assistant replies owned by the caller', async () => {
    const payload = { kind: 'assistant', target, reason: 'hate' };
    expect((await reports(request('POST', payload))).status).toBe(401);
    db.query.mockImplementation(async (query: string) => ({
      rows: query.includes('sim_rate_hit') ? [{ wait: 0 }] : query.includes('current_app_user_id') ? [{ id: user }] : [],
    }));
    expect((await reports(request('POST', payload, true))).status).toBe(404);
    expect(db.query).toHaveBeenCalledWith(expect.stringContaining("c.user_id = $2::uuid AND m.role = 'assistant'"), [target, user]);
    expect(db.query.mock.calls.some(([sql]) => sql.includes('INSERT'))).toBe(false);
  });

  it('rejects a missing, stale or different-account AI trip summary', async () => {
    const payload = { kind: 'trip_summary', target, reason: 'privacy' };
    expect((await reports(request('POST', payload))).status).toBe(401);
    db.query.mockImplementation(async (query: string) => ({
      rows: query.includes('sim_rate_hit') ? [{ wait: 0 }] : query.includes('current_app_user_id') ? [{ id: user }] : [],
    }));
    expect((await reports(request('POST', payload, true))).status).toBe(404);
    const lookup = db.query.mock.calls.find(([sql]) => sql.includes('public.sessions'));
    expect(lookup?.[0]).toContain('user_id = $2::uuid');
    expect(lookup?.[0]).toContain("NULLIF(btrim(gemini_analysis->>'summary'), '') IS NOT NULL");
    expect(lookup?.[0]).toContain("summary->'analysis_outdated' IS DISTINCT FROM 'true'::jsonb");
    expect(lookup?.[1]).toEqual([target, user]);
    expect(db.query.mock.calls.some(([sql]) => sql.includes('INSERT'))).toBe(false);
  });

  it('resolves a valid live racing share hash and stores only its internal ID', async () => {
    const token = 'a'.repeat(43);
    const response = await reports(request('POST', { kind: 'racing_share', target: token, reason: 'spam' }));
    expect(response.status).toBe(201);
    expect(db.query).toHaveBeenCalledWith(expect.stringContaining('public.sim_share_view'), [
      createHash('sha256').update(token).digest('hex'),
    ]);
    expect(db.query).toHaveBeenCalledWith(expect.stringContaining('INSERT INTO public.play_content_reports'), [null, 'racing_share', target, 'spam']);
    expect(JSON.stringify(db.query.mock.calls)).not.toContain(token);
    expect(JSON.stringify(db.query.mock.calls)).not.toContain('192.0.2.4');
  });

  it('rate limits before resolving a target', async () => {
    db.query.mockResolvedValue({ rows: [{ wait: 100 }] });
    const response = await reports(request('POST', { kind: 'trip_share', target, reason: 'spam' }));
    expect(response.status).toBe(429);
    expect(response.headers.get('Retry-After')).toBe('100');
    expect(db.query).toHaveBeenCalledTimes(1);
  });

  it('limits the queue and decisions to app administrators', async () => {
    expect((await reports(request('GET'))).status).toBe(401);
    db.query.mockResolvedValue({ rows: [] });
    expect((await reports(request('GET', undefined, true))).status).toBe(403);
    expect((await reports(request('PATCH', { id: target, decision: 'disable' }, true))).status).toBe(403);
    expect(db.query).toHaveBeenCalledTimes(2);
    expect(db.query.mock.calls.every(([sql]) => sql.includes('is_admin_user'))).toBe(true);
  });
});

describe('terms acceptance', () => {
  it('requires verified identity and affirmative submission of the current version', async () => {
    expect((await terms(request('POST', { version: TERMS_VERSION }))).status).toBe(401);
    expect((await terms(request('POST', { version: 'old' }, true))).status).toBe(400);
    expect(db.query).not.toHaveBeenCalled();

    db.query.mockResolvedValueOnce({ rows: [{ accepted: false }] }).mockResolvedValueOnce({ rows: [{ accepted: true }] });
    expect(await (await terms(request('GET', undefined, true))).json()).toEqual({ version: TERMS_VERSION, accepted: false });
    expect(await (await terms(request('POST', { version: TERMS_VERSION }, true))).json()).toEqual({ version: TERMS_VERSION, accepted: true });
    expect(db.query).toHaveBeenNthCalledWith(1, expect.stringContaining('public.my_play_terms()'), []);
    expect(db.query).toHaveBeenNthCalledWith(2, expect.stringContaining('public.accept_play_terms($1::text)'), [TERMS_VERSION]);
  });
});
