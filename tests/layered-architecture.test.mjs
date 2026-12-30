import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { JobRunner } from '../plugin/src/jobs.js';
import { TargetGuideController } from '../plugin/src/target-guide.js';
import { PanelBridge, readToolEnvFromDisk } from '../plugin/src/panel-bridge.js';
import { buildPanelHtml } from '../plugin/src/panel-html.js';
import { activate } from '../plugin/main.js';

function makeCtx(storageSetCounter) {
  const hooks = {}, tools = {}, commands = {};
  const store = new Map();
  let panelFn;
  const ctx = {
    id: 'delivery-guard', logger: { info() {}, warn() {}, error() {} },
    storage: { local: {
      async get(k, d) { return store.has(k) ? store.get(k) : d; },
      async set(k, v) { if (storageSetCounter) storageSetCounter.n++; store.set(k, structuredClone(v)); },
      async delete(k) { store.delete(k); },
    } },
    settings: { get: (k, d) => d, async update() {} },
    events: { on(n, fn) { (hooks[n] ||= []).push(fn); return { dispose() {} }; } },
    tools: { register(id, def) { tools[id] = def; return { dispose() {} }; } },
    commands: { register(id, def) { commands[id] = def.handler || def; return { dispose() {} }; } },
    ui: {
      createStatusBarItem() { return { show() {}, dispose() {} }; }, createToolbarButton() { return { dispose() {} }; },
      createPanel() { return { html: '', onMessage(fn) { panelFn = fn; return { dispose() {} }; }, postMessage() {}, show() {}, toggle() {}, dispose() {} }; },
      showNotification() {}, showWarning() {}, async openExternal() { return true; },
    },
    chat: { async getActiveThread() { return { id: 't1' }; } },
  };
  return { ctx, hooks, tools, commands, emitPanel: (m) => panelFn(m) };
}

test('L3 JobRunner: busy rejects concurrent run with explicit busy flag; dispose suppresses onSettled', async () => {
  let busyCount = 0, settledCount = 0, ranSecond = false;
  let release;
  const gate = new Promise((r) => { release = r; });
  const jr = new JobRunner({ throttleMs: 0, onBusy: () => busyCount++, onSettled: async () => { settledCount++; } });
  const p1 = jr.run('job1', async () => { await gate; return { ok: true }; });
  const p2 = await jr.run('job2', async () => { ranSecond = true; return {}; });
  assert.deepEqual(p2, { started: false, busy: true });
  assert.equal(ranSecond, false);
  assert.equal(busyCount, 1);
  jr.dispose(); // 任务还在运行时就关闭插件
  release();
  const r1 = await p1;
  assert.equal(r1.disposed, true);
  assert.equal(settledCount, 0, 'after-job doctor/refresh callback NOT invoked after dispose');
});

test('Plugin master toggle double-race: two rapid concurrent toggleMaster calls end OFF; dispose stops further storage writes', async () => {
  const counter = { n: 0 };
  const m = makeCtx(counter);
  const inst = await activate(m.ctx, { absecService: {}, reaService: {}, bootstrapService: {} });
  await Promise.all([m.commands.toggleMaster({ threadId: 't1' }), m.commands.toggleMaster({ threadId: 't1' })]);
  const snap = await m.commands.status();
  assert.equal(snap.enabled, false, 'two rapid toggles cancel cleanly (no stale async race)');

  await inst.dispose();
  const afterDisposeCount = counter.n;
  // 模拟晚到的系统钩子或残留逻辑尝试 persist：关闭后不得再写 storage
  m.hooks['chat.system.transform'].forEach((fn) => fn({ threadId: 't1' }, { systemPrompt: 'x' }));
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(counter.n, afterDisposeCount, 'no storage writes after dispose completes');
});

