// xpeed-mcp list_problems: a "Read car fault codes" reading only reaches the car's problem list
// (vehicle_issues), never a session, so this tool is how an MCP client sees it.
import { describe, expect, it } from 'vitest';
import { problemQuery, shapeProblem, type ProblemRow } from '../../supabase/functions/xpeed-mcp/problems';
import { AI_PREFIX, DTC_PREFIX, PENDING_SUFFIX } from './problems';

const row = (over: Partial<ProblemRow>): ProblemRow => ({
  id: 'i1', canonical_key: `${DTC_PREFIX}P0455`, title: 'P0455', severity: 'serious', status: 'active',
  first_seen_at: '2026-10-30T21:32:31Z', last_seen_at: '2026-12-28T14:00:00Z', ...over,
});

describe('list_problems query', () => {
  it('shows the open problems by default', () => {
    expect(problemQuery({})).toEqual({ statuses: ['active', 'recurred'], limit: 50 });
    expect(problemQuery({ status: 'nonsense', limit: 'x' })).toEqual({ statuses: ['active', 'recurred'], limit: 50 });
  });
  it('takes every status, or one', () => {
    expect(problemQuery({ status: 'all' }).statuses).toBeNull();
    expect(problemQuery({ status: 'resolved' }).statuses).toEqual(['resolved']);
  });
  it('caps the limit', () => {
    expect(problemQuery({ limit: 500 }).limit).toBe(100);
    expect(problemQuery({ limit: 0 }).limit).toBe(50);
    expect(problemQuery({ limit: 7.9 }).limit).toBe(7);
  });
});

describe('list_problems items', () => {
  it('names the code of a reading taken outside a trip', () => {
    const p = shapeProblem(row({ last_session_id: null, details: { modules: ['7E0'] } }));
    expect(p).toMatchObject({ kind: 'fault_code', code: 'P0455', pending: false, last_seen_in_session: null, modules: ['7E0'], recurrence_count: 0 });
  });
  it('marks a pending code with the same suffix the app writes', () => {
    expect(shapeProblem(row({ canonical_key: `${DTC_PREFIX}P0171`, title: `P0171${PENDING_SUFFIX}` }))).toMatchObject({ code: 'P0171', pending: true });
  });
  it('tells AI warnings and rules apart from fault codes', () => {
    const ai = shapeProblem(row({ canonical_key: `${AI_PREFIX}coolant`, title: 'Coolant', details: { meaning: 'm', action: 'a' } }));
    expect(ai).toMatchObject({ kind: 'ai_warning', meaning: 'm', action: 'a' });
    expect(ai).not.toHaveProperty('code');
    expect(shapeProblem(row({ canonical_key: 'low_voltage', title: 'Low voltage' })).kind).toBe('rule');
  });
});
