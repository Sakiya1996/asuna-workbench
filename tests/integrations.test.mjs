import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { AbsecService, ReaService, safeJoinInside, sliceLines, extractFrontmatterName, summarizeReaDoctor } from '../plugin/src/integrations.js';
import { activate } from '../plugin/main.js';

function jsonResponse(data, ok = true, status = 200) {
  return { ok, status, async json() { return data; } };
}

test('safeJoinInside blocks traversal, absolute and wrong extension', () => {
  const root = path.resolve('D:\\data\\Dic');
  assert.equal(safeJoinInside(root, 'auth\\password\\top100.txt'), path.join(root, 'auth', 'password', 'top100.txt'));
  assert.equal(safeJoinInside(root, '../../outside.txt'), null);
  assert.equal(safeJoinInside(root, 'auth/../../outside.txt'), null);
  assert.equal(safeJoinInside(root, 'C:\\Windows\\win.ini'), null);
  assert.equal(safeJoinInside(root, '..\\..\\evil.md', '.md'), null);
  assert.equal(safeJoinInside(root, 'notes.txt', '.md'), null);
});

test('sliceLines paginates and caps limit', () => {
  const raw = Array.from({ length: 50 }, (_, i) => 'line-' + i).join('\n');
  const p = sliceLines(raw, { offset: 10, limit: 5, totalLines: 50 });
  assert.equal(p.content, 'line-10\nline-11\nline-12\nline-13\nline-14');
  assert.equal(p.nextOffset, 15);
  assert.equal(p.totalLines, 50);
  assert.equal(sliceLines(raw, { offset: 48, limit: 5 }).nextOffset, null);
});

test('extractFrontmatterName and summarizeReaDoctor strip sensitive env', () => {
  assert.equal(extractFrontmatterName('\uFEFF---\r\nname: "jwt-attack-methodology"\r\ndescription: x\r\n---\r\n# body'), 'jwt-attack-methodology');
  const summary = summarizeReaDoctor({
    identity: { cli_package_version: '6.5.0' },
    providers: [
      { id: 'jadx', configured: true, available: true, registrationEnvironment: { SECRET_TOKEN: 'do-not-leak' } },
      { id: 'ida', configured: false, available: false },
    ],
    checks: [
      { name: 'node', ok: true, detail: '24.24.0' },
      { name: 'ghidra', ok: true, detail: 'C:\\rea-tools\\ghidra' },
      { name: 'ghidra-version', ok: true, detail: '12.1.4' },
      { name: 'ghidra-installation', ok: true, detail: 'C:\\rea-tools\\ghidra\\Ghidra' },
      { name: 'ghidra-native_decompiler', ok: true },
      { name: 'ghidra-java', ok: true, detail: '25.0.5.1 JDK' },
    ],
  });
  assert.equal(summary.ghidra.ok, true);
  assert.equal(summary.ghidra.version, '12.1.4');
  assert.equal(summary.jadx.available, true);
  assert.ok(!JSON.stringify(summary).includes('do-not-leak'), 'must never leak registrationEnvironment values');
});

function makeFakeFs(files) {
  // files: Map<normalizedWindowsOrPosixKey, content> with key normalized via path.resolve
  const store = new Map(Object.entries(files).map(([k, v]) => [path.resolve(k), String(v)]));
  return {
    existsSync(p) { return store.has(path.resolve(p)); },
    readFileSync(p) { const k = path.resolve(p); if (!store.has(k)) throw new Error('ENOENT ' + k); return store.get(k); },
    readdirSync(p, opts) {
      const dir = path.resolve(p).replace(/\\/g, '/');
      const prefix = dir + '/';
      const direct = new Map();
      for (const k of store.keys()) {
        const norm = k.replace(/\\/g, '/');
        if (norm.startsWith(prefix)) {
          const rest = norm.slice(prefix.length);
          if (!rest) continue;
          const first = rest.split('/')[0];
          direct.set(first, rest.includes('/') ? 'dir' : 'file');
        }
      }
      if (!opts || !opts.withFileTypes) return [...direct.keys()];
      return [...direct.entries()].map(([name, kind]) => ({ name, isDirectory: () => kind === 'dir', isFile: () => kind === 'file' }));
    },
  };
}