test('L3 TargetGuideController: newer search supersedes older slow response and dispose cancels in-flight', async () => {
  let resolveSlow;
  const slowP = new Promise((r) => { resolveSlow = r; });
  const fakeAb = {
    search: async ({ query }) => {
      if (query === 'SQL注入') { await slowP; return { ok: true, total: 99, items: [{ id: 1, type: 'skill', name: 'old-slow', description: '' }] }; }
      return { ok: true, total: 1, items: [{ id: 2, type: 'skill', name: 'new-fast', description: '' }] };
    },
  };
  const g = new TargetGuideController({ absecService: fakeAb, isMasterOn: () => true });
  const pSlow = g.search('http://t.local/login'); // SQL注入 search will block on slowP
  await new Promise((r) => setTimeout(r, 10));
  const pFast = g.search('Nacos');
  await pFast;
  resolveSlow();
  await pSlow;
  const allNames = JSON.stringify(g.data.groups);
  assert.ok(!allNames.includes('old-slow'), 'stale slow search results discarded');
  assert.equal(g.data.loading, false);

  const g2 = new TargetGuideController({ absecService: { search: async () => { await slowP; return { ok: true, items: [] }; } }, isMasterOn: () => true });
  const p2 = g2.search('http://t.local/login');
  g2.dispose();
  const r2 = await p2;
  assert.equal(r2.superseded, true);
  assert.deepEqual(g2.data.groups, [], 'disposed controller ignores late results');
});

test('PanelBridge: toolEnv cached without sync disk read per snapshot; bootstrap auto scan uses 30s TTL', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dg-bridge-'));
  try {
    const mcpFile = path.join(dir, 'mcp.json');
    fs.writeFileSync(mcpFile, JSON.stringify({ mcpServers: { rea: { env: { REA_ANALYSIS_PROVIDER: 'ghidra' } } } }));
    let detectCalls = 0;
    const guardStub = { lastAutoPick: '', lastTacticVerdict: null, memory: { listActive: () => [] }, dryMemory: { listActive: () => [] }, recentVerdicts: [], telemetryPatch: () => ({}) };
    const pb = new PanelBridge({
      pluginVersion: 'test', contextId: 'delivery-guard', mcpJsonPath: mcpFile,
      state: { enabled: false, scopeMode: 'current', selectedThreadIds: [], customNudges: {}, customTactics: {}, stats: {} },
      guard: guardStub,
      guide: { data: {} },
      jobs: { task: { logs: [], running: false } },
      view: { snapshotIntegrations: () => ({}), snapshotSearch: () => ({}) },
      bootstrapService: { detectTools: async () => { detectCalls++; return { node: { ready: true } }; } },
      getSetting: (k, d) => d,
      icons: { lampOn: '', lampOff: '', toolbarOn: '', toolbarOff: '' },
    });
    assert.equal(pb.snapshot().toolEnv.REA_ANALYSIS_PROVIDER, 'ghidra');
    // 改磁盘 mcp.json，但未调 refreshToolEnv 时快照仍用缓存
    fs.writeFileSync(mcpFile, JSON.stringify({ mcpServers: { rea: { env: { REA_ANALYSIS_PROVIDER: 'ida' } } } }));
    assert.equal(pb.snapshot().toolEnv.REA_ANALYSIS_PROVIDER, 'ghidra');
    pb.refreshToolEnv();
    assert.equal(pb.snapshot().toolEnv.REA_ANALYSIS_PROVIDER, 'ida');
    assert.equal(readToolEnvFromDisk(mcpFile).REA_ANALYSIS_PROVIDER, 'ida');

    // 自动扫描 TTL 缓存：两次非 force 调用只扫一次，force 强制重扫
    await pb.refreshBootstrapStatus(false);
    await pb.refreshBootstrapStatus(false);
    assert.equal(detectCalls, 1, 'TTL cached auto scan avoids repeated child-process spawns');
    await pb.refreshBootstrapStatus(true);
    assert.equal(detectCalls, 2);
    pb.dispose();

    // 静态预设文案不再塞进每次 state 快照；HTML 内含 __DG_STATIC__
    const snapKeys = Object.keys(pb.snapshot());
    assert.ok(!snapKeys.includes('nudgeDefaults') && !snapKeys.includes('reverseProfilesText') && !snapKeys.includes('tacticProfilesText'));
    const html = buildPanelHtml();
    assert.ok(html.includes('window.__DG_STATIC__ = {') && html.includes('id="page-pentest"') && html.includes('id="targetGuideInput"'));
    assert.ok(html.includes('::-webkit-scrollbar-button') && html.includes('.tabs::-webkit-scrollbar'));
    console.log('    [metric] slim state snapshot JSON bytes =', Buffer.byteLength(JSON.stringify(pb.snapshot())), '(static maps removed; cache in place)');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
