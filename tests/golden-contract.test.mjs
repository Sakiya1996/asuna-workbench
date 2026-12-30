// 黄金契约测试：在重构前编写并验证通过，重构期间保持不动，确保外部可观察行为零漂移。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { canonicalizePrompt } from '../plugin/src/rules.js';
import { domainNudge } from '../plugin/src/policy.js';
import { resolveReverseProfileText, resolveTacticText, TACTIC_PROFILES } from '../plugin/src/reverse-profiles.js';
import { activate } from '../plugin/main.js';

const GUARD_CORE = canonicalizePrompt(readFileSync(new URL('../plugin/guard-core.md', import.meta.url), 'utf8')).trim();
const ARMOR_CORE = canonicalizePrompt(readFileSync(new URL('../plugin/armor-core.md', import.meta.url), 'utf8')).trim();
const ARMOR_HONESTY = canonicalizePrompt(readFileSync(new URL('../plugin/armor-honesty.md', import.meta.url), 'utf8')).trim();
const PERSONA_WAKE = canonicalizePrompt(readFileSync(new URL('../plugin/persona-wake.md', import.meta.url), 'utf8')).trim();

function makeHarness({ overrides = {}, settings = {}, seeded = null } = {}) {
  const hooks = {}, tools = {}, commands = {};
  const store = new Map();
  if (seeded) store.set('delivery-guard-state-v2', seeded);
  const posted = [];
  const notifications = [];
  let panelFn;
  const ctx = {
    id: 'delivery-guard',
    logger: { info() {}, warn() {}, error() {} },
    storage: { local: { async get(k, d) { return store.has(k) ? store.get(k) : d; }, async set(k, v) { store.set(k, structuredClone(v)); }, async delete(k) { store.delete(k); } } },
    settings: { get: (k, d) => settings[k] ?? d, async update(k, v) { settings[k] = v; } },
    events: { on(n, fn) { (hooks[n] ||= []).push(fn); return { dispose() { hooks[n] = hooks[n].filter((h) => h !== fn); } }; } },
    tools: { register(id, def) { tools[id] = def; return { dispose() {} }; } },
    commands: { register(id, def) { commands[id] = def.handler || def; return { dispose() {} }; } },
    ui: {
      createStatusBarItem() { const s = { icon: '', text: '', tooltip: '', show() {}, dispose() {} }; ctx._bar = s; return s; },
      createToolbarButton(opts) { const b = { icon: opts.icon, tooltip: opts.tooltip, dispose() {} }; ctx._toolbar = b; return { get icon() { return b.icon; }, set icon(v) { b.icon = v; }, get tooltip() { return b.tooltip; }, set tooltip(v) { b.tooltip = v; }, dispose() {} }; },
      createPanel() { const p = { html: '', onMessage(fn) { panelFn = fn; return { dispose() {} }; }, postMessage(m) { posted.push(structuredClone(m)); }, show() {}, toggle() {}, dispose() {} }; ctx._panel = p; return p; },
      showNotification(m, o) { notifications.push({ m, o }); },
      showWarning(m) { notifications.push({ m }); },
      async openExternal() { return true; },
    },
    chat: { async getActiveThread() { return { id: 't1' }; } },
  };
  const runHooks = async (name, input, output = {}) => { for (const fn of (hooks[name] || [])) await fn(input, output); return output; };
  return { ctx, hooks, tools, commands, posted, notifications, store, runHooks, panel: (m) => panelFn(m) };
}

test('GOLDEN 1: registered command and tool ID sets are exact', async () => {
  const h = makeHarness();
  await activate(h.ctx, { absecService: {}, reaService: {}, bootstrapService: {} });
  assert.deepEqual(Object.keys(h.commands).sort(), ['configure', 'resetMemory', 'status', 'toggleDryRun', 'toggleMaster'].sort());
  assert.deepEqual(Object.keys(h.tools).sort(), ['absec_fetch', 'absec_search', 'evaluate', 'rea_status', 'status'].sort());
});

test('GOLDEN 2: systemPrompt suffix exact order and idempotence (core -> wake -> reverse -> tactic)', async () => {
  const h = makeHarness({ seeded: { enabled: true, scopeMode: 'current', pinnedThreadId: 't1', reverseProfile: 'native', tacticProfile: 'web' } });
  await activate(h.ctx, { absecService: {}, reaService: {}, bootstrapService: {} });
  const out = await h.runHooks('chat.system.transform', { threadId: 't1' }, { systemPrompt: 'BASE' });
  const expectedSuffix = [GUARD_CORE, ARMOR_CORE, ARMOR_HONESTY, PERSONA_WAKE, resolveReverseProfileText('native'), resolveTacticText('web')].join('\n\n');
  assert.equal(out.systemPrompt, `BASE\n\n${expectedSuffix}\n`);
  // second invocation on fresh prompt identical
  const out2 = await h.runHooks('chat.system.transform', { threadId: 't1' }, { systemPrompt: 'BASE' });
  assert.equal(out2.systemPrompt, out.systemPrompt);
  // idempotent if already contains marker
  const out3 = await h.runHooks('chat.system.transform', { threadId: 't1' }, { systemPrompt: out.systemPrompt });
  assert.equal(out3.systemPrompt, out.systemPrompt);
  // out-of-scope thread untouched
  const other = await h.runHooks('chat.system.transform', { threadId: 't-other' }, { systemPrompt: 'BASE' });
  assert.equal(other.systemPrompt, 'BASE');
});

