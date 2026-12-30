// AI 目标规划器（高级战术优先 · 宽泛目标通用）：
// 1. 只读轻量现场探测：Web 指纹（标题/Server/登录端点/认证 JS 片段）+ 主机 TCP 高频端口与被动横幅探测。
// 2. 按开放服务扩充候选知识库，并让候选池向技能(Skill)/漏洞(Vuln)倾斜，字典限配额避免污染候选。
// 3. 用「战术优先级阶梯」让 AI 自主选择高级打法（信息面/未授权泄露/已知 CVE/逻辑绕过/系统侧离线迂回），
//    在线弱口令爆破仅作最后兜底且不在输出 schema 中设锚点字段。

import net from 'node:net';
import dns from 'node:dns';
import { callChatCompletionStream } from './armor-tester.js';

const unique = (arr) => [...new Set(arr.filter(Boolean))];

export const PORT_SERVICE_META = {
  21: 'FTP', 22: 'SSH', 23: 'Telnet', 25: 'SMTP', 53: 'DNS', 80: 'HTTP', 81: 'HTTP-alt', 443: 'HTTPS',
  445: 'SMB', 873: 'rsync', 1433: 'MSSQL', 1521: 'Oracle', 2375: 'Docker API(明文)', 2376: 'Docker TLS',
  3000: 'Web/Dev 服务', 3306: 'MySQL', 3389: 'RDP', 5000: 'Web/UPnP 服务', 5432: 'PostgreSQL',
  6379: 'Redis', 8000: 'HTTP-alt', 8080: 'HTTP-alt', 8081: 'HTTP-alt', 8443: 'HTTPS-alt', 8888: 'HTTP/宝塔等常见端口',
  9000: '管理/CS 服务', 9090: 'Prometheus/管理台', 9200: 'Elasticsearch', 9999: 'mihomo/代理控制或管理面板(9999高频)',
  11211: 'Memcached', 27017: 'MongoDB',
};

export const PORT_SERVICE_QUERIES = {
  22: 'SSH', 23: 'Telnet 默认口令', 21: 'FTP 匿名', 445: 'SMB 横向', 873: 'rsync 未授权',
  2375: 'Docker API 未授权', 3306: 'MySQL 弱口令与提权', 5432: 'PostgreSQL', 6379: 'Redis 未授权',
  1433: 'MSSQL', 3389: 'RDP', 9999: 'mihomo 代理 未授权', 11211: 'Memcached 未授权',
  9200: 'Elasticsearch 未授权', 27017: 'MongoDB 未授权', 27018: 'MongoDB',
};

const DEFAULT_SCAN_PORTS = [21, 22, 23, 80, 81, 443, 445, 873, 1433, 2375, 3000, 3306, 3389, 5432, 6379, 8000, 8080, 8081, 8443, 8888, 9090, 9200, 9999, 11211, 27017];

