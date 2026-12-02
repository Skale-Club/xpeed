import { describe, expect, it, vi } from 'vitest';
import { ACCOUNT_DELETION_BODY_BYTES, createAccountDeletionRoute } from '../../server/account-deletion-route';

const mock = vi.hoisted(() => ({
  identity: vi.fn(), result: vi.fn(),
}));
vi.mock('../../server/identity', () => ({ identityFromRequest: mock.identity }));
vi.mock('../../server/db', () => ({
  databaseConfigured: () => true,
  asIdentity: (claims: unknown, run: (client: unknown) => unknown) => run({
    query: (sql: string, params: unknown[]) => mock.result(claims, sql, params),
  }),
}));

describe('account deletion request API', () => {
  const endpoint = 'https://xpeed.skale.club/api/account/deletion';
  const origin = 'https://xpeed.skale.club';
  const route = createAccountDeletionRoute();
  const submit = (requestOrigin = origin, payload: unknown = { confirmation: 'delete-xpeed-account' }) =>
    route(new Request(endpoint, { method: 'POST', headers: { 'content-type': 'application/json', origin: requestOrigin, authorization: 'Bearer test' },
      body: JSON.stringify(payload) }));

  it('rejects unsupported origins and methods and supports the installed Android app', async () => {
    const refused = await submit('https://unrelated.example');
    expect(refused.status).toBe(403);
    expect(refused.headers.has('Access-Control-Allow-Origin')).toBe(false);
    const get = await route(new Request(endpoint));
    expect([get.status, get.headers.get('Allow')]).toEqual([405, 'POST, OPTIONS']);
    const native = await route(new Request(endpoint, { method: 'OPTIONS', headers: { origin: 'https://localhost' } }));
    expect([native.status, native.headers.get('Access-Control-Allow-Origin')]).toEqual([204, 'https://localhost']);
  });

  it('requires credentials, exact confirmation, and a bounded JSON payload', async () => {
    mock.identity.mockResolvedValueOnce(null);
    expect((await submit()).status).toBe(401);
    mock.identity.mockResolvedValue({ sub: 'verified' });
    expect((await submit(origin, { confirmation: 'yes' })).status).toBe(400);
    expect((await submit(origin, { confirmation: 'delete-xpeed-account', userId: 'other' })).status).toBe(400);
    expect((await submit(origin, 'x'.repeat(ACCOUNT_DELETION_BODY_BYTES))).status).toBe(413);
    expect((await route(new Request(endpoint, { method: 'POST', body: 'test' }))).status).toBe(415);
    expect(mock.result).not.toHaveBeenCalled();
  });

  it('calls the owner-scoped request function and distinguishes queue, rate and missing accounts', async () => {
    mock.identity.mockResolvedValue({ sub: 'verified' });
    mock.result.mockResolvedValueOnce({ rows: [{ receipt: { id: 'existing', status: 'pending' } }] });
    const accepted = await submit();
    expect(accepted.status).toBe(202);
    expect(accepted.headers.get('Cache-Control')).toContain('no-store');
    expect(await accepted.json()).toEqual({ id: 'existing', status: 'pending' });
    expect(mock.result).toHaveBeenCalledWith({ sub: 'verified' }, 'SELECT public.request_account_deletion($1) AS receipt', ['delete-xpeed-account']);
    mock.result.mockResolvedValueOnce({ rows: [{ receipt: null }] });
    expect((await submit()).status).toBe(403);
    mock.result.mockResolvedValueOnce({ rows: [{ receipt: { wait: 20 } }] });
    const limited = await submit();
    expect([limited.status, limited.headers.get('Retry-After')]).toEqual([429, '20']);
  });
});