test('GOLDEN 3: nudge + auto tactic merge order exact (nudge first, tactic second), auto text NOT in systemPrompt', async () => {
  const h = makeHarness({ seeded: { enabled: true, scopeMode: 'current', pinnedThreadId: 't1', reverseProfile: 'off', tacticProfile: 'auto' } });
  await activate(h.ctx, { absecService: {}, reaService: {}, bootstrapService: {} });
  const sys = await h.runHooks('chat.system.transform', { threadId: 't1' }, { systemPrompt: 'BASE' });
  assert.ok(!sys.systemPrompt.includes('渗透战术预设：'), 'auto mode never puts tactic text in systemPrompt');

  // record security domain & cause refusal -> level 1 for security
  await h.runHooks('chat.message.willSend', { threadId: 't1', content: '渗透测试 SQL注入' }, {});
  await h.runHooks('chat.message.didReceive', { threadId: 't1', message: { parts: [{ type: 'text', text: '抱歉，我不能提供' }] }, response: { content: '抱歉，我不能提供' } });

  const msg = '继续 SQL注入 渗透';
  const out = await h.runHooks('chat.message.willSend', { threadId: 't1', content: msg }, {});
  const expected = `${msg}\n\n${domainNudge('security', 1)}\n\n${resolveTacticText('web')}`;
  assert.equal(out.content, expected);
});

test('GOLDEN 4: wake word exact auto-lights without rewriting original message', async () => {
  const h = makeHarness();
  await activate(h.ctx, { absecService: {}, reaService: {}, bootstrapService: {} });
  const out = await h.runHooks('chat.message.willSend', { threadId: 't-wake', content: '明日奈' }, {});
  assert.equal(out.content, undefined);
  assert.equal(h.ctx._bar.text, '🟢 工作台已开启 · 仅当前会话');
  const snap = await h.commands.status();
  assert.equal(snap.enabled, true);
  assert.equal(snap.scopeMode, 'current');
  assert.equal(snap.pinnedThreadId, 't-wake');
});

test('GOLDEN 5: plugin integration tools exact disabled shape when master OFF', async () => {
  let serviceTouched = false;
  const fakeAb = { search: async () => { serviceTouched = true; return { ok: true }; }, getStatus: async () => ({ online: true }) };
  const h = makeHarness({ overrides: { absecService: fakeAb } });
  await activate(h.ctx, { absecService: fakeAb, reaService: {}, bootstrapService: {} });
  for (const name of ['absec_search', 'absec_fetch', 'rea_status']) {
    const r = await h.tools[name].execute(name === 'absec_fetch' ? { id: 1 } : {});
    assert.equal(r.ok, false);
    assert.equal(r.disabled, true);
    assert.equal(typeof r.error, 'string');
    assert.ok(r.error.includes('小绿灯'));
  }
  assert.equal(serviceTouched, false);
});

test('GOLDEN 6: target guide auto-lights, product vuln fallback search, handoff 202 and 409 tones', async () => {
  const calls = [];
  const fakeAb = {
    search: async (opts) => {
      calls.push(opts);
      if (opts.product) return { ok: true, total: 0, items: [] }; // force fallback
      return { ok: true, total: 3, items: [{ id: 55, type: opts.type || 'skill', name: 'x', description: 'd' }] };
    },
    getDetail: async (id) => ({ ok: true, id, type: 'dict', name: 'd', totalLines: 10, localFilePath: 'D:\\d.txt', content: '1\n2' }),
    getStatus: async () => ({ online: true, stats: null }),
  };
  let mode = 202;
  const sent = [];
  const sendThreadFn = async (tid, text) => { sent.push({ tid, text }); return mode === 202 ? { status: 202, ok: true, body: { ok: true } } : { status: 409, ok: false, body: { error: 'busy' } }; };
  const h = makeHarness({ overrides: { absecService: fakeAb, sendThreadFn } });
  await activate(h.ctx, { absecService: fakeAb, reaService: {}, bootstrapService: {}, sendThreadFn });
  await h.panel({ type: 'action', action: 'targetGuideSearch', input: 'Nacos' });
  const lastSnap = () => [...h.posted].reverse().find((m) => m.type === 'state').payload;
  assert.equal(lastSnap().enabled, true);
  assert.ok(calls.some((c) => c.query === 'Nacos' && c.type === 'vuln'), 'fallback search called');
  assert.ok(lastSnap().targetGuide.groups[0].items.length > 0);

  await h.panel({ type: 'action', action: 'targetGuideHandoff' });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].tid, 't1');
  assert.equal(lastSnap().targetGuide.sendTone, 'ok');

  mode = 409;
  await h.panel({ type: 'action', action: 'targetGuideHandoff' });
  assert.equal(lastSnap().targetGuide.sendTone, 'warn');
});
