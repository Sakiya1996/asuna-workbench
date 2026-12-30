import test from 'node:test';
import assert from 'node:assert/strict';
import { McpLinker } from '../plugin/src/mcp-linker.js';
import { mergeReaEnv } from '../plugin/src/tool-installer.js';
import { activate } from '../plugin/main.js';

function makeMcpSim(initialFileServers = {}) {
  const fileObj = { mcpServers: structuredClone(initialFileServers) };
  const runtime = new Map();
  for (const k of Object.keys(fileObj.mcpServers)) runtime.set(k, { name: k, initialized: true, toolCount: k === 'rea' ? 207 : 2 });
  const calls = [];
  const syncRefresh = () => {
    for (const k of [...runtime.keys()]) if (!fileObj.mcpServers[k]) runtime.delete(k);
    for (const k of Object.keys(fileObj.mcpServers)) if (!runtime.has(k)) runtime.set(k, { name: k, initialized: true, toolCount: k === 'rea' ? 207 : 2 });
  };
  const transport = async ({ method, path: p, body }) => {
    calls.push({ method, path: p, body });
    if (method === 'DELETE' && p.startsWith('/api/mcp-servers/')) {
      const n = decodeURIComponent(p.split('/').pop());
      delete fileObj.mcpServers[n];
      return { status: 200, ok: true, body: {} };
    }
    if (method === 'POST' && p === '/api/mcp-client/refresh') { syncRefresh(); return { status: 200, ok: true, body: { success: true } }; }
    if (method === 'GET' && p === '/api/mcp-client/status') return { status: 200, ok: true, body: { servers: [...runtime.values()] } };
    if (method === 'POST' && p.startsWith('/api/mcp-client/reconnect/')) {
      const n = decodeURIComponent(p.split('/').pop());
      if (fileObj.mcpServers[n]) runtime.set(n, { name: n, initialized: true, toolCount: n === 'rea' ? 207 : 2 });
      return { status: 200, ok: true, body: { success: true, servers: [...runtime.values()] } };
    }
    if (method === 'POST' && p === '/api/mcp-servers') {
      if (fileObj.mcpServers[body.name]) return { status: 409, ok: false, body: { error: 'exists' } };
      fileObj.mcpServers[body.name] = structuredClone(body.config);
      return { status: 201, ok: true, body: {} };
    }
    if (method === 'PUT' && p.startsWith('/api/mcp-servers/')) {
      fileObj.mcpServers[body.name] = structuredClone(body.config);
      return { status: 200, ok: true, body: {} };
    }
    return { status: 404, ok: false, body: {} };
  };
  return { fileObj, runtime, transport, calls };
}

const SAMPLE_SERVERS = {
  rea: { command: 'C:/node.exe', args: ['C:/rea.mjs', 'mcp'], env: { JAVA_HOME: 'D:\\jdk25', GHIDRA_INSTALL_DIR: 'C:\\ghidra', REA_JADX_MCP_JAR: 'C:\\j.jar' } },
  aboutsecurity: { url: 'http://127.0.0.1:1337/mcp', transport: 'http' },
};

test('McpLinker suspend backs up full config and disconnects; restore writes config and env back intact', async () => {
  const sim = makeMcpSim(SAMPLE_SERVERS);
  const state = { enabled: false, linkGlobalMcp: true };
  let persisted = 0;
  const ml = new McpLinker({ state, transport: sim.transport, readMcpJson: () => sim.fileObj, onPersistNow: async () => { persisted++; }, sleep: async () => {} });

  await ml.suspend();
  assert.equal(state.mcpSync.phase, 'suspended');
  assert.equal(sim.fileObj.mcpServers.rea, undefined);
  assert.equal(sim.fileObj.mcpServers.aboutsecurity, undefined);
  assert.equal(sim.runtime.size, 0, 'runtime disconnected');
  assert.equal(state.mcpConfigsBackup.rea.env.JAVA_HOME, 'D:\\jdk25');

  // 断开期间修改待恢复 env（走 mergeReaEnv 逻辑）
  const merged = mergeReaEnv(state.mcpConfigsBackup.rea.env, { REA_ANALYSIS_PROVIDER: 'ghidra' });
  state.mcpConfigsBackup.rea = { ...state.mcpConfigsBackup.rea, env: merged };

  const r = await ml.restore();
  assert.equal(r.ok, true);
  assert.equal(state.mcpSync.phase, 'connected');
  assert.equal(state.mcpSync.toolCount, 209);
  assert.equal(sim.fileObj.mcpServers.rea.env.JAVA_HOME, 'D:\\jdk25', 'original env preserved');
  assert.equal(sim.fileObj.mcpServers.rea.env.REA_ANALYSIS_PROVIDER, 'ghidra', 'offline edit applied after restore');
  assert.ok(persisted >= 3);
});

