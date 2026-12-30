import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AuthKindError, exchangeBootstrapToken, takeBootstrapToken, takeLinkToken } from '../src/link-auth.js';
import { sidebarGoals } from '../src/loopx/goal-picks.js';
import type { LoopxAttention, LoopxGoal } from '../src/loopx/status.js';

test('takeLinkToken reads ?token= and scrubs it from the rest', () => {
  const found = takeLinkToken('http://x:8796/?token=dummy-a');
  assert.deepEqual(found, { token: 'dummy-a', rest: '/' });
});

test('takeLinkToken reads the fragment (never sent to a server): bare, and the hash route query', () => {
  assert.deepEqual(takeLinkToken('http://x:8796/#token=dummy-a'), { token: 'dummy-a', rest: '/' });
  const routed = takeLinkToken('http://x:8796/#/goals?token=dummy-b');
  assert.deepEqual(routed, { token: 'dummy-b', rest: '/#/goals' });
  const kept = takeLinkToken('http://x:8796/#/goals?x=1&token=dummy-b');
  assert.deepEqual(kept, { token: 'dummy-b', rest: '/#/goals?x=1' });
});

test('a query token wins over a fragment one; an empty token is dropped, not kept', () => {
  assert.equal(takeLinkToken('http://x/?token=dummy-a#token=dummy-b')?.token, 'dummy-a');
  // An empty token param still counts as "a token was here" (the link gets scrubbed) — the
  // capture step is what refuses to keep it.
  assert.equal(takeLinkToken('http://x/?token=')?.token, '');
  assert.equal(takeLinkToken('http://x/#/goals'), null);
});

test('takeBootstrapToken reads #bootstrap=, ?bootstrap=, and #/route?bootstrap= and scrubs the URL', () => {
  assert.deepEqual(takeBootstrapToken('http://127.0.0.1:8796/#bootstrap=wb_abc'), { token: 'wb_abc', rest: '/' });
  assert.deepEqual(takeBootstrapToken('http://127.0.0.1:8796/?bootstrap=wb_abc'), { token: 'wb_abc', rest: '/' });
  assert.deepEqual(takeBootstrapToken('http://127.0.0.1:8796/#/goals?x=1&bootstrap=wb_abc'), { token: 'wb_abc', rest: '/#/goals?x=1' });
  assert.equal(takeBootstrapToken('http://127.0.0.1:8796/#token=wl_abc'), null);
});

test('exchangeBootstrapToken exchanges wb_ token via POST /api/auth/bootstrap/exchange and maps failures', async (ctx) => {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  ctx.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    const { token } = JSON.parse(String(init.body)) as { token: string };
    if (token === 'wb_ok') return Response.json({ token: 'permanent-owner-token', kind: 'permanent' });
    if (token === 'wb_expired') return Response.json({ auth_error: 'bootstrap_expired' }, { status: 401 });
    if (token === 'wb_used') return Response.json({ auth_error: 'bootstrap_invalid' }, { status: 401 });
    if (token === 'wb_remote') return Response.json({ error: 'forbidden' }, { status: 403 });
    return Response.json({ token: 'wl_unexpected' });
  });

  const owner = await exchangeBootstrapToken('wb_ok');
  assert.equal(owner, 'permanent-owner-token');
  assert.equal(calls[0]?.url, '/api/auth/bootstrap/exchange');
  assert.equal(calls[0]?.init.method, 'POST');
  assert.equal(calls[0]?.init.cache, 'no-store');
  assert.equal(calls[0]?.init.mode, 'same-origin');

  await assert.rejects(() => exchangeBootstrapToken('wb_expired'), (err: unknown) =>
    err instanceof AuthKindError && err.reason === 'bootstrap_expired');
  await assert.rejects(() => exchangeBootstrapToken('wb_used'), (err: unknown) =>
    err instanceof AuthKindError && err.reason === 'bootstrap_invalid');
  await assert.rejects(() => exchangeBootstrapToken('wb_remote'), (err: unknown) =>
    err instanceof AuthKindError && err.reason === 'bootstrap_forbidden');
  await assert.rejects(() => exchangeBootstrapToken('wb_bad_payload'), (err: unknown) =>
    err instanceof AuthKindError && err.reason === 'unreachable');
});

const goal = (id: string, over: Partial<LoopxGoal> = {}): LoopxGoal => ({
  goalId: id, parentId: null, title: id, objective: null, status: 'active', activationState: 'active',
  lifecyclePhase: null, updatedAt: null, agents: [], ...over,
});

const attends = (goalId: string, over: Partial<LoopxAttention> = {}): LoopxAttention => ({
  goalId, status: null, waitingOn: null, severity: null, recommendedAction: null,
  nextAction: null, topTodo: null, lastActivityAt: null,
  userTodos: { open: 0, done: 0, total: 0 }, agentTodos: { open: 0, done: 0, total: 0 }, ...over,
});

test('the sidebar picks five at most: pinned first, then needs-you, then recent', () => {
  const goals = [goal('a'), goal('b'), goal('c'), goal('d', { updatedAt: '2026-11-10T00:00:00Z' }), goal('e', { updatedAt: '2026-11-15T00:00:00Z' }), goal('f', { parentId: 'a' }), goal('g', { activationState: 'stopped' })];
  const attention = [attends('c', { userTodos: { open: 2, done: 0, total: 2 } })];
  // No pins: the needs-you one first, then by recency (a stamp beats none); children and stopped never take a slot.
  assert.deepEqual(sidebarGoals(goals, attention, []).map(g => g.goalId), ['c', 'e', 'd', 'a', 'b']);
  // A pin always holds its slot, in pin order, ahead of the rest.
  assert.deepEqual(sidebarGoals(goals, attention, ['b', 'a']).map(g => g.goalId), ['b', 'a', 'c', 'e', 'd']);
  // A pinned goal that stops or disappears loses its slot rather than holding it empty.
  assert.deepEqual(sidebarGoals(goals, attention, ['g', 'gone']).map(g => g.goalId), ['c', 'e', 'd', 'a', 'b']);
});

test('recency falls back through todo activity when the goal itself has no stamp', () => {
  const goals = [goal('quiet'), goal('busy')];
  const attention = [attends('busy', { lastActivityAt: '2026-11-16T00:00:00Z' })];
  assert.deepEqual(sidebarGoals(goals, attention, []).map(g => g.goalId), ['busy', 'quiet']);
});