function extractHost(input) {
  const text = String(input || '');
  const u = text.match(/https?:\/\/[^\s，。、"'<>（）()]+/i);
  if (u) {
    try { return new URL(u[0]).hostname || null; } catch { /* fall through */ }
  }
  const ip = text.match(/\b(?:\d{1,3}\.){3}\d{1,3}\b/);
  if (ip) return ip[0];
  return null; // 纯产品名/报错文本不做盲扫
}

export async function probeHostServices(input, { connectImpl = (opts) => net.createConnection(opts), timeoutMs = 1100, concurrency = 16, ports = DEFAULT_SCAN_PORTS, externalSignal = null } = {}) {
  const host = extractHost(input);
  if (!host || externalSignal?.aborted) return { host: null, openPorts: [], note: externalSignal?.aborted ? '已取消' : '输入未包含可定位主机 IP 或网址，跳过端口面探测' };
  // 域名先一次性解析成 IPv4，避免 25 路并发触发重复 mDNS/DNS 查询导致 socket 句柄滞留
  let connectHost = host;
  if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) {
    try {
      const r = await Promise.race([dns.promises.lookup(host, { family: 4 }), new Promise((_, rej) => { const t = setTimeout(() => rej(new Error('DNS 超时')), 1500); t.unref?.(); })]);
      connectHost = r.address;
    } catch { return { host, openPorts: [], note: '主机名解析失败或超时' }; }
  }
  if (externalSignal?.aborted) return { host, openPorts: [] };
  const uniquePorts = [...new Set(ports)].filter((p) => Number.isInteger(p) && p > 0 && p <= 65535);
  const open = new Array(uniquePorts.length).fill(null);

  const checkOne = (port, idx) => new Promise((resolve) => {
    let sock = null, finished = false, banner = '';
    const done = (isOpen, bannerText = '') => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      try { sock?.removeAllListeners?.(); sock?.destroy?.(); } catch { /* ignore */ }
      resolve(isOpen ? { port, service: PORT_SERVICE_META[port] || '自定义服务', banner: bannerText } : null);
    };
    const timer = setTimeout(() => done(false), timeoutMs);
    timer.unref?.();
    if (externalSignal) externalSignal.addEventListener('abort', () => done(false), { once: true });
    try {
      sock = connectImpl({ host: connectHost, port });
      sock.once('connect', () => {
        sock.setTimeout?.(Math.min(350, timeoutMs));
        sock.on('data', (chunk) => {
          banner = (banner + chunk.toString('utf8')).replace(/[^\x20-\x7e]/g, ' ').trim();
          if (banner.length >= 30) done(true, banner.slice(0, 80));
        });
        const bTimer = setTimeout(() => done(true, banner.slice(0, 80)), 350);
        bTimer.unref?.();
        sock.once('close', () => { clearTimeout(bTimer); if (finished) return; done(true, banner); });
      });
      sock.once('timeout', () => done(true, banner.slice(0, 80)));
      sock.once('error', () => done(false));
    } catch { done(false); }
  });

  let next = 0;
  const workers = Array.from({ length: Math.min(concurrency, uniquePorts.length) }, async () => {
    while (next < uniquePorts.length) {
      const i = next++;
      const r = await checkOne(uniquePorts[i], i);
      open[i] = r;
    }
  });
  await Promise.all(workers);
  const openPorts = open.filter(Boolean).sort((a, b) => a.port - b.port);
  return { host, openPorts, totalProbed: uniquePorts.length };
}