test('McpLinker rapid race: slow restore interrupted by suspend leaves suspended final state (no stale overwrite)', async () => {
  const sim = makeMcpSim(SAMPLE_SERVERS);
  // 预先把 mcp.json 清空模拟“已断开”
  sim.fileObj.mcpServers.rea = undefined;
  delete sim.fileObj.mcpServers.rea;
  delete sim.fileObj.mcpServers.aboutsecurity;
  let releaseReconnect;
  const slowGate = new Promise((r) => { releaseReconnect = r; });
  let firstReconnect = true;
  const wrappedTransport = async (req) => {
    if (req.path.startsWith('/api/mcp-client/reconnect/') && firstReconnect) {
      firstReconnect = false;
      await slowGate;
      return { status: 200, ok: true, body: { servers: [...sim.runtime.values()] } };
    }
    return sim.transport(req);
  };
  const state = { enabled: true, linkGlobalMcp: true, mcpConfigsBackup: structuredClone(SAMPLE_SERVERS), mcpSync: { phase: 'suspended' } };
  const ml = new McpLinker({ state, transport: wrappedTransport, readMcpJson: () => sim.fileObj, sleep: async () => {} });

  const pRestore = ml.restore();
  await new Promise((r) => setTimeout(r, 10));
  const pSuspend = ml.suspend();
  releaseReconnect();
  await Promise.all([pRestore, pSuspend]);
  assert.equal(state.mcpSync.phase, 'suspended', 'latest OFF action wins, stale restore aborted');
  assert.equal(sim.fileObj.mcpServers.rea, undefined);
});

test('Plugin integration: lamp OFF suspends MCPs (in-memory isolated), offline param save writes backup only, lamp ON / wake word restores', async () => {
  const sim = makeMcpSim(SAMPLE_SERVERS);
  const hooks = {}, commands = {};
  const store = new Map();
  store.set('delivery-guard-state-v2', { enabled: false, linkGlobalMcp: true });
  let panelFn;
  const ctx = {
    id: 'delivery-guard', logger: { info() {}, warn() {}, error() {} },
    storage: { local: { async get(k, d) { return store.get(k) ?? d; }, async set(k, v) { store.set(k, structuredClone(v)); }, async delete(k) { store.delete(k); } } },
    settings: { get: (k, d) => d, async update() {} },
    events: { on(n, f) { (hooks[n] ||= []).push(f); return { dispose() {} }; } },
    tools: { register() { return { dispose() {} }; } }, // no unregister -> non-real runtime
    commands: { register(id, d) { commands[id] = d.handler || d; return { dispose() {} }; } },
    ui: { createStatusBarItem() { return { show() {}, dispose() {} }; }, createToolbarButton() { return { dispose() {} }; }, createPanel() { return { onMessage(fn) { panelFn = fn; return { dispose() {} }; }, postMessage() {}, show() {}, toggle() {}, dispose() {} }; }, showNotification() {}, async openExternal() { return true; } },
    chat: { async getActiveThread() { return { id: 't1' }; } },
  };

  let origUpdateCalls = 0;
  const fakeBootstrap = {
    updateReaEnv: async (patch) => { origUpdateCalls++; return patch; },
    applyReverseParams: async function (p) { return this.updateReaEnv({ REA_JADX_HEAP_MIB: String(p.jadxHeapMib) }); },
  };
  // Patch: applyReverseParams should use wrapped bootstrapSvc.updateReaEnv; main wraps bootstrapSvc in-place so `this.updateReaEnv` refers to wrapper when called as method

  const inst = await activate(ctx, {
    absecService: {}, reaService: {}, bootstrapService: fakeBootstrap,
    mcpTransport: sim.transport, mcpReadJson: () => sim.fileObj, startupAlignMs: 60000, jobThrottleMs: 0,
  });

  // Lamp OFF -> ensureAligned(false) suspends
  await inst.mcpLinker.ensureAligned(false);
  assert.equal(sim.fileObj.mcpServers.rea, undefined);

  // Offline param edit via panel action (uses jobs.run async; poll for result)
  await panelFn({ type: 'action', action: 'saveReverseParams', jadxHeap: '6144' });
  for (let i = 0; i < 20 && origUpdateCalls === 0; i++) await new Promise((r) => setTimeout(r, 10));
  // wrapper should have caught it and NOT called origUpdateCalls
  assert.equal(origUpdateCalls, 0, 'offline env write went to backup, did not call PUT API wrapper');
  assert.equal(sim.fileObj.mcpServers.rea, undefined, 'REA MCP stays disconnected while lamp OFF');

  // Toggle lamp ON -> restore runs in background; poll until connected
  await commands.toggleMaster({ threadId: 't1' });
  for (let i = 0; i < 50 && inst.mcpLinker.state.mcpSync?.phase !== 'connected'; i++) await new Promise((r) => setTimeout(r, 20));
  assert.equal(inst.mcpLinker.state.mcpSync.phase, 'connected');
  assert.ok(sim.fileObj.mcpServers.rea);

  // Toggle OFF again -> suspend; then wake word 明日奈 -> re-light and restore MCPs
  await commands.toggleMaster({ threadId: 't1' });
  for (let i = 0; i < 50 && inst.mcpLinker.state.mcpSync?.phase !== 'suspended'; i++) await new Promise((r) => setTimeout(r, 20));
  assert.equal(inst.mcpLinker.state.mcpSync.phase, 'suspended');

  const out = {};
  hooks['chat.message.willSend'].forEach((fn) => fn({ threadId: 't1', content: '明日奈' }, out));
  for (let i = 0; i < 50 && inst.mcpLinker.state.mcpSync?.phase !== 'connected'; i++) await new Promise((r) => setTimeout(r, 20));
  assert.equal(inst.mcpLinker.state.mcpSync.phase, 'connected', 'wake word auto-on also restores MCPs');
  await inst.dispose();
});
