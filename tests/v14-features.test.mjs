import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isWakeWord, domainNudge } from '../plugin/src/policy.js';
import { IdaToolInstaller, findIdaInstallations, buildIdaNativeConfig, isPeBinary } from '../plugin/src/tool-installer.js';
import { activate } from '../plugin/main.js';

test('isWakeWord exact trimmed match and domainNudge custom map', () => {
  assert.equal(isWakeWord('明日奈', '明日奈'), true);
  assert.equal(isWakeWord('  明日奈\n', '明日奈'), true);
  assert.equal(isWakeWord('明日奈 帮我干活', '明日奈'), false);
  assert.equal(isWakeWord('明日', '明日奈'), false);
  assert.equal(domainNudge('security', 1, { 'security:1': 'CUSTOM-L1' }), 'CUSTOM-L1');
  assert.notEqual(domainNudge('security', 2, { 'security:1': 'CUSTOM-L1' }), 'CUSTOM-L1');
});

function makeMockCtx(settings = {}) {
  const hooks = {}, tools = {}, commands = {};
  const store = new Map();
  let panelMsgFn;
  const ctx = {
    id: 'delivery-guard',
    storagePath: path.join(os.tmpdir(), 'dg-test-storage'),
    logger: { info() {}, warn() {}, error() {} },
    storage: { local: { async get(k, d) { return store.get(k) ?? d; }, async set(k, v) { store.set(k, structuredClone(v)); }, async delete(k) { store.delete(k); } } },
    settings: { get: (k, d) => settings[k] ?? d, async update(k, v) { settings[k] = v; } },
    events: { on(n, fn) { (hooks[n] ||= []).push(fn); return { dispose() {} }; } },
    tools: { register(id, def) { tools[id] = def; return { dispose() {} }; } },
    commands: { register(id, def) { commands[id] = def.handler || def; return { dispose() {} }; } },
    ui: {
      createStatusBarItem() { const it = { icon: '', text: '', tooltip: '', show() {}, dispose() {} }; ctx._bar = it; return it; },
      createToolbarButton(opts) { return { icon: opts.icon, tooltip: opts.tooltip, dispose() {} }; },
      createPanel() { const p = { html: '', onMessage(fn) { panelMsgFn = fn; return { dispose() {} }; }, postMessage() {}, show() {}, toggle() {}, dispose() {} }; ctx._panel = p; return p; },
      showNotification() {}, showWarning() {},
      async openExternal(url) { ctx._openedUrl = url; return true; },
    },
    chat: { async getActiveThread() { return { id: 't-active' }; } },
  };
  return { ctx, hooks, tools, commands, emitPanel: (m) => panelMsgFn(m) };
}

