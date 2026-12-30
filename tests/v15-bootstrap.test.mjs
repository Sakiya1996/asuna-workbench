import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { downloadWithFallback } from '../plugin/src/download.js';
import { BootstrapService, JADX_OFFICIAL } from '../plugin/src/bootstrap.js';
import { activate } from '../plugin/main.js';

function makeStreamResponse(chunks, ok = true, status = 200) {
  return {
    ok, status,
    headers: { get: () => String(chunks.reduce((a, c) => a + c.length, 0)) },
    body: (async function* () { for (const c of chunks) yield Buffer.from(c); })(),
  };
}

test('downloadWithFallback rotates to next source on failure and cleans up .part', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dg-dl-'));
  try {
    const dest = path.join(dir, 'out.bin');
    const sources = [
      { label: '坏源1', url: 'https://bad1' },
      { label: '好源2', url: 'https://good2' },
    ];
    const fetchImpl = async (url) => {
      if (url === 'https://bad1') return { ok: false, status: 502, headers: { get: () => '0' } };
      return makeStreamResponse([Buffer.from('hello-'), Buffer.from('world')]);
    };
    const events = [];
    const r = await downloadWithFallback({ sources, destPath: dest, fetchImpl, fsPromises: fs.promises, onProgress: (e) => events.push(e) });
    assert.equal(r.sourceLabel, '好源2');
    assert.equal(fs.readFileSync(dest, 'utf8'), 'hello-world');
    assert.equal(fs.existsSync(dest + '.part'), false);
    assert.ok(events.some((e) => e.phase === 'source-failed'));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('JADX official metadata carries 64-hex sha256 and exact repo/version', () => {
  assert.equal(JADX_OFFICIAL.version, '0.7.1');
  assert.match(JADX_OFFICIAL.sha256, /^[0-9a-f]{64}$/);
  assert.equal(JADX_OFFICIAL.repo, '1013503897/jadx-headless-mcp');
});

function makeBootstrapMockFsEnv(dir, extraFetch = {}) {
  const mcpPath = path.join(dir, 'mcp.json');
  fs.writeFileSync(mcpPath, JSON.stringify({ mcpServers: { rea: { command: 'node.exe', args: ['old-rea.mjs', 'mcp'], env: { JAVA_HOME: 'D:/jdk25', KEEP_ME: '1' } } } }));
  const state = { puts: [] };
  const fetchImpl = async (url, opts = {}) => {
    const u = String(url);
    if (extraFetch[u]) return extraFetch[u](opts);
    if (u.endsWith('/api/mcp-servers/rea') && opts?.method === 'PUT') {
      const body = JSON.parse(opts.body);
      state.puts.push(body);
      // 模拟官方接口写入 mcp.json 文件
      const cur = JSON.parse(fs.readFileSync(mcpPath, 'utf8'));
      cur.mcpServers.rea = body.config;
      fs.writeFileSync(mcpPath, JSON.stringify(cur));
      return { ok: true, json: async () => body };
    }
    if (u.includes('/api/mcp-client/reconnect/rea')) return { ok: true, json: async () => ({ success: true }) };
    if (u.endsWith('/api/mcp-client/status')) return { ok: true, json: async () => ({ servers: [{ name: 'rea', initialized: true }] }) };
    throw new Error('unexpected url ' + u);
  };
  return { mcpPath, state, fetchImpl };
}

test('updateReaEnv merges env via official PUT, preserves keys and deletes null keys', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dg-env-'));
  try {
    const m = makeBootstrapMockFsEnv(dir);
    const svc = new BootstrapService({ root: path.join(dir, 'tc'), mcpJsonPath: m.mcpPath, fetchImpl: m.fetchImpl, sleep: async () => {} });
    const env = await svc.updateReaEnv({ REA_ADB_PATH: 'D:/new/adb.exe', JAVA_HOME: null });
    assert.equal(env.REA_ADB_PATH, 'D:/new/adb.exe');
    assert.equal(env.KEEP_ME, '1');
    assert.equal(env.JAVA_HOME, undefined, 'null value removes old key');
    assert.equal(m.state.puts[0].config.args[0], 'old-rea.mjs', 'existing args preserved');
    assert.equal(m.state.puts[0].config.env.KEEP_ME, '1');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('installJadxBridge local mode rejects wrong SHA-256 and online mode rejects hash mismatch', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dg-jadx-'));
  try {
    const badJar = path.join(dir, 'wrong.jar');
    fs.writeFileSync(badJar, Buffer.from('not official jar content'));
    const m = makeBootstrapMockFsEnv(dir);
    const svc = new BootstrapService({ root: path.join(dir, 'tc'), mcpJsonPath: m.mcpPath, fetchImpl: m.fetchImpl, sleep: async () => {} });
    await assert.rejects(() => svc.installJadxBridge({ mode: 'local', jarPath: badJar }), /SHA-256/);

    const fakeDownloadFetch = async (url, opts) => {
      const u = String(url);
      if (u.includes('/releases/assets/') || u.includes('github.com') || u.includes('gh-proxy')) {
        return makeStreamResponse([Buffer.from('fake jar bytes'), Buffer.from(' more bytes')]);
      }
      return m.fetchImpl(url, opts);
    };
    const svc2 = new BootstrapService({ root: path.join(dir, 'tc'), mcpJsonPath: m.mcpPath, fetchImpl: fakeDownloadFetch, sleep: async () => {} });
    await assert.rejects(() => svc2.installJadxBridge({ mode: 'online' }), /SHA-256/);
    const badTarget = path.join(dir, 'tc', 'jadx', JADX_OFFICIAL.name);
    assert.equal(fs.existsSync(badTarget), false, 'hash-mismatched target deleted from disk');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('installAdb pipeline downloads, extracts, verifies and writes REA_ADB_PATH env', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dg-adb-'));
  try {
    const m = makeBootstrapMockFsEnv(dir);
    const baseFetch = m.fetchImpl;
    const fetchImpl = async (url, opts) => {
      if (String(url).includes('dl.google.com')) return makeStreamResponse([Buffer.from('fake-zip-content')]);
      return baseFetch(url, opts);
    };
    const execImpl = async (cmd, args) => {
      if (String(cmd).endsWith('tar.exe')) {
        const dest = args[args.indexOf('-C') + 1];
        const pt = path.join(dest, 'platform-tools');
        fs.mkdirSync(pt, { recursive: true });
        fs.writeFileSync(path.join(pt, 'adb.exe'), 'MZ-fake-exe');
        return { stdout: '' };
      }
      return { stdout: 'Android Debug Bridge version 1.0.41\nVersion 35.0.0' };
    };
    const svc = new BootstrapService({ root: path.join(dir, 'tc'), mcpJsonPath: m.mcpPath, fetchImpl, execImpl, sleep: async () => {} });
    const r = await svc.installAdb();
    assert.equal(r.ok, true);
    assert.ok(r.path.endsWith('platform-tools\\adb.exe') || r.path.endsWith('platform-tools/adb.exe'));
    const writtenEnv = JSON.parse(fs.readFileSync(m.mcpPath, 'utf8')).mcpServers.rea.env;
    assert.equal(writtenEnv.REA_ADB_PATH, r.path);
    assert.equal(writtenEnv.KEEP_ME, '1', 'other env keys preserved after ADB install');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('installAllBootstrap continues after failures and returns per-item results report', async () => {
  const svc = new BootstrapService();
  svc.detectTools = async () => ({
    reaCli: { ready: true }, jdk: { ready: false }, adb: { ready: false },
    frida: { ready: true }, jadxBridge: { ready: false }, ghidra: { ready: false }, wireshark: { ready: true },
  });
  svc.installJdk = async () => ({ ok: true, path: 'D:/tc/jdk' });
  svc.installAdb = async () => { throw new Error('network unreachable'); };
  svc.installJadxBridge = async () => ({ ok: true, path: 'D:/tc/jadx.jar' });
  svc.installGhidra = async () => { throw new Error('source too slow'); };

  const r = await svc.installAllBootstrap({}, () => {});
  assert.equal(r.results.length, 7, 'all 7 steps processed despite failures');
  assert.equal(r.ok, false);
  const byLabel = Object.fromEntries(r.results.map((x) => [x.label, x]));
  assert.equal(byLabel['REA CLI 与配套技能'].skipped, true);
  assert.equal(byLabel['完整 JDK 25'].ok, true);
  assert.equal(byLabel['ADB platform-tools'].ok, false);
  assert.equal(byLabel['JADX Bridge 0.7.1'].ok, true);
  assert.equal(byLabel['Ghidra'].ok, false);
  assert.match(r.summary, /5 项成功\/已就绪，2 项未完成/);
});

test('reverse workflow preset injects into system suffix when master on and selected, constant across turns', async () => {
  const hooks = {}, commands = {};
  const store = new Map();
  const ctx = {
    id: 'delivery-guard', logger: { info() {}, warn() {}, error() {} },
    storage: { local: { async get(k, d) { return store.get(k) ?? d; }, async set(k, v) { store.set(k, structuredClone(v)); }, async delete(k) { store.delete(k); } } },
    settings: { get: (k, d) => d, async update() {} },
    events: { on(n, fn) { (hooks[n] ||= []).push(fn); return { dispose() { hooks[n] = hooks[n].filter((h) => h !== fn); } }; } },
    tools: { register() { return { dispose() {} }; } },
    commands: { register(id, def) { commands[id] = def.handler || def; return { dispose() {} }; } },
    ui: { createStatusBarItem() { return { show() {}, dispose() {} }; }, createToolbarButton() { return { dispose() {} }; }, createPanel() { return { onMessage() { return { dispose() {} }; }, postMessage() {}, show() {}, toggle() {}, dispose() {} }; }, showNotification() {}, async openExternal() { return true; } },
    chat: { async getActiveThread() { return { id: 't1' }; } },
  };
  const inst = await activate(ctx, { absecService: {}, reaService: {} });
  await commands.toggleMaster({ threadId: 't1' });
  const s0 = { systemPrompt: 'BASE' };
  hooks['chat.system.transform'].forEach((fn) => fn({ threadId: 't1' }, s0));
  assert.ok(!s0.systemPrompt.includes('逆向工作流预设：'));
  await inst.dispose();

  store.set('delivery-guard-state-v2', { ...store.get('delivery-guard-state-v2'), reverseProfile: 'ida' });
  const inst2 = await activate(ctx, { absecService: {}, reaService: {} });
  const a = { systemPrompt: 'BASE' }, b = { systemPrompt: 'BASE' };
  hooks['chat.system.transform'].forEach((fn) => fn({ threadId: 't1' }, a));
  hooks['chat.system.transform'].forEach((fn) => fn({ threadId: 't1' }, b));
  assert.ok(a.systemPrompt.includes('逆向工作流预设：IDA GUI 联动'));
  assert.equal(a.systemPrompt, b.systemPrompt, 'selected preset text constant across turns for prompt cache');
  await inst2.dispose();
});
