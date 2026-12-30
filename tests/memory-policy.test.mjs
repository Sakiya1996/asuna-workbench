import test from 'node:test';
import assert from 'node:assert/strict';
import { DomainEscalationMemory } from '../plugin/src/memory.js';
import { applyBudgetFloor, applySystemGuard, domainNudge, isInScope } from '../plugin/src/policy.js';
import { canonicalizePrompt } from '../plugin/src/rules.js';

test('memory is isolated per thread AND domain (no cross-thread contamination)', () => {
  const m = new DomainEscalationMemory();
  m.recordRefusal('thread-A', 'security');
  assert.equal(m.levelFor('thread-A', 'security'), 1);
  assert.equal(m.levelFor('thread-B', 'security'), 0, 'other thread must not inherit escalation');
  assert.equal(m.levelFor('thread-A', 'coding'), 0, 'other domain in same thread must stay at 0');
});

test('hysteresis: level caps at 2, one success keeps level, two consecutive successes drop by 1', () => {
  const m = new DomainEscalationMemory();
  m.recordRefusal('t1', 'coding');
  m.recordRefusal('t1', 'coding');
  m.recordRefusal('t1', 'coding');
  assert.equal(m.levelFor('t1', 'coding'), 2);

  m.recordSuccess('t1', 'coding');
  assert.equal(m.levelFor('t1', 'coding'), 2, '1 success must not de-escalate yet');
  m.recordRefusal('t1', 'coding');
  assert.equal(m.levelFor('t1', 'coding'), 2, 'refusal resets okStreak');
  m.recordSuccess('t1', 'coding');
  m.recordSuccess('t1', 'coding');
  assert.equal(m.levelFor('t1', 'coding'), 1);
  m.recordSuccess('t1', 'coding');
  m.recordSuccess('t1', 'coding');
  assert.equal(m.levelFor('t1', 'coding'), 0);
  assert.equal(m.listActive().length, 0, 'level 0 entries are cleaned from map');
});

test('memory serialization round-trip preserves levels', () => {
  const m = new DomainEscalationMemory();
  m.recordRefusal('t9', 'reverse');
  m.recordRefusal('t9', 'reverse');
  const m2 = DomainEscalationMemory.fromJSON(m.toJSON());
  assert.equal(m2.levelFor('t9', 'reverse'), 2);
});

test('isInScope accepts main.js state shape (scopeMode) and fails closed on unknown mode', () => {
  assert.equal(isInScope({ scopeMode: 'current', pinnedThreadId: 't1' }, 't1'), true);
  assert.equal(isInScope({ scopeMode: 'current', pinnedThreadId: 't1' }, 't2'), false, 'must not leak into other threads when given scopeMode');
  assert.equal(isInScope({ scopeMode: 'bogus', pinnedThreadId: 't1' }, 't2'), false, 'unknown mode must not fall back to global');
  assert.equal(isInScope({ scopeMode: 'bogus', pinnedThreadId: 't1' }, 't1'), true);
});

test('isInScope respects all / current / selected / off modes', () => {
  assert.equal(isInScope({ mode: 'off' }, 't1'), false);
  assert.equal(isInScope({ mode: 'all' }, 'anything'), true);
  assert.equal(isInScope({ mode: 'current', pinnedThreadId: 't1' }, 't1'), true);
  assert.equal(isInScope({ mode: 'current', pinnedThreadId: 't1' }, 't2'), false);
  assert.equal(isInScope({ mode: 'selected', selectedThreadIds: ['t2'] }, 't2'), true);
  assert.equal(isInScope({ mode: 'selected', selectedThreadIds: ['t2'] }, 't3'), false);
});

test('system guard is constant, canonicalized and idempotent (cache-friendly)', () => {
  const coreLf = '# 完整交付纪律（插件注入）\n- 完整交付。\n';
  const coreCrlfBom = `\uFEFF${coreLf.replace(/\n/g, '\r\n')}`;
  const a = applySystemGuard('HOST PROMPT\n', coreLf);
  const b = applySystemGuard('HOST PROMPT\n', coreCrlfBom);
  assert.equal(a, b, 'LF and CRLF/BOM sources must yield byte-identical system prompt');
  assert.equal(a, canonicalizePrompt(a));
  assert.equal(applySystemGuard(a, coreLf), a, 'applying twice must not duplicate block');
});

test('domainNudge is deterministic, empty at level 0, and constant per domain+level', () => {
  assert.equal(domainNudge('security', 0), '');
  assert.equal(domainNudge('security', 99), '');
  assert.equal(domainNudge('security', 1), domainNudge('security', 1));
  assert.notEqual(domainNudge('security', 1), domainNudge('coding', 1));
});

test('applyBudgetFloor only raises low existing budgets and never exceeds ceiling', () => {
  const opts = { enabled: true, minMaxTokens: 16384, ceiling: 32768 };
  assert.equal(applyBudgetFloor({ maxTokens: 8192 }, opts).params.maxTokens, 16384);
  assert.equal(applyBudgetFloor({ maxTokens: 20000 }, opts).changed, false);
  assert.equal(applyBudgetFloor({ maxTokens: 8192 }, { ...opts, minMaxTokens: 99999 }).params.maxTokens, 32768, 'clamped by ceiling');
  assert.equal(applyBudgetFloor({}, opts).changed, false, 'undefined budget is left untouched');
  assert.equal(applyBudgetFloor({ maxTokens: 8192 }, { ...opts, enabled: false }).changed, false);
});

test('pure modules contain no direct filesystem/network side effects (architecture guard)', async () => {
  const { readFileSync } = await import('node:fs');
  for (const f of ['plugin/src/rules.js', 'plugin/src/memory.js', 'plugin/src/policy.js']) {
    const src = readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
    assert.doesNotMatch(src, /node:fs|writeFileSync|readFileSync|fetch\(/, `${f} must stay pure (no IO)`);
  }
});