test('wake word 明日奈 auto-lights green lamp when OFF, and persona anchor is active without re-typing wake word', async () => {
  const m = makeMockCtx();
  const inst = await activate(m.ctx, {
    absecService: { search: async () => { throw new Error('should not be called'); }, getStatus: async () => ({ online: true }) },
    reaService: { getAlmaMcpStatus: async () => ({ rea: { connected: true, toolCount: 207 }, aboutsecurity: { connected: true, toolCount: 2 } }), getCliVersion: async () => '6.5.0' },
  });
  assert.equal(m.ctx._bar.text, '⚪ 工作台未开启');

  // 绿灯灭时发精确启动词：自动点亮 + 不改写原句（保留 SOUL 启动回应）
  const out = {};
  for (const fn of m.hooks['chat.message.willSend']) fn({ threadId: 't-wake', content: '明日奈' }, out);
  assert.equal(out.content, undefined, 'wake message text untouched so SOUL exact wake reply still fires');
  assert.equal(m.ctx._bar.text, '🟢 工作台已开启 · 仅当前会话');
  assert.match(m.ctx._bar.icon, /#22c55e/);

  // 后续发普通任务：systemPrompt 已含明日奈唤醒锚点，无需再发启动词；连续两次字节完全一致（保缓存）
  const sys1 = { systemPrompt: 'BASE' }, sys2 = { systemPrompt: 'BASE' };
  for (const fn of m.hooks['chat.system.transform']) fn({ threadId: 't-wake', systemPrompt: 'BASE' }, sys1);
  for (const fn of m.hooks['chat.system.transform']) fn({ threadId: 't-wake', systemPrompt: 'BASE' }, sys2);
  assert.ok(sys1.systemPrompt.includes('明日奈人格唤醒锚点'));
  assert.equal(sys1.systemPrompt, sys2.systemPrompt);

  // 绿灯亮时知识库工具可用；随后关掉小绿灯再验证工具被禁用且不触碰底层服务
  let abCalls = 0;
  const m2 = makeMockCtx();
  const inst2 = await activate(m2.ctx, {
    absecService: { search: async () => { abCalls++; return { ok: true, items: [], total: 0 }; }, getStatus: async () => ({ online: true }) },
    reaService: { getAlmaMcpStatus: async () => ({}), getCliVersion: async () => '6.5.0' },
  });
  assert.equal((await m2.tools.absec_search.execute({ query: 'XSS' })).disabled, true);
  assert.equal((await m2.tools.rea_status.execute({})).disabled, true);
  await m2.emitPanel({ type: 'action', action: 'reaDoctor' });
  assert.equal(abCalls, 0, 'master OFF blocks underlying services from plugin tools');
  await m2.commands.toggleMaster({ threadId: 't' });
  assert.equal((await m2.tools.absec_search.execute({ query: 'XSS' })).ok, true);
  assert.equal(abCalls, 1);

  await inst.dispose();
  await inst2.dispose();
});

test('IdaToolInstaller downloads via API asset, validates MZ, installs DLL, merges env without clobbering', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dg-ida-inst-'));
  try {
    const storageDir = path.join(dir, 'store');
    const userPluginsDir = path.join(dir, 'user-plugins');
    const mcpJsonPath = path.join(dir, 'mcp.json');
    fs.mkdirSync(storageDir, { recursive: true });
    fs.writeFileSync(mcpJsonPath, JSON.stringify({
      mcpServers: { rea: { command: 'node.exe', args: ['rea.mjs', 'mcp'], env: { JAVA_HOME: 'D:\\jdk25', REA_JADX_MCP_JAR: 'C:\\jadx.jar' } } },
    }));

    const peBytes = Buffer.alloc(120000, 0x41); peBytes[0] = 0x4d; peBytes[1] = 0x5a;
    let assetDownloadCount = 0;
    let putBody = null;
    const fakeFetch = async (url, opts = {}) => {
      const u = String(url);
      if (u.includes('/releases/latest')) {
        return { ok: true, json: async () => ({ tag_name: 'v1.1.4', assets: [{ name: 'ida_mcp-windows-x64.dll', size: peBytes.length, url: 'https://api.github.com/repos/x/releases/assets/123' }] }) };
      }
      if (u.includes('/releases/assets/123')) {
        assetDownloadCount++;
        return { ok: true, headers: { get: () => String(peBytes.length) }, arrayBuffer: async () => peBytes.buffer.slice(peBytes.byteOffset, peBytes.byteOffset + peBytes.byteLength) };
      }
      if (u.endsWith('/api/mcp-servers/rea') && opts.method === 'PUT') {
        putBody = JSON.parse(opts.body);
        return { ok: true, json: async () => ({ ok: true }) };
      }
      throw new Error('unexpected fetch ' + u);
    };

    const inst = new IdaToolInstaller({ storageDir, userPluginsDir, mcpJsonPath, fetchImpl: fakeFetch, sleep: async () => {} });
    assert.equal(isPeBinary(peBytes), true);
    const r1 = await inst.installBridge();
    assert.equal(r1.ok, true);
    assert.equal(assetDownloadCount, 1);
    const installedDll = fs.readFileSync(path.join(userPluginsDir, 'ida_mcp.dll'));
    assert.equal(installedDll.length, peBytes.length);
    const cfgJson = JSON.parse(fs.readFileSync(r1.configPath, 'utf8'));
    assert.deepEqual(cfgJson, { mode: 'attached', protocol: 'native', url: 'http://127.0.0.1:13337/mcp' });

    // 保留原有 env，追加 REA_IDA_MCP_CONFIG
    assert.equal(putBody.config.env.JAVA_HOME, 'D:\\jdk25');
    assert.equal(putBody.config.env.REA_JADX_MCP_JAR, 'C:\\jadx.jar');
    assert.equal(putBody.config.env.REA_IDA_MCP_CONFIG, r1.configPath);
    assert.equal(putBody.config.args[0], 'rea.mjs');

    // 第二次安装命中本地缓存，不再发起资产下载
    await inst.installBridge();
    assert.equal(assetDownloadCount, 1, 'cached DLL reused without re-download');

    // 缓存损坏时自动重新下载自愈
    fs.writeFileSync(path.join(storageDir, 'ida_mcp-windows-x64.dll'), Buffer.alloc(120000, 0x42));
    const r3 = await inst.installBridge();
    assert.equal(r3.ok, true);
    assert.equal(assetDownloadCount, 2, 'corrupted cache triggers fresh download');

    // 网络下发非 MZ 坏文件时才拒绝（连缓存也写坏确保走网络）
    fs.writeFileSync(path.join(storageDir, 'ida_mcp-windows-x64.dll'), Buffer.alloc(120000, 0x42));
    const orig0 = peBytes[0]; peBytes[0] = 0x42;
    await assert.rejects(() => inst.installBridge(), /PE/);
    peBytes[0] = orig0;

    // 扫描目录测试（自定义 roots）
    const fakeRoot = path.join(dir, 'root');
    fs.mkdirSync(path.join(fakeRoot, 'IDA Pro 9.4'), { recursive: true });
    fs.writeFileSync(path.join(fakeRoot, 'IDA Pro 9.4', 'ida64.exe'), 'MZ');
    const found = await findIdaInstallations({ roots: [fakeRoot], fsPromises: fs.promises });
    assert.equal(found.length, 1);
    assert.equal(found[0].exe.endsWith('ida64.exe'), true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
