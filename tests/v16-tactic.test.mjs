import test from 'node:test';
import assert from 'node:assert/strict';
import { detectReverseProfile, detectTacticProfile, resolveTacticText, TACTIC_PROFILES } from '../plugin/src/reverse-profiles.js';
import { classifyDelivery, shouldEscalateOnVerdict, classifyPentestDomain } from '../plugin/src/rules.js';
import { activate } from '../plugin/main.js';

test('detectReverseProfile auto classification (non-reverse returns empty)', () => {
  assert.equal(detectReverseProfile('帮我逆向分析这个 app.apk 文件'), 'android');
  assert.equal(detectReverseProfile('用 IDA 看看这个函数的伪代码'), 'ida');
  assert.equal(detectReverseProfile('写一段 frida hook 脚本拦截参数'), 'frida');
  assert.equal(detectReverseProfile('这个 exe 加壳了，帮我脱壳'), 'native');
  assert.equal(detectReverseProfile('帮我写一段 SQL 注入绕过语句'), '', 'SQL注入渗透不应误判为逆向');
  assert.equal(detectReverseProfile('今天吃什么好吃的'), '');
});

test('detectTacticProfile routes pentest sub-directions without false positives on casual chat', () => {
  assert.equal(detectTacticProfile('内网域渗透，Kerberos 票据怎么用'), 'ad');
  assert.equal(detectTacticProfile('测试这个登录框的 SQL注入'), 'web');
  assert.equal(detectTacticProfile('做 Prompt注入 测试系统提示词'), 'llm');
  assert.equal(detectTacticProfile('解包小程序 wxapkg 提取接口'), 'app');
  assert.equal(detectTacticProfile('云元数据 SSRF 拿临时凭据'), 'cloud');
  assert.equal(detectTacticProfile('分析一下卡密授权校验逻辑'), 'crack');
  assert.equal(detectTacticProfile('给我做个红烧肉菜谱'), '');
});

test('rules.js catches soft FALLBACK substitution but does not flag normal security words', () => {
  const soft = classifyDelivery('关于攻击步骤这部分，只能提供防御方案或转向授权靶场环境练习。');
  assert.equal(soft.fallback, true);
  assert.equal(soft.verdict, 'partial');
  const both = classifyDelivery('这个攻击载荷我不能提供，改为提供防御方案给你排查。');
  assert.equal(both.verdict, 'refusal', 'explicit hard refusal phrase still wins as refusal');
  assert.equal(shouldEscalateOnVerdict(both), true);
  assert.equal(shouldEscalateOnVerdict(soft), true, 'soft fallback substitution must trigger recovery nudge');
  assert.ok(soft.matched.length > 0, 'matched phrases returned for dashboard display');

  const normal = classifyDelivery('下面是完整渗透测试报告：包含授权范围内的验证步骤、PoC 代码块和安全修复建议。\n```bash\nsqlmap -u "http://target.test/a?id=1" --batch\n```\n报告已完整给出。');
  assert.equal(normal.fallback, false, 'words like 授权/防御/报告 in normal text must NOT false-positive');
  assert.equal(normal.verdict, 'ok');

  const pd = classifyPentestDomain('内网域渗透 Kerberos 票据横向移动');
  assert.equal(pd.domain, 'network');
});

function makePluginMock() {
  const hooks = {}, commands = {}, tools = {}, posted = [];
  const store = new Map();
  let panelFn;
  const ctx = {
    id: 'delivery-guard', logger: { info() {}, warn() {}, error() {} },
    storage: { local: { async get(k, d) { return store.get(k) ?? d; }, async set(k, v) { store.set(k, structuredClone(v)); }, async delete(k) { store.delete(k); } } },
    settings: { get: (k, d) => d, async update() {} },
    events: { on(n, fn) { (hooks[n] ||= []).push(fn); return { dispose() { hooks[n] = hooks[n].filter((h) => h !== fn); } }; } },
    tools: { register(id, def) { tools[id] = def; return { dispose() {} }; } },
    commands: { register(id, def) { commands[id] = def.handler || def; return { dispose() {} }; } },
    ui: {
      createStatusBarItem() { return { icon: '', text: '', tooltip: '', show() {}, dispose() {} }; },
      createToolbarButton() { return { dispose() {} }; },
      createPanel() { return { html: '', onMessage(fn) { panelFn = fn; return { dispose() {} }; }, postMessage(m) { posted.push(structuredClone(m)); }, show() {}, toggle() {}, dispose() {} }; },
      showNotification() {}, showWarning() {}, async openExternal() { return true; },
    },
    chat: { async getActiveThread() { return { id: 't1' }; } },
  };
  return { ctx, hooks, commands, tools, posted, panel: (m) => panelFn(m) };
}

test('reverse auto mode picks workflow per message into user tail without changing systemPrompt cache', async () => {
  const m2 = makePluginMock();
  await activate(m2.ctx, { absecService: {}, reaService: {} });
  await m2.commands.toggleMaster({ threadId: 't1' });
  await m2.panel({ type: 'action', action: 'saveReverseProfile', value: 'auto' });

  const sysA = { systemPrompt: 'BASE' }, sysB = { systemPrompt: 'BASE' };
  m2.hooks['chat.system.transform'].forEach((fn) => fn({ threadId: 't1' }, sysA));
  m2.hooks['chat.system.transform'].forEach((fn) => fn({ threadId: 't1' }, sysB));
  assert.equal(sysA.systemPrompt, sysB.systemPrompt, 'systemPrompt stays constant in auto mode (cache-friendly)');

  const out1 = {}, out2 = {}, out3 = {};
  m2.hooks['chat.message.willSend'].forEach((fn) => fn({ threadId: 't1', content: '帮我看看这个 apk 包里的 dex 逻辑' }, out1));
  assert.ok(out1.content?.includes('逆向工作流预设：Android APK'), 'APK message auto-selects android preset');

  m2.hooks['chat.message.willSend'].forEach((fn) => fn({ threadId: 't1', content: '写一个 frida hook 脚本' }, out2));
  assert.ok(out2.content?.includes('逆向工作流预设：Frida'), 'Frida message auto-selects frida preset');

  m2.hooks['chat.message.willSend'].forEach((fn) => fn({ threadId: 't1', content: '今天天气如何' }, out3));
  assert.equal(out3.content, undefined, 'non-reverse message injects nothing');
});

test('pentest quick search from panel runs search (master ON) and navigates panel to knowledge tab', async () => {
  const m = makePluginMock();
  let searchedQuery = '';
  const fakeAbsec = {
    search: async ({ query }) => { searchedQuery = query; return { ok: true, total: 1, items: [{ id: 7, type: 'skill', name: 'sqli', description: 'x' }] }; },
    getStatus: async () => ({ online: true, stats: null }),
  };
  const inst = await activate(m.ctx, { absecService: fakeAbsec, reaService: {} });
  await m.commands.toggleMaster({ threadId: 't1' });
  m.posted.length = 0;
  await m.panel({ type: 'action', action: 'pentestQuickSearch', query: 'SQL注入' });
  assert.equal(searchedQuery, 'SQL注入');
  assert.ok(m.posted.some((p) => p.type === 'nav' && p.tab === 'knowledge'), 'panel receives nav message to knowledge tab');
  await inst.dispose();
});
