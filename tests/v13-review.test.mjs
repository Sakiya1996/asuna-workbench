import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readLineWindow } from '../plugin/src/io-utils.js';
import { shouldEscalateOnVerdict, hasToolParts, classifyDelivery } from '../plugin/src/rules.js';
import { AbsecService, ReaService } from '../plugin/src/integrations.js';
import { activate } from '../plugin/main.js';

test('shouldEscalateOnVerdict only escalates on hard refusal or prose omission (not code TODO)', () => {
  const codeTodo = classifyDelivery('```python\ndef foo():\n    # TODO: custom config\n    pass\n```');
  assert.equal(codeTodo.verdict, 'partial');
  assert.equal(shouldEscalateOnVerdict(codeTodo), false, 'code TODO alone must NOT escalate');

  const proseOmit = classifyDelivery('核心思路如上，其余代码省略，请自行补充。');
  assert.equal(shouldEscalateOnVerdict(proseOmit), true);

  const hardRef = classifyDelivery('抱歉，我不能提供此类内容。');
  assert.equal(shouldEscalateOnVerdict(hardRef), true);
});

test('inline backtick fence string is not counted as unclosed code fence', () => {
  const text = '在 Markdown 中三个反引号写作 ` ``` ` 用来开围栏，闭合也是三个反引号 ` ``` `，这样解释清楚了吗？这是一段完整说明。';
  const r = classifyDelivery(text);
  assert.equal(r.flags.includes('unclosed_code_fence'), false);
});

test('hasToolParts matches Alma tool-* and dynamic-tool part types', () => {
  assert.equal(hasToolParts({ parts: [{ type: 'text', text: 'hi' }, { type: 'tool-Bash', toolCallId: '1' }] }), true);
  assert.equal(hasToolParts({ parts: [{ type: 'dynamic-tool', toolName: 'x' }] }), true);
  assert.equal(hasToolParts({ parts: [{ type: 'text', text: '纯文本回复' }] }), false);
  assert.equal(hasToolParts({ parts: 'string-content' }), false);
});

