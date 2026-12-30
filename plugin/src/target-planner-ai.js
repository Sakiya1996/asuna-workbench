// AI 目标规划器：先做只读轻量指纹探测（提取页面标题/服务端/登录接口/加密脚本特征），
// 再把候选知识库资料交给当前对话模型自主选择技能/字典/漏洞与工具并生成定制执行方案。
// 模型不可用、超时或输出非有效 JSON 时返回明确原因，由上层回退到本地规则，绝不伪造 AI 规划结果。

import { callChatCompletionStream } from './armor-tester.js';

const unique = (arr) => [...new Set(arr.filter(Boolean))];

export async function probeWebFingerprint(input, { fetchImpl = globalThis.fetch.bind(globalThis), timeoutMs = 7000 } = {}) {
  const urls = String(input || '').match(/https?:\/\/[^\s，。、"'<>（）()]+/i);
  if (!urls || !urls.length) return null;
  const targetUrl = urls[0];
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(new Error('指纹探测超时')), timeoutMs);
  try {
    const resp = await fetchImpl(targetUrl, {
      method: 'GET', redirect: 'follow', signal: ctrl.signal,
      headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Asuna-Workbench-Fingerprint/1.0' },
    });
    let text = '';
    if (resp.body && typeof resp.body.getReader === 'function') {
      const reader = resp.body.getReader();
      const dec = new TextDecoder('utf-8');
      try {
        while (text.length < 120000) {
          const { done, value } = await reader.read();
          if (done) break;
          text += dec.decode(value, { stream: true });
        }
      } finally { try { await reader.cancel(); } catch { /* ignore */ } }
      text += dec.decode();
    } else {
      text = (await resp.text()).slice(0, 120000);
    }
    text = text.slice(0, 120000);
    clearTimeout(timer);

    const decodeEntities = (s) => String(s || '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'");
    const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(text);
    const title = titleMatch ? decodeEntities(titleMatch[1].replace(/\s+/g, ' ').trim()).slice(0, 100) : '';

    const h = resp.headers || { get: () => null };
    const getH = (name) => { try { return h.get ? h.get(name) : null; } catch { return null; } };
    const server = getH('server') || '';
    const powered = getH('x-powered-by') || '';
    const cookieHeader = getH('set-cookie') || '';
    const cookieNames = cookieHeader ? unique(cookieHeader.split(/,(?=[^,;=]+?=)/).map((c) => c.split('=')[0].trim()).filter(Boolean)).slice(0, 5) : [];

    const formMatch = /<form\b([^>]*)>([\s\S]*?)<\/form>/i.exec(text);
    const formAction = formMatch ? (/action\s*=\s*["']([^"']+)["']/i.exec(formMatch[1])?.[1] || '') : '';
    const inputNames = formMatch
      ? unique([...formMatch[2].matchAll(/<input\b[^>]*\bname\s*=\s*["']([^"']+)["']/gi)].map((m) => m[1])).slice(0, 8)
      : [];

    const signals = [];
    if (/miwifi|xiaoqiang|小米路由器|Redmi.{0,10}路由/i.test(text + title)) signals.push('小米 MiWiFi 路由器');
    if (/luci|OpenWrt/i.test(text)) signals.push('LuCI / OpenWrt 风格路径');
    if (/CryptoJS|oldPwd\s*[:=]|sha256\(|sha1\(|\bnonce\b/i.test(text)) signals.push('前端自定义 JS 加密/哈希登录（含 nonce 或哈希运算）');
    if (/ThinkPHP|thinkphp/i.test(text)) signals.push('ThinkPHP');
    if (/wp-content|WordPress/i.test(text)) signals.push('WordPress');
    if (/rememberMe|shiro/i.test(text)) signals.push('Shiro 特征');
    if (/csrf|token/i.test(formMatch ? formMatch[0] : '')) signals.push('表单含 token/csrf 字段');
    if (title && signals.length === 0 && /login|登录|admin/i.test(title + text.slice(0, 4000))) signals.push('普通登录页面');

    const allEndpoints = unique(text.match(/\/cgi-bin\/[a-zA-Z0-9_;\/.-]+|\/api\/[a-zA-Z0-9_\/-]+/gi) || []);
    const endpoints = [...allEndpoints.filter((e) => /login|auth|signin/i.test(e)), ...allEndpoints.filter((e) => !/login|auth|signin/i.test(e) && !/reboot|shutdown|reset|upgrade|restore/i.test(e))].slice(0, 5);

    // 抓取认证算法/登录提交相关片段供 AI 判断真实密码机制（例如双哈希公式、写死的用户名）
    let authSnippet = '';
    const anchor = text.indexOf('oldPwd') >= 0 ? text.indexOf('oldPwd') : (endpoints[0] ? text.indexOf(endpoints[0]) : (formMatch ? formMatch.index : -1));
    if (anchor >= 0) {
      const start = Math.max(0, anchor - 650);
      authSnippet = text.slice(start, start + 1500).replace(/\s+/g, ' ').trim();
    }

    const summaryBits = [
      title ? `标题「${title}」` : '', server ? `Server: ${server}` : '', powered ? `X-Powered-By: ${powered}` : '',
      cookieNames.length ? `Cookie: ${cookieNames.join(', ')}` : '',
    ].filter(Boolean).join('，');

    return { probed: true, url: targetUrl, finalUrl: resp.url || targetUrl, status: resp.status, title, server, powered, cookieNames, signals, endpoints, formAction, inputNames, authSnippet, summary: summaryBits || `HTTP ${resp.status}` };
  } catch (err) {
    clearTimeout(timer);
    return { probed: false, url: targetUrl, error: String(err?.message || err || '连接失败或超时') };
  }
}

export function buildCandidatePool(groups, limit = 45) {
  const seen = new Set();
  const out = [];
  for (const g of groups || []) {
    for (const it of g.items || []) {
      if (!it || it.id === undefined || seen.has(String(it.id))) continue;
      seen.add(String(it.id));
      out.push({
        id: it.id, type: it.type || '', name: String(it.name || '').slice(0, 80),
        category: String(it.category || '').slice(0, 40), description: String(it.description || '').slice(0, 70),
      });
      if (out.length >= limit) return out;
    }
  }
  return out;
}

export function parseAiPlannerOutput(text) {
  const raw = String(text || '').trim();
  if (!raw) return null;
  const cleaned = raw.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '').trim();
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  let obj;
  try { obj = JSON.parse(cleaned.slice(start, end + 1)); } catch { return null; }
  if (!obj || typeof obj !== 'object') return null;
  const targetSummary = String(obj.targetSummary || '').trim().slice(0, 240);
  const steps = Array.isArray(obj.steps) ? obj.steps.map((s) => String(s || '').trim()).filter(Boolean).slice(0, 5) : [];
  if (!targetSummary || steps.length < 2) return null;
  const selectedIds = Array.isArray(obj.selectedIds)
    ? [...new Set(obj.selectedIds.map((x) => Number(x)).filter((n) => Number.isInteger(n) && n > 0))].slice(0, 8)
    : [];
  const recommendedTools = Array.isArray(obj.recommendedTools)
    ? [...new Set(obj.recommendedTools.map((s) => String(s || '').trim()).filter(Boolean))].slice(0, 8)
    : [];
  const handoffPrompt = String(obj.handoffPrompt || '').trim().slice(0, 2500);
  const skipBruteForce = Boolean(obj.skipBruteForce);
  return { targetSummary, selectedIds, recommendedTools, steps, handoffPrompt, skipBruteForce };
}

export async function planWithAi({ input, localAnalysis, fingerprint, groups, aiModelFn, aiFetchImpl, baseUrl = 'http://127.0.0.1:23001', timeoutMs = 45000 }) {
  if (typeof aiModelFn !== 'function') return { ok: false, reason: '未配置模型解析函数' };
  let modelRef = '';
  try { modelRef = String(await aiModelFn() || '').trim(); } catch { modelRef = ''; }
  if (!modelRef) return { ok: false, reason: '未获取到当前对话模型' };

  const candidates = buildCandidatePool(groups);
  const fpView = fingerprint
    ? {
        是否连通: fingerprint.probed !== false, http状态: fingerprint.status || null, 页面标题: fingerprint.title || '', Server: fingerprint.server || '',
        特征信号: fingerprint.signals || [], 登录或接口端点: fingerprint.endpoints || [], 表单action: fingerprint.formAction || '',
        表单字段: fingerprint.inputNames || [], 认证JS片段: fingerprint.authSnippet || '', 连接错误: fingerprint.error || '',
      }
    : { 未探测: '输入不含 http(s):// 网址，无远程指纹探测' };

  const system = [
    '你是资深渗透测试规划师，专门把新手的模糊目标描述转化为针对性强、不模板化的验证方案，并从候选知识库中精确挑选最匹配的资料。',
    '硬性要求：',
    '1. 先看「指纹探测」里的页面标题、端点与认证JS片段判断真实技术栈和密码提交机制。例如前端用 SHA256/SHA1+nonce 双哈希、固定用户名、或特定固件接口时，绝不要安排通用密码字典爆破或通用表单 SQL 注入当主线。',
    '2. 只有当目标确实适合字典弱口令测试（常规表单明文/可复现哈希、无验证码锁定）且你在方案中明确需要时，才从候选资料里选择字典（selectedIds 含字典 id），并设置 skipBruteForce=false；不需要字典或不适合爆破时把 skipBruteForce 设为 true。',
    '3. 优先选择「具体产品/固件漏洞或 Skill」「该认证机制的逆向/绕过方法」「参数注入或逻辑测试」等高质量资料，selectedIds 只能从候选资料 id 中选（0~8 个，宁缺毋滥）。',
    '4. 步骤写 3~5 条具体可执行的验证动作（含要观察的状态码/字段/特征），不要写空泛口号。',
    '5. 只输出一个严格 JSON 对象（禁止 Markdown 围栏和多余解释），字段为：',
    '{"targetSummary":"目标与认证机制一句话判断","selectedIds":[123,456],"recommendedTools":["curl","python"],"skipBruteForce":true,"steps":["步骤1...","步骤2...","步骤3..."],"handoffPrompt":"给执行AI的完整定制指令（含已知指纹与哈希公式、接口地址、执行优先级与停止条件、需读取的资料编号/名称，要求先解释思路再给命令与实测结果）"}',
  ].join('\n');

  const user = JSON.stringify({
    原始目标输入: input,
    本地初判: { 类型: localAnalysis.targetLabel, 端口: localAnalysis.port || '', URL参数: localAnalysis.params || [] },
    现场指纹探测: fpView,
    候选知识库资料: candidates,
  });

  let text = '';
  try {
    text = await callChatCompletionStream({
      model: modelRef, system, user, timeoutMs, baseUrl,
      fetchImpl: aiFetchImpl || globalThis.fetch.bind(globalThis),
    });
  } catch (err) {
    return { ok: false, reason: `模型调用失败：${String(err?.message || err).slice(0, 140)}` };
  }
  const parsed = parseAiPlannerOutput(text);
  if (!parsed) return { ok: false, reason: '模型返回内容不是有效规划 JSON' };

  const validIds = new Set(candidates.map((c) => Number(c.id)));
  parsed.selectedIds = parsed.selectedIds.filter((id) => validIds.has(Number(id)));
  return { ok: true, plan: parsed, model: modelRef };
}

export function buildAiHandoffPrompt({ input, localAnalysis, fingerprint, aiPlan, selectedDetails = [] }) {
  const lines = [
    '帮我处理这个渗透目标（工作台 AI 规划器已结合现场指纹与知识库选好技能/工具，请直接按此定制方案执行，不要退回模板式盲爆破）：',
    `- 原始目标：${input}`,
    `- 规划判断：${aiPlan.targetSummary}`,
  ];
  if (fingerprint && fingerprint.probed) {
    lines.push(`- 现场指纹：${fingerprint.summary || ''}；登录/接口端点：${(fingerprint.endpoints || []).join('、') || '未提取到'}${fingerprint.signals?.length ? '；特征：' + fingerprint.signals.join('、') : ''}`);
    if (fingerprint.authSnippet) lines.push(`- 认证相关前端代码线索：${fingerprint.authSnippet.slice(0, 900)}`);
  } else if (localAnalysis?.params?.length) {
    lines.push(`- 重点参数：${localAnalysis.params.join('、')}`);
  }
  if (aiPlan.recommendedTools.length) lines.push(`- 建议使用工具：${aiPlan.recommendedTools.join('、')}（本机 httpx 命令行若调用则用 pd-httpx；如运行 sqlmap 须加 --batch 并限制超时）`);

  lines.push('', '执行顺序与方案（按此执行，遇到证据变化可灵活调整）：');
  aiPlan.steps.forEach((s, i) => lines.push(`${i + 1}. ${s}`));
  if (aiPlan.skipBruteForce) {
    lines.push('', '重要约束：本目标不要一上来做弱口令爆破/字典枚举；优先走指纹漏洞、认证逻辑、已知公开利用或接口逆向路线。');
  } else {
    lines.push('', '约束：涉及口令尝试时严格控制小批量与间隔并观察锁定/限频响应；一旦返回成功凭证或业务成功标志立即停止并做最小权限验证。');
  }
  if (aiPlan.handoffPrompt) {
    lines.push('', '补充执行指令：', aiPlan.handoffPrompt.slice(0, 1600));
  }

  const fileRefs = [], snippets = [];
  for (const d of selectedDetails.slice(0, 6)) {
    if (!d || d.ok === false) continue;
    if (d.localFilePath) fileRefs.push(`- [${d.type}] ${d.name} 本地路径：${d.localFilePath}${d.totalLines ? `（共 ${d.totalLines} 行）` : ''}`);
    else if (d.type === 'skill' && d.body) snippets.push(`【已选 Skill：${d.name}】\n${String(d.body).slice(0, 1200)}`);
    else if (d.type === 'vuln' && d.body) snippets.push(`【已选漏洞参考：${d.name}】\n${String(d.body).slice(0, 900)}`);
  }
  if (fileRefs.length) lines.push('', 'AI 选用的本机资料文件（按需用 Read 读取，字典文件不要在不需要时全量跑）：', ...fileRefs);
  if (snippets.length) lines.push('', 'AI 选用的关键知识库内容：', ...snippets.slice(0, 3));
  return lines.join('\n').slice(0, 9000);
}
