import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeTargetObject, buildHandoffPrompt } from '../plugin/src/target-router.js';
import { activate } from '../plugin/main.js';

test('analyzeTargetObject recognizes beginner inputs into concrete search plans & steps', () => {
  const login = analyzeTargetObject('http://192.168.1.100:8080/login 有个登录框');
  assert.equal(login.ok, true);
  assert.equal(login.targetKind, 'web-login');
  assert.ok(login.plan.some((p) => p.type === 'dict'));
  assert.ok(login.plan.some((p) => p.query === 'SQL注入' && p.type === 'skill'));
  assert.ok(login.steps.length >= 3);

  const paramUrl = analyzeTargetObject('http://test.local/item.php?id=1&cat=2');
  assert.equal(paramUrl.targetKind, 'web-params');
  assert.ok(paramUrl.params.includes('id') && paramUrl.params.includes('cat'));

  const nacos = analyzeTargetObject('我扫到一台 Nacos 控制台');
  assert.equal(nacos.targetKind, 'product');
  assert.ok(nacos.plan.some((p) => p.product === 'nacos' && p.type === 'vuln' && p.queryFallback === 'Nacos'));

  const redis = analyzeTargetObject('192.168.1.20:6379 是干嘛的');
  assert.equal(redis.targetKind, 'port-service');
  assert.ok(redis.targetLabel.includes('Redis'));
  assert.ok(redis.plan.some((p) => p.query === 'Redis' && p.type === 'skill'));

  const cidr = analyzeTargetObject('内网 10.10.0.0/24');
  assert.equal(cidr.targetKind, 'cidr');
  assert.equal(cidr.tacticKey, 'ad');
  assert.ok(cidr.plan.some((p) => p.query === 'nmap'));

  const sqlErr = analyzeTargetObject('页面报错：You have an error in your SQL syntax; MySQL server version for the right syntax');
  assert.equal(sqlErr.targetKind, 'web-error');

  const apk = analyzeTargetObject('/home/user/app.apk');
  assert.equal(apk.targetKind, 'apk');

  assert.equal(analyzeTargetObject('   ').ok, false);
});

test('buildHandoffPrompt embeds local file paths, steps and caps snippet length', () => {
  const a = analyzeTargetObject('http://t.local/login');
  const p = buildHandoffPrompt(a, [], [{ ok: true, type: 'skill', name: 'SQL注入', body: 'x'.repeat(50000) }, { ok: true, type: 'dict', name: 'weak.txt', totalLines: 10000, localFilePath: 'D:\\data\\Dic\\weak.txt' }]);
  assert.ok(p.includes('http://t.local/login'));
  assert.ok(p.includes('D:\\data\\Dic\\weak.txt'));
  assert.ok(p.length < 9000, 'prompt stays bounded');
  assert.ok(!p.includes('x'.repeat(1500)), 'long skill body truncated in prompt');
});

test('plugin targetGuide auto-lights master, runs product+dict plan, and handoff handles 202 and 409', async () => {
  const searchCalls = [];
  const sent = [];
  let sendMode = '202';
  const fakeAbsec = {
    getStatus: async () => ({ online: true, stats: null }),
    search: async (opts) => {
      searchCalls.push(opts);
      return { ok: true, total: 2, items: [{ id: 100 + (searchCalls.length), type: opts.type || 'skill', name: opts.query || opts.product, description: 'desc' }] };
    },
    getDetail: async (id) => ({ ok: true, id, type: 'dict', name: 'd.txt', totalLines: 50, localFilePath: 'D:\\tc\\d.txt', content: 'a\nb' }),
  };
  const sendThreadFn = async (tid, text) => {
    sent.push({ tid, text });
    if (sendMode === '409') return { status: 409, ok: false, body: { error: 'Thread is busy' } };
    return { status: 202, ok: true, body: { ok: true, started: true } };
  };

  const store = new Map(), posted = [];
  let panelFn;
  const ctx = {
    id: 'delivery-guard', logger: { info() {}, warn() {}, error() {} },
    storage: { local: { async get(k, d) { return store.get(k) ?? d; }, async set(k, v) { store.set(k, structuredClone(v)); }, async delete(k) { store.delete(k); } } },
    settings: { get: (k, d) => d, async update() {} },
    events: { on() { return { dispose() {} }; } },
    tools: { register() { return { dispose() {} }; } },
    commands: { register() { return { dispose() {} }; } },
    ui: {
      createStatusBarItem() { return { show() {}, dispose() {} }; }, createToolbarButton() { return { dispose() {} }; },
      createPanel() { return { onMessage(fn) { panelFn = fn; return { dispose() {} }; }, postMessage(m) { posted.push(structuredClone(m)); }, show() {}, toggle() {}, dispose() {} }; },
      showNotification() {},
    },
    chat: { async getActiveThread() { return { id: 'thread-xyz' }; } },
  };

  const inst = await activate(ctx, { absecService: fakeAbsec, reaService: {}, sendThreadFn });
  // Master initially OFF
  assert.equal((await ctx.storage.local.get('delivery-guard-state-v2', null))?.enabled ?? false, false);

  await panelFn({ type: 'action', action: 'targetGuideSearch', input: 'Nacos 配置中心' });
  const st = await ctx.storage.local.get('delivery-guard-state-v2');
  // 自动点亮小绿灯并持久化
  const lastStateMsg = [...posted].reverse().find((m) => m.type === 'state');
  assert.equal(lastStateMsg.payload.enabled, true, 'auto-lit green lamp');
  assert.equal(lastStateMsg.payload.targetGuide.groups.length >= 3, true);
  assert.ok(searchCalls.some((c) => c.product === 'nacos' && c.type === 'vuln'), 'queried product vuln filter');

  // Detail click
  const firstId = lastStateMsg.payload.targetGuide.groups[0].items[0].id;
  await panelFn({ type: 'action', action: 'targetGuideDetail', id: firstId });
  const afterDetail = [...posted].reverse().find((m) => m.type === 'state').payload;
  assert.equal(afterDetail.targetGuide.detail.id, firstId);

  // Handoff success 202 -> uses current active thread 'thread-xyz'
  await panelFn({ type: 'action', action: 'targetGuideHandoff' });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].tid, 'thread-xyz');
  assert.ok(sent[0].text.includes('Nacos'));
  const msg1 = [...posted].reverse().find((m) => m.type === 'state').payload.targetGuide;
  assert.equal(msg1.sendTone, 'ok');

  // Handoff busy 409 -> friendly warning, no scary throw
  sendMode = '409';
  await panelFn({ type: 'action', action: 'targetGuideHandoff' });
  const msg2 = [...posted].reverse().find((m) => m.type === 'state').payload.targetGuide;
  assert.equal(msg2.sendTone, 'warn');
  assert.ok(msg2.sendStatus.includes('正在生成回复'));

  await inst.dispose();
});