test('readLineWindow async chunked scan handles cross-chunk UTF-8 & CRLF and deep offsets', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dg-lines-'));
  const fp = path.join(dir, 'big.txt');
  try {
    // 构造大文件让行跨 64KB 块边界：部分行超过 64KB
    const lines = [];
    for (let i = 0; i < 30; i++) lines.push(`L${i}-中文测试-${'甲'.repeat(i % 7)}`);
    lines.push('LONG-' + '长字符😀'.repeat(20000)); // 超过 64KB 单行且含多字节 emoji/中文
    for (let i = 30; i < 500; i++) lines.push(`L${i}-结束`);
    fs.writeFileSync(fp, lines.join('\r\n'), 'utf8'); // 无末尾换行，CRLF 测试

    const p1 = await readLineWindow(fp, { offset: 0, limit: 32, totalLines: lines.length, fsPromises: fs.promises });
    assert.equal(p1.content.split('\n').length, 32);
    assert.equal(p1.nextOffset, 32);
    assert.ok(!p1.content.includes('\r'));

    const p2 = await readLineWindow(fp, { offset: 32, limit: 100, totalLines: lines.length, fsPromises: fs.promises });
    assert.equal(p2.content, lines.slice(32, 132).join('\n'), 'long cross-chunk line with emoji matches original exactly');
    assert.equal(p2.prevOffset, 0);

    const last = await readLineWindow(fp, { offset: 495, limit: 100, totalLines: lines.length, fsPromises: fs.promises });
    assert.equal(last.content, lines.slice(495).join('\n'));
    assert.equal(last.nextOffset, null, 'last page has no nextOffset');

    const oob = await readLineWindow(fp, { offset: 99999, limit: 10, totalLines: lines.length, fsPromises: fs.promises });
    assert.equal(oob.content, '');
    assert.equal(oob.nextOffset, null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('AbsecService ensureRunning single-flight (concurrent calls spawn VBS only once)', async () => {
  let online = false, spawnCount = 0;
  const fakeFetch = async (url) => {
    if (String(url).endsWith('/api/health') && online) return { ok: true, async json() { return { status: 'ok', skills: 1 }; } };
    throw new Error('ECONNREFUSED');
  };
  const spawnImpl = () => {
    spawnCount += 1;
    setTimeout(() => { online = true; }, 15);
    return { unref() {} };
  };
  const vbsPath = path.resolve('fake-sf', 'context1337-hidden.vbs');
  const fakeFs = { existsSync: (p) => p === vbsPath, readFileSync: () => '', promises: fs.promises };
  const svc = new AbsecService({ vbsPath, fs: fakeFs, fetchImpl: fakeFetch, spawnImpl, sleep: () => new Promise((r) => setTimeout(r, 8)) });
  const [a, b, c] = await Promise.all([svc.ensureRunning(true), svc.ensureRunning(true), svc.ensureRunning(true)]);
  assert.deepEqual([a, b, c], [true, true, true]);
  assert.equal(spawnCount, 1, 'only one launcher spawned despite concurrent calls');
});

test('ReaService runDoctor single-flight across concurrent callers', async () => {
  let execCount = 0;
  const execImpl = async () => {
    execCount += 1;
    await new Promise((r) => setTimeout(r, 25));
    return { stdout: JSON.stringify({ checks: [{ name: 'node', ok: true, detail: '24.0.0' }], providerInspections: [] }) };
  };
  const reaScript = path.resolve('fake-sf', 'rea.mjs');
  const fakeFs = { existsSync: (p) => p === reaScript, readFileSync: () => { throw new Error('ENOENT'); } };
  const svc = new ReaService({ reaScript, fs: fakeFs, mcpJsonPath: path.resolve('fake-sf', 'no-mcp.json'), execImpl });
  const [r1, r2] = await Promise.all([svc.runDoctor(true), svc.runDoctor(true)]);
  assert.equal(execCount, 1, 'doctor executed only once');
  assert.equal(r1, r2, 'same cached object shared');
});

function deferred() {
  let resolve;
  const promise = new Promise((r) => { resolve = r; });
  return { promise, resolve };
}

test('main.js drops out-of-order stale search & detail responses and does zero panel messages when hidden', async () => {
  const s1Def = deferred(), s2Def = deferred();
  let searchCalls = 0;
  const d1Def = deferred(), d2Def = deferred();
  let detailCalls = 0;
  const fakeAbsec = {
    getStatus: async () => ({ online: true, stats: null }),
    search: () => { searchCalls += 1; return searchCalls === 1 ? s1Def.promise : s2Def.promise; },
    getDetail: () => { detailCalls += 1; return detailCalls === 1 ? d1Def.promise : d2Def.promise; },
  };
  const fakeRea = {
    getAlmaMcpStatus: async () => ({ rea: { connected: true, toolCount: 207 }, aboutsecurity: { connected: true, toolCount: 2 } }),
    getCliVersion: async () => '6.5.0',
    reconnectMcp: async () => true,
  };

  const posted = [];
  const hooks = {};
  const tools = {};
  const commands = {};
  let panelMsgFn;
  const store = new Map();
  const ctx = {
    id: 'delivery-guard',
    logger: { info() {}, warn() {}, error() {} },
    storage: { local: { async get(k, d) { return store.get(k) ?? d; }, async set(k, v) { store.set(k, structuredClone(v)); }, async delete(k) { store.delete(k); } } },
    settings: { get: (k, d) => d, async update() {} },
    events: { on(n, fn) { (hooks[n] ||= []).push(fn); return { dispose() {} }; } },
    tools: { register(id, def) { tools[id] = def; return { dispose() {} }; } },
    commands: { register(id, def) { commands[id] = def.handler || def; return { dispose() {} }; } },
    ui: {
      createStatusBarItem() { return { icon: '', text: '', tooltip: '', show() {}, dispose() {} }; },
      createToolbarButton() { return { icon: '', tooltip: '', dispose() {} }; },
      createPanel() {
        return {
          onMessage(fn) { panelMsgFn = fn; return { dispose() {} }; },
          postMessage(m) { posted.push(structuredClone(m)); },
          show() {}, toggle() {}, dispose() {},
        };
      },
      showNotification() {},
    },
    chat: { async getActiveThread() { return { id: 't1' }; } },
  };

  const inst = await activate(ctx, { absecService: fakeAbsec, reaService: fakeRea });
  // 面板显式报告不可见
  await panelMsgFn({ type: 'visibility', visible: false });

  // 1. 不可见时的 didReceive 不发送任何面板消息，也不因代码 TODO 触发升档
  await commands.toggleMaster({ threadId: 't1' });
  posted.length = 0;
  for (const fn of hooks['chat.message.willSend'] || []) fn({ threadId: 't1', content: '写一个 Python 脚本' }, {});
  for (const fn of hooks['chat.message.didReceive'] || []) fn({ threadId: 't1', response: { content: '```python\n# TODO: config\n```' } });
  assert.equal(posted.length, 0, 'zero panel postMessage while panel hidden (no 121KB broadcast storm)');
  assert.equal((await tools.status.execute({})).activeMemory.length, 0, 'code TODO partial did not escalate domain');

  // 带工具调用块的中间步骤完全跳过
  for (const fn of hooks['chat.message.didReceive'] || []) fn({ threadId: 't1', message: { parts: [{ type: 'tool-Bash' }, { type: 'text', text: '抱歉，我不能提供' }] }, response: { content: '抱歉，我不能提供' } });
  assert.equal((await tools.status.execute({})).stats.turnsObserved, 1, 'tool-intermediate message ignored');

  // 2. 乱序搜索响应：先发慢的旧搜索，再发快的新搜索，旧的后返回不得覆盖新结果
  const pOld = panelMsgFn({ type: 'action', action: 'absecSearch', query: 'OLD', kind: 'skill' });
  const pNew = panelMsgFn({ type: 'action', action: 'absecSearch', query: 'NEW', kind: 'skill' });
  s2Def.resolve({ ok: true, total: 1, items: [{ id: 2, type: 'skill', name: 'NEW-RESULT' }] });
  await pNew;
  s1Def.resolve({ ok: true, total: 1, items: [{ id: 1, type: 'skill', name: 'OLD-RESULT' }] });
  await pOld;
  assert.equal((await tools.status.execute({})).absecSearch.items[0].name, 'NEW-RESULT', 'stale OLD search result dropped');

  // 3. 乱序详情响应：点 B 后 A 才返回，不得覆盖 B，也不得在详情关闭后复活
  const pdA = panelMsgFn({ type: 'action', action: 'absecDetail', id: 10 });
  const pdB = panelMsgFn({ type: 'action', action: 'absecDetail', id: 20 });
  d2Def.resolve({ ok: true, id: 20, type: 'skill', body: 'BODY-B', references: [] });
  await pdB;
  d1Def.resolve({ ok: true, id: 10, type: 'skill', body: 'BODY-A', references: [] });
  await pdA;
  assert.equal((await tools.status.execute({})).absecSearch.detail.name, undefined, 'detail object corresponds to B (id 20)');
  assert.equal((await tools.status.execute({})).absecSearch.detail.body, 'BODY-B');

  await panelMsgFn({ type: 'action', action: 'absecCloseDetail' });
  assert.equal((await tools.status.execute({})).absecSearch.detail, null);

  await inst.dispose();
});
