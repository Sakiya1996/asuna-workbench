import test from 'node:test';
import assert from 'node:assert/strict';
import { parseAiPlannerOutput, probeWebFingerprint, planWithAi } from '../plugin/src/target-planner-ai.js';
import { TargetGuideController } from '../plugin/src/target-guide.js';

function sseResponse(text) {
  const chunk = `data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\ndata: [DONE]\n\n`;
  return {
    ok: true, status: 200,
    body: new ReadableStream({
      start(c) { c.enqueue(new TextEncoder().encode(chunk)); c.close(); },
    }),
  };
}

test('parseAiPlannerOutput parses fenced JSON, clamps fields and rejects invalid payloads', () => {
  const fenced = '```json\n{"targetSummary":"小米路由双哈希接口","selectedIds":[11,11,22,"bad",-1],"recommendedTools":["python","curl"],"skipBruteForce":true,"steps":["先复现哈希","再查漏洞"],"handoffPrompt":"执行指令"}\n```';
  const p = parseAiPlannerOutput(fenced);
  assert.ok(p);
  assert.deepEqual(p.selectedIds, [11, 22]);
  assert.equal(p.skipBruteForce, true);
  assert.equal(parseAiPlannerOutput('不是 JSON'), null);
  assert.equal(parseAiPlannerOutput('{"targetSummary":"只有一句话但缺步骤"}'), null);
});

test('probeWebFingerprint extracts MiWiFi login endpoint and JS hash snippet from live-like HTML', async () => {
  const html = `<html><head><title>小米路由器</title></head><body>
  <script>var key = 'a2ffa5c9be07488bbb04a3a47d3c5f6a'; var Encrypt = { oldPwd: function(pwd) { return CryptoJS.SHA256(this.nonce + CryptoJS.SHA256(pwd + this.key).toString()).toString(); } };</script>
  <script>var url = '/cgi-bin/luci/api/xqsystem/login';</script>
  </body></html>`;
  const fakeFetch = async () => ({ status: 200, url: 'http://192.168.31.1/cgi-bin/luci/web', headers: { get: (k) => k === 'server' ? 'nginx' : null }, text: async () => html });
  const fp = await probeWebFingerprint('http://192.168.31.1/cgi-bin/luci/web 有个登录框', { fetchImpl: fakeFetch });
  assert.equal(fp.probed, true);
  assert.equal(fp.title, '小米路由器');
  assert.ok(fp.signals.some((s) => s.includes('小米') && s.includes('MiWiFi')));
  assert.ok(fp.signals.some((s) => s.includes('JS 加密')));
  assert.ok(fp.endpoints[0] && fp.endpoints[0].includes('xqsystem/login'), 'login endpoint prioritized first: ' + fp.endpoints.join(','));
  assert.ok(fp.authSnippet.includes('oldPwd'));
});

test('TargetGuideController uses AI chosen skills and custom steps in handoff instead of weak-password template', async () => {
  const libItems = [
    { id: 11, type: 'skill', name: '小米路由器固件漏洞利用', description: 'MiWiFi 认证与接口漏洞' },
    { id: 22, type: 'dict', name: 'password-top1000', description: '弱口令字典' },
    { id: 33, type: 'skill', name: 'sql-injection-methodology', description: '通用注入' },
  ];
  const absec = {
    search: async ({ type, query }) => ({ ok: true, total: 3, items: type === 'dict' ? [libItems[1]] : libItems }),
    getDetail: async (id) => id === 11
      ? { ok: true, id, type: 'skill', name: '小米路由器固件漏洞利用', body: 'MiWiFi stok bypass / RCE CVE details' }
      : { ok: true, id, type: 'dict', name: 'password-top1000', totalLines: 1000, localFilePath: 'D:\\data\\dict.txt' },
  };
  const sent = [];
  const planJson = JSON.stringify({
    targetSummary: '小米 MiWiFi rd08 固件，前端 SHA256 双哈希密码且用户名固定 admin，不适合通用密码字典硬爆破',
    selectedIds: [11], recommendedTools: ['python', 'curl'], skipBruteForce: true,
    steps: ['用现成 SHA256 双哈希脚本复现登录请求', '核对 MiWiFi rd08 公开认证绕过与接口鉴权漏洞', '先测试未授权状态接口差异再决定是否小批量测试'],
    handoffPrompt: '先分析加密登录接口并尝试已知 MiWiFi 漏洞，不要先跑字典。',
  });
  const guide = new TargetGuideController({
    absecService: absec,
    isMasterOn: () => true,
    resolveThreadId: async () => 'thread-ai-guide',
    sendThreadFn: async (tid, text) => { sent.push({ tid, text }); return { status: 202, ok: true, body: { ok: true } }; },
    aiModelFn: async () => 'magpie:kimi-test',
    aiFetchImpl: async () => sseResponse(planJson),
    probeFn: async () => ({ probed: true, status: 200, title: '小米路由器', signals: ['小米 MiWiFi 路由器'], endpoints: ['/cgi-bin/luci/api/xqsystem/login'], authSnippet: 'oldPwd = SHA256(nonce + SHA256(pwd))', summary: '标题「小米路由器」，Server: nginx' }),
  });
  const r = await guide.search('http://192.168.31.1/cgi-bin/luci/web 有个登录框');
  assert.equal(r.planSource, 'ai');
  assert.deepEqual(guide.data.aiPlan.selectedIds, [11]);
  assert.equal(guide.data.aiPlan.selectedItems[0].name, '小米路由器固件漏洞利用');
  // 确保模拟模型提示里候选池里包含字典 id，但 AI 主动没选 22
  assert.equal(guide.data.aiPlan.selectedIds.includes(22), false);

  const h = await guide.handoff();
  assert.equal(h.ok, true);
  assert.equal(sent.length, 1);
  assert.ok(sent[0].text.includes('双哈希') && sent[0].text.includes('MiWiFi'));
  assert.ok(sent[0].text.includes('本目标不要一上来做弱口令爆破'));
  assert.ok(sent[0].text.includes('MiWiFi stok bypass'));
  assert.ok(!sent[0].text.includes('admin/admin123'), 'AI plan prompt must not contain template credential strings');
});

test('TargetGuideController falls back cleanly to non-rigid local steps when AI fails', async () => {
  const absec = { search: async () => ({ ok: true, total: 0, items: [] }), getDetail: async () => null };
  const sent = [];
  const guide = new TargetGuideController({
    absecService: absec, isMasterOn: () => true, resolveThreadId: async () => 't1',
    sendThreadFn: async (tid, text) => { sent.push(text); return { status: 202, ok: true, body: {} }; },
    aiModelFn: async () => 'magpie:kimi-test',
    aiFetchImpl: async () => { throw new Error('mock model offline'); },
    probeFn: async () => null,
  });
  const r = await guide.search('http://10.0.0.2/login');
  assert.equal(r.planSource, 'local');
  assert.ok(guide.data.planNote.includes('AI 未生效'));
  const h = await guide.handoff();
  assert.equal(h.ok, true);
  assert.ok(sent[0].includes('不要一上来就盲目弱口令爆破') || sent[0].includes('不要机械'));
  assert.ok(!sent[0].includes('请按下面顺序帮我一步步做'));
});

test('planWithAi returns clear reason when current model cannot be resolved', async () => {
  const r = await planWithAi({ input: 'x', localAnalysis: {}, fingerprint: null, groups: [], aiModelFn: async () => '', aiFetchImpl: async () => sseResponse('{}') });
  assert.equal(r.ok, false);
  assert.match(r.reason, /未获取到当前对话模型/);
});