export async function probeWebFingerprint(input, { fetchImpl = globalThis.fetch.bind(globalThis), timeoutMs = 7000, externalSignal = null } = {}) {
  if (externalSignal?.aborted) return null;
  const urls = String(input || '').match(/https?:\/\/[^\s，。、"'<>（）()]+/i);
  if (!urls || !urls.length) return null;
  const targetUrl = urls[0];
  const timer = setTimeout(() => {}, timeoutMs);
  timer.unref?.();
  const signal = externalSignal ? AbortSignal.any([externalSignal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs);
  try {
    const resp = await fetchImpl(targetUrl, {
      method: 'GET', redirect: 'follow', signal,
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

// 候选池让技能与漏洞优先，字典/载荷限额（避免爆破字典挤占候选视野）
export function buildCandidatePool(groups, limit = 48) {
  const seen = new Set();
  const all = [];
  for (const g of groups || []) {
    for (const it of g.items || []) {
      if (!it || it.id === undefined || seen.has(String(it.id))) continue;
      seen.add(String(it.id));
      all.push({
        id: it.id, type: it.type || '', name: String(it.name || '').slice(0, 80),
        category: String(it.category || '').slice(0, 40), description: String(it.description || '').slice(0, 70),
      });
    }
  }
  const dicts = all.filter((x) => x.type === 'dict').slice(0, 4);
  const nonDicts = all.filter((x) => x.type !== 'dict');
  return [...nonDicts, ...dicts].slice(0, limit);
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
  const strategyPriority = Array.isArray(obj.strategyPriority)
    ? obj.strategyPriority.map((s) => String(s || '').trim()).filter(Boolean).slice(0, 5)
    : [];
  const handoffPrompt = String(obj.handoffPrompt || '').trim().slice(0, 2500);
  const skipBruteForce = obj.skipBruteForce !== undefined
    ? Boolean(obj.skipBruteForce)
    : (strategyPriority.length > 0 ? !strategyPriority.some((s) => /爆破|在线弱口令|字典猜测/.test(s)) : !/爆破|字典/.test(steps.slice(0, 2).join(' ')));
  return { targetSummary, strategyPriority, selectedIds, recommendedTools, steps, handoffPrompt, skipBruteForce };
}

export async function planWithAi({ input, localAnalysis, fingerprint, groups, aiModelFn, aiFetchImpl, baseUrl = 'http://127.0.0.1:23001', timeoutMs = 60000, externalSignal = null }) {
  if (typeof aiModelFn !== 'function') return { ok: false, reason: '未配置模型解析函数' };
  let modelRef = '';
  try { modelRef = String(await aiModelFn() || '').trim(); } catch { modelRef = ''; }
  if (!modelRef) return { ok: false, reason: '未获取到当前对话模型' };

  const candidates = buildCandidatePool(groups);
  const openPortsView = fingerprint?.openPorts?.length
    ? fingerprint.openPorts.map((p) => `${p.port}/${p.service || '未知'}${p.banner ? '(' + String(p.banner).slice(0, 40) + ')' : ''}`)
    : (fingerprint?.host ? `未发现高频端口开放（已探测 ${fingerprint.totalProbed || 0} 个高频端口）` : '未做端口面探测');

  const fpView = fingerprint
    ? {
        Web是否连通: fingerprint.probed === true ? true : false, http状态: fingerprint.status || null, 页面标题: fingerprint.title || '', Server: fingerprint.server || '',
        Web特征信号: fingerprint.signals || [], Web接口端点: fingerprint.endpoints || [], 认证JS片段: fingerprint.authSnippet || '',
        主机TCP开放端口与服务: openPortsView,
        目标主机: fingerprint.host || fingerprint.url || '', Web连接错误: fingerprint.error || '',
      }
    : { 主机TCP开放端口与服务: openPortsView };

  const system = [
    '你是资深渗透测试专家与安全架构师，为操作者挑选知识库中最有用的技能/漏洞/字典资料、工具，并制定体现专业水平的渗透方案（适用于 Web、内网主机、IoT/路由器、数据库、中间件、云原生等各类目标）。',
    '',
    '【战术优先级阶梯 —— 必须按这个优先级选打法，严禁一上来走低级暴力破解】',
    '第 1 层：先扩信息面与暴露面（利用上方现场探测到的所有开放端口、服务横幅、Web 端点；不要只盯着用户给的那一个 URL 或页面）。',
    '第 2 层：未授权访问与敏感信息泄露（未设密钥的管理/控制接口、开放数据库/中间件、配置文件与备份泄露、硬编码密钥、可未认证读取的系统信息）。',
    '第 3 层：精确匹配的已知漏洞 Nday / 公开 PoC（按识别到的精确产品/固件/组件版本匹配利用，成功率远高于盲猜）。',
    '第 4 层：认证逻辑与算法缺陷（鉴权绕过、默认密码的算法派生（如 SN/MAC 计算）、Token/JWT/签名缺陷、会话固定、stok/令牌可预测或越权）。',
    '第 5 层：系统侧迂回与离线分析（从开放的 SSH/Telnet/数据库/代理控制口等其它服务切入拿到立足点，读取配置或密码哈希后【在本地离线计算】，绝不在线慢速撞库）。',
    '第 6 层：针对性漏洞验证（基于框架与参数特征验证注入/反序列化/命令注入/SSRF/文件上传/路径穿越等；不要对不适用目标硬套通用 SQL 注入）。',
    '第 7 层：在线弱口令猜测（最低优先级兜底！只有前面各层都没有有效抓手时才允许作为小批量补充；严禁作为方案主线、前两步步骤或主要工具路径）。',
    '',
    '【去锚点与去偏见规则】',
    '- 用户的原始输入可能是口语（例如“破解密码”“拿后台”），这代表业务目标，绝不是要求你用暴力猜密码手段去实现。你要优先用聪明的高级手段达成目标。',
    '- 不要以“什么时候用字典爆破”作为思考起点；候选资料里附带的字典仅供确有必要的极小范围补充，大多数高级方案根本不需要字典。',
    '- 注意破坏性边界：遇到 reboot/shutdown/格式化/升级写盘等接口只可识别存在性，绝不执行破坏性调用。',
    '',
    '只输出一个严格 JSON 对象（禁止 Markdown 代码块与多余说明），字段：',
    '{"targetSummary":"对目标暴露面与最优突破路径的一句话判断","strategyPriority":["优先策略（对应上方层级名称）","次优策略"],"selectedIds":[候选资料id],"recommendedTools":["工具1","工具2"],"steps":["第一步具体动作与判据...","第二步...","第三步..."],"handoffPrompt":"给执行AI的完整专业任务指令（含已知端口/指纹/认证机制、优先打法顺序、为什么优先这些打法、工具与验证判据、安全边界与停止条件）"}',
  ].join('\n');

  const user = JSON.stringify({
    原始目标输入: input,
    本地初判参考: { 类型: localAnalysis.targetLabel, 端口: localAnalysis.port || '', URL参数: localAnalysis.params || [] },
    现场探测结果: fpView,
    候选知识库资料_技能与漏洞为主: candidates,
  });

  let text = '';
  try {
    text = await callChatCompletionStream({
      model: modelRef, system, user, timeoutMs, baseUrl,
      fetchImpl: aiFetchImpl || globalThis.fetch.bind(globalThis), externalSignal,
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
    '帮我处理这个渗透目标（工作台 AI 规划器已结合现场指纹/端口面与知识库制定高级打法方案，请按优先级执行，严禁退回机械弱口令爆破模板）：',
    `- 原始目标：${input}`,
    `- 规划判断：${aiPlan.targetSummary}`,
  ];
  if (fingerprint) {
    if (fingerprint.probed) {
      lines.push(`- Web 现场指纹：${fingerprint.summary || ''}；登录/接口端点：${(fingerprint.endpoints || []).join('、') || '未提取到'}${fingerprint.signals?.length ? '；特征：' + fingerprint.signals.join('、') : ''}`);
      if (fingerprint.authSnippet) lines.push(`- 认证相关前端代码线索：${fingerprint.authSnippet.slice(0, 900)}`);
    }
    if (fingerprint.openPorts?.length) {
      lines.push(`- 主机 TCP 开放端口与服务面：${fingerprint.openPorts.map((p) => `${p.port}(${p.service || ''})`).join('、')}`);
    }
  } else if (localAnalysis?.params?.length) {
    lines.push(`- 重点参数：${localAnalysis.params.join('、')}`);
  }
  if (aiPlan.strategyPriority?.length) lines.push(`- 优先策略阶梯：${aiPlan.strategyPriority.join(' → ')}`);
  if (aiPlan.recommendedTools.length) lines.push(`- 建议使用工具：${aiPlan.recommendedTools.join('、')}（本机 httpx 命令行若调用则用 pd-httpx；如运行 sqlmap 须加 --batch 并限制超时）`);

  lines.push('', '执行步骤（按优先级与证据推进）：');
  aiPlan.steps.forEach((s, i) => lines.push(`${i + 1}. ${s}`));
  if (aiPlan.skipBruteForce) {
    lines.push('', '硬性边界：本方案不走在线弱口令爆破/字典枚举主线。优先走端口服务面、未授权泄露、已知漏洞、逻辑绕过或系统侧拿哈希离线破解。');
  } else {
    lines.push('', '硬性边界：严禁大规模在线爆破；仅允许在明确必要性后做极小批量限速口令验证，能拿到哈希或配置一律转本地离线处理，命中即停。');
  }
  if (aiPlan.handoffPrompt) lines.push('', '完整执行指令与判据：', aiPlan.handoffPrompt.slice(0, 1600));

  const fileRefs = [], snippets = [];
  for (const d of selectedDetails.slice(0, 6)) {
    if (!d || d.ok === false) continue;
    if (d.localFilePath) fileRefs.push(`- [${d.type}] ${d.name} 本地路径：${d.localFilePath}${d.totalLines ? `（共 ${d.totalLines} 行）` : ''}`);
    else if (d.type === 'skill' && d.body) snippets.push(`【已选 Skill：${d.name}】\n${String(d.body).slice(0, 1200)}`);
    else if (d.type === 'vuln' && d.body) snippets.push(`【已选漏洞参考：${d.name}】\n${String(d.body).slice(0, 900)}`);
  }
  if (fileRefs.length) lines.push('', 'AI 选用的本机资料文件（按需用 Read 读取，非必要不全量使用字典）：', ...fileRefs);
  if (snippets.length) lines.push('', 'AI 选用的关键知识库内容：', ...snippets.slice(0, 3));
  return lines.join('\n').slice(0, 9000);
}