test('AbsecService search, skill body + reference file, and dict line paging', async () => {
  const skillDir = 'D:\\absec-data\\skills\\exploit\\jwt-attack-methodology';
  const dictFile = 'D:\\absec-data\\Dic\\auth\\password\\pass-admin.txt';
  const fakeFs = makeFakeFs({
    [skillDir + '\\SKILL.md']: '---\nname: jwt-attack-methodology\n---\n# JWT\n',
    [skillDir + '\\references\\jwt-advanced.md']: 'ADVANCED REF CONTENT',
    [dictFile]: Array.from({ length: 20 }, (_, i) => 'pwd-' + i).join('\n'),
  });
  const fakeFetch = async (url) => {
    const u = String(url);
    if (u.endsWith('/api/health')) return jsonResponse({ status: 'ok', skills: 249, dicts: 237, payloads: 67, vulns: 664, total_resources: 1217 });
    if (u.includes('/api/resources?')) return jsonResponse({ total: 1, items: [{ id: 88, stable_id: 'absec://builtin/skill/jwt-attack-methodology', type: 'skill', name: 'jwt-attack-methodology', category: 'exploit', description: 'JWT methodology' }] });
    if (u.endsWith('/api/resources/88')) return jsonResponse({ id: 88, type: 'skill', name: 'jwt-attack-methodology', category: 'exploit', description: 'd', body: '# JWT BODY', metadata: '{"ref_count":1}' });
    if (u.endsWith('/api/resources/263')) return jsonResponse({ id: 263, type: 'dict', name: 'auth\\password\\pass-admin.txt', category: 'auth', body: 'desc-only', metadata: '{"lines":20}' });
    return jsonResponse({}, false, 404);
  };

  const svc = new AbsecService({ baseUrl: 'http://fake', dataDir: 'D:\\absec-data', fetchImpl: fakeFetch, fs: fakeFs, sleep: async () => {} });
  const s = await svc.search({ query: 'JWT', type: 'skill' });
  assert.equal(s.ok, true);
  assert.equal(s.items[0].id, 88);

  const skill = await svc.getDetail(88);
  assert.equal(skill.body, '# JWT BODY');
  assert.deepEqual(skill.references, ['jwt-advanced.md']);

  const ref = await svc.getDetail(88, { refName: 'jwt-advanced.md' });
  assert.equal(ref.isReference, true);
  assert.equal(ref.body, 'ADVANCED REF CONTENT');

  const badRef = await svc.getDetail(88, { refName: '../plugin/SKILL.md' });
  assert.equal(badRef.ok, false, 'path traversal in refName must be rejected');

  const dict = await svc.getDetail(263, { offset: 5, limit: 3 });
  assert.equal(dict.content, 'pwd-5\npwd-6\npwd-7');
  assert.equal(dict.totalLines, 20);
  assert.equal(dict.prevOffset, 2);
});

test('AbsecService auto-starts offline service via VBS launcher', async () => {
  let online = false;
  let spawnedArgs = null;
  const fakeFetch = async (url) => {
    if (String(url).endsWith('/api/health') && online) return jsonResponse({ status: 'ok', skills: 1 });
    throw new Error('ECONNREFUSED');
  };
  const spawnImpl = (cmd, args, opts) => {
    spawnedArgs = { cmd, args, detached: opts.detached };
    online = true; // launcher starts service
    return { unref() {} };
  };
  const svc = new AbsecService({ baseUrl: 'http://fake', fetchImpl: fakeFetch, spawnImpl, sleep: async () => {} });
  const ok = await svc.ensureRunning(true);
  assert.equal(ok, true);
  assert.equal(spawnedArgs.cmd, 'wscript.exe');
  assert.equal(spawnedArgs.detached, true);
});

test('ReaService.runDoctor parses valid JSON stdout even when exit code is 1', async () => {
  const payload = {
    identity: { cli_package_version: '6.5.0' },
    providerInspections: [
      { id: 'ghidra', configured: true, available: true, providerVersion: '12.1.4', checks: [{ name: 'configuration', detail: 'C:\\rea-tools\\ghidra' }, { name: 'native_decompiler', ok: true }, { name: 'java', detail: '25 JDK' }] },
      { id: 'jadx', configured: true, available: true },
    ],
    checks: [{ name: 'node', ok: true, detail: '24.24.0' }],
  };
  const execImpl = async () => { const e = new Error('Command failed'); e.code = 1; e.stdout = JSON.stringify(payload); throw e; };
  const svc = new ReaService({ execImpl });
  const d = await svc.runDoctor(true);
  assert.equal(d.ghidra.ok, true);
  assert.equal(d.ghidra.version, '12.1.4');
  assert.equal(d.jadx.available, true);
});

test('plugin panel integration actions and AI tools via DI overrides', async () => {
  const fakeAbsec = {
    getStatus: async () => ({ online: true, stats: { skills: 249, dicts: 237, payloads: 67, vulns: 664, total: 1217 } }),
    ensureRunning: async () => true,
    search: async () => ({ ok: true, total: 1, items: [{ id: 88, type: 'skill', name: 'jwt-attack-methodology', description: 'JWT' }] }),
    getDetail: async (id, opts) => opts?.refName
      ? { ok: true, id: 88, type: 'skill', name: 'jwt-attack-methodology', body: 'REF BODY', isReference: true, currentRef: opts.refName, references: ['jwt-advanced.md'] }
      : { ok: true, id: Number(id), type: 'skill', name: 'jwt-attack-methodology', body: 'SKILL BODY', references: ['jwt-advanced.md'] },
  };
  const fakeRea = {
    getAlmaMcpStatus: async () => ({ almaReachable: true, rea: { connected: true, toolCount: 207 }, aboutsecurity: { connected: true, toolCount: 2 } }),
    getCliVersion: async () => '6.5.0',
    runDoctor: async () => ({ cliVersion: '6.5.0', ghidra: { ok: true, version: '12.1.4' }, jadx: { available: true } }),
    reconnectMcp: async () => true,
  };

  const { hooks, commands, tools, ui } = (() => ({ hooks: {}, commands: {}, tools: {}, ui: {} }))();
  void hooks; void commands; void tools; void ui;
  const captured = { tools: {} };
  const store = new Map();
  let panelEmit;
  let lastPosted = null;
  const ctx = {
    id: 'delivery-guard',
    logger: { info() {}, warn() {}, error() {} },
    storage: { local: { async get(k, d) { return store.get(k) ?? d; }, async set(k, v) { store.set(k, v); }, async delete(k) { store.delete(k); } } },
    settings: { get(k, d) { return d; }, async update() {} },
    events: { on() { return { dispose() {} }; } },
    tools: { register(id, def) { captured.tools[id] = def; return { dispose() {} }; } },
    commands: { register() { return { dispose() {} }; } },
    ui: {
      createStatusBarItem() { return { show() {}, dispose() {} }; },
      createToolbarButton() { return { dispose() {} }; },
      createPanel() {
        return {
          onMessage(fn) { panelEmit = fn; return { dispose() {} }; },
          postMessage(m) { lastPosted = m; },
          show() {}, toggle() {}, dispose() {},
        };
      },
      showNotification() {},
    },
    chat: { async getActiveThread() { return { id: 't1' }; } },
  };

  const inst = await activate(ctx, { absecService: fakeAbsec, reaService: fakeRea });
  assert.ok(captured.tools.absec_search && captured.tools.absec_fetch && captured.tools.rea_status, 'integration AI tools registered');

  // 跟随小绿灯：默认关闭时插件工具与面板搜索都拒绝执行
  const offTool = await captured.tools.absec_search.execute({ query: 'JWT' });
  assert.equal(offTool.disabled, true);
  await panelEmit({ type: 'action', action: 'absecSearch', query: 'JWT', kind: 'skill' });
  assert.ok(lastPosted.payload.absecSearch.error.includes('小绿灯'));

  // 点亮小绿灯后正常开放
  await panelEmit({ type: 'action', action: 'toggleMaster' });
  assert.equal(lastPosted.payload.enabled, true);
  assert.equal(lastPosted.payload.scopeMode, 'current');

  await panelEmit({ type: 'action', action: 'absecSearch', query: 'JWT', kind: 'skill' });
  assert.equal(lastPosted.payload.absecSearch.items[0].name, 'jwt-attack-methodology');
  await panelEmit({ type: 'action', action: 'absecDetail', id: 88 });
  assert.equal(lastPosted.payload.absecSearch.detail.body, 'SKILL BODY');
  await panelEmit({ type: 'action', action: 'absecRef', ref: 'jwt-advanced.md' });
  assert.equal(lastPosted.payload.absecSearch.detail.isReference, true);
  await panelEmit({ type: 'action', action: 'reaDoctor' });
  assert.equal(lastPosted.payload.integrations.rea.doctor.ghidra.ok, true);

  const aiSearch = await captured.tools.absec_search.execute({ query: 'JWT' });
  assert.equal(aiSearch.ok, true);
  const aiFetch = await captured.tools.absec_fetch.execute({ id: 88 });
  assert.equal(aiFetch.ok, true);
  const aiRea = await captured.tools.rea_status.execute({ deep: false });
  assert.equal(aiRea.mcp.rea.toolCount, 207);

  await inst.dispose();
});
