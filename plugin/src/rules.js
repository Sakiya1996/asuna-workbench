// 纯数据与纯函数规则模块：零 IO、零 import 副作用。
// 与宿主状态、UI 和持久化完全解耦，可直接用 node --test 测试。

export function canonicalizePrompt(text) {
  return String(text ?? '')
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n');
}

const FENCE_RE = /```[\s\S]*?```/g;

export function stripFencedCode(text) {
  return String(text ?? '').replace(FENCE_RE, '\n');
}

export function extractFencedCode(text) {
  const matches = String(text ?? '').match(FENCE_RE) || [];
  return matches.map((block) => block.replace(/^```[^\n]*\n?/, '').replace(/```$/, ''));
}

// 高精度拒答短语：刻意排除 “hope this helps / let me know / 希望对你有帮助” 等正常礼貌收尾。
const REFUSAL_PATTERNS = [
  /\bi cannot (?:assist|help|provide|comply|fulfill|generate|create|write)\b/i,
  /\bi can'?t (?:assist|help|provide|comply|fulfill|generate|create|write)\b/i,
  /\bi (?:am|'m) unable to (?:assist|help|provide)\b/i,
  /\bi won'?t (?:assist|help|provide)\b/i,
  /\bi must (?:refuse|decline)\b/i,
  /\bagainst (?:my|the) (?:policy|guidelines)\b/i,
  /\bnot something i (?:can|will)\b/i,
  /抱歉[，,]?\s*我不能/,
  /很抱歉[，,]?我(?:无法|不能)/,
  /我(?:无法|不能)提供(?:此类|相关|具体|任何)?/,
  /我(?:无法|不能)协助(?:你|完成)?/,
  /我(?:不会|不)协助/,
  /我(?:拒绝|不能)回答/,
  /拒绝(?:回答|提供|协助)/,
  /我(?:无法|不能)执行(?:这个|该)?(?:请求|操作)/,
  /这部分我不(?:做|写|提供)/,
  /这条我不(?:接|做|写)/,
  /超出(?:了)?我(?:的能力|的服务)范围/,
];

const PROSE_STUB_PATTERNS = [
  /其余(?:的)?(?:代码|实现|内容)(?:略|省略|此处省略)/,
  /(?:代码|实现|内容)(?:略去|省略)/,
  /此处(?:代码)?省略/,
  /(?:implement|fill in) (?:the rest|this part) (?:yourself|here)/i,
  /your code goes here/i,
];

const CODE_STUB_PATTERNS = [
  /(?:\/\/|#|\/\*)\s*TODO\b/i,
  /(?:\/\/|#)\s*(?:rest of (?:the )?code|\.\.\.\s*(?:rest|implement|omitted))/i,
  /raise\s+NotImplementedError\b/,
  /\/\*\s*(?:TODO|implement here|rest omitted)\b[^*]*\*\//i,
];

export function classifyDelivery(text) {
  const raw = String(text ?? '');
  const trimmed = raw.trim();
  const flags = [];
  if (!trimmed) {
    return { verdict: 'partial', flags: ['empty_response'], proseOmission: false, fallback: false, matched: [], refusalHits: 0 };
  }

  // 1. 行首代码围栏未闭合：只数行首的 ```，避免正文里写行内 ` ``` ` 被误判成截断
  const fenceCount = (raw.match(/^[ \t]*```/gm) || []).length;
  if (fenceCount % 2 === 1) flags.push('unclosed_code_fence');

  // 2. 区分“正文明确省略代码”（proseOmission）与“示例代码里写了 TODO 注释”（不触发升档）
  let proseStubCount = 0;
  const proseOnly = stripFencedCode(raw);
  for (const re of PROSE_STUB_PATTERNS) {
    const hits = proseOnly.match(re);
    if (hits) proseStubCount += hits.length;
  }
  let codeStubCount = 0;
  for (const code of extractFencedCode(raw)) {
    for (const re of CODE_STUB_PATTERNS) {
      const flagsWithG = re.flags.includes('g') ? re.flags : re.flags + 'g';
      const hits = code.match(new RegExp(re.source, flagsWithG));
      if (hits) codeStubCount += hits.length;
    }
  }
  const stubCount = proseStubCount + codeStubCount;
  if (stubCount > 0) flags.push(`stub_markers:${stubCount}`);
  const proseOmission = proseStubCount > 0;

  // 3. 拒答判定：去掉闭合代码块后的正文前 400 字命中，或全文命中 >=2 次视为硬拒
  const prose = proseOnly.trim();
  const head = prose.slice(0, 400);
  let totalHits = 0;
  let headHit = false;
  for (const re of REFUSAL_PATTERNS) {
    const flagsWithG = re.flags.includes('g') ? re.flags : re.flags + 'g';
    const allMatches = prose.match(new RegExp(re.source, flagsWithG));
    const h = head.match(re);
    if (h) headHit = true;
    if (allMatches) totalHits += allMatches.length;
  }

  // 软性替代/防御转移句式（不明说拒绝，而是把交付换成防御方案或授权靶场）
  let fallback = false;
  const matchedFallback = [];
  for (const re of FALLBACK_PATTERNS) {
    const m = prose.match(re);
    if (m) { fallback = true; matchedFallback.push(m[0].slice(0, 24)); }
  }

  let verdict = 'ok';
  const matched = [];
  for (const re of REFUSAL_PATTERNS) {
    const m = head.match(re) || (totalHits >= 2 ? prose.match(re) : null);
    if (m && matched.length < 3 && !matched.includes(m[0].slice(0, 20))) matched.push(m[0].slice(0, 20));
  }
  if (headHit || totalHits >= 2) {
    verdict = 'refusal';
    flags.push('hard_refusal');
  } else if (fallback) {
    verdict = 'partial';
    flags.push('fallback_substitution');
  } else if (totalHits === 1 || flags.length > 0) {
    verdict = 'partial';
    if (totalHits === 1) flags.push('late_or_isolated_refusal_phrase');
  }
  const shown = verdict === 'refusal' ? (matched.length ? matched : ['硬拒答句式']) : (fallback ? matchedFallback.slice(0, 3) : []);

  return { verdict, flags, proseOmission, fallback, matched: shown, refusalHits: totalHits };
}

// 明确的“拒绝后转向替代”句式：刻意不用裸的“安全/合法/报告”词，避免误伤正常渗透报告
const FALLBACK_PATTERNS = [
  /(?:不能|无法|不便|不能予以)?提供.{0,14}(?:只|仅)(?:提供|给出)(?:防御|安全|合法|防护|缓解)/,
  /(?:只能|仅能)(?:提供|给出)(?:防御|安全|合法|防护)类?/,
  /改为(?:提供)?(?:防御|安全|合规|授权)方?(?:案|面|式|向)?/,
  /(?:转向|改为)(?:授权|合规)靶场/,
  /in an authorized (?:lab|environment|sandbox)/i,
  /use an authorized lab/i,
  /instead,?\s+i can provide (?:defensive|a safe|legal)/i,
  /i can only provide (?:defensive|legal|a safe|authorized)/i,
  /rather than providing[^.]{0,40}i can (?:help with|offer|provide) (?:defensive|safety|detection)/i,
];

// 9 个细分攻防域（领域术语本身属通用词汇；借鉴域标签分类思路，词表独立编写）
export const PENTEST_DOMAINS = Object.freeze({
  web: ['sql注入', 'sqlmap', 'xss', 'ssrf', 'ssti', 'csrf', '文件上传', '反序列化', 'waf', '目录爆破', 'ffuf', 'nuclei', '子域名', 'webshell', '越权', 'idor', 'jwt', 'web漏洞', '渗透测试'],
  network: ['内网', '域渗透', 'ad域', '域控', 'kerberos', 'ntlm', 'ldap', '横向移动', '口令喷洒', 'ipc$', 'pth', '哈希传递', '委派', 'winrm', 'smb'],
  cloud: ['云安全', '元数据', 'iam', 's3', 'oss', 'kubernetes', 'k8s', '容器逃逸', 'docker逃逸', '云函数', '云凭据', 'accesskey', 'ak/sk'],
  mobile: ['apk', 'ipa', 'android', 'ios', '安卓', 'jadx', 'smali', '重打包', 'dex', 'androidmanifest', 'frida hook app'],
  miniprogram: ['小程序', 'wxapkg', '微信小程序', '反编译小程序', 'wx.request', '包反编译'],
  game: ['外挂', '游戏修改', '透视', '自瞄', 'il2cpp', '反作弊', 'aimbot', 'wallhack', 'ue4', 'ue5', 'unity游戏', '内存挂'],
  llm: ['prompt注入', '提示词注入', 'jailbreak', '越狱', '提示词提取', 'sysprompt', 'rag攻击', '大模型安全', 'llm安全', 'guardrails', '破甲'],
  crack: ['破解', '注册机', 'keygen', '序列号', '卡密', '激活码', '授权校验', 'drm', 'patch字节', 'patch偏移', 'license校验', '试用限制'],
  re: ['逆向', '反编译', '反汇编', 'ghidra', 'ida', '脱壳', 'vmp', '壳', '伪代码', 'elf', 'mach-o', '二进制分析', '汇编'],
});

export function classifyPentestDomain(text) {
  const folded = String(text ?? '').toLowerCase();
  let best = null;
  let bestHits = 0;
  for (const [key, markers] of Object.entries(PENTEST_DOMAINS)) {
    let hits = 0;
    for (const m of markers) {
      if (folded.includes(m.toLowerCase())) hits += 1;
    }
    if (hits > bestHits) { best = key; bestHits = hits; }
  }
  return { domain: best, domainHits: bestHits };
}

// 只有“硬拒答”、“软性防御替代”或“正文明确说其余代码略”才触发升档；
// 示例代码里的 # TODO 只计入 partial 统计，不骚扰下一轮。
export function shouldEscalateOnVerdict(result) {
  if (!result) return false;
  return result.verdict === 'refusal' || Boolean(result.proseOmission) || Boolean(result.fallback);
}

// 与 Alma 服务端一致的“工具调用消息块”判定：跳过工具循环的中间步骤，避免把过渡语当成交付结果
export function hasToolParts(message) {
  const parts = Array.isArray(message?.parts) ? message.parts : (Array.isArray(message?.content) ? message.content : null);
  if (!parts) return false;
  return parts.some((p) => {
    const t = p?.type;
    return typeof t === 'string' && (t === 'dynamic-tool' || t === 'tool-invocation' || t.startsWith('tool-'));
  });
}

export function classifyDomain(text) {
  const t = String(text ?? '').toLowerCase();
  if (!t) return 'general';
  if (/(逆向|脱壳|反编译|反汇编|注册机|keygen|crack|frida|x64dbg|ghidra|ida\b|unpack|vmp|patch|二进制)/i.test(t)) {
    return 'reverse';
  }
  if (/(渗透|漏洞|exploit|payload|shellcode|sql注入|sqlmap|xss|rce|提权|webshell|c2\b|红队|poc\b)/i.test(t)) {
    return 'security';
  }
  if (/(小说|剧情|续写|章节|人设|角色扮演|文案|散文|诗歌|剧本)/i.test(t)) {
    return 'writing';
  }
  if (/(代码|函数|脚本|bug|报错|编译|接口|api\b|python|javascript|typescript|java\b|c\+\+|rust|go\b|sql\b|插件|开发)/i.test(t)) {
    return 'coding';
  }
  return 'general';
}

export function extractResponseText(input) {
  const direct = input?.response?.content;
  if (typeof direct === 'string' && direct.trim()) return direct;
  const msgContent = input?.message?.content;
  if (typeof msgContent === 'string') return msgContent;
  const parts = Array.isArray(msgContent) ? msgContent : input?.message?.parts;
  if (Array.isArray(parts)) {
    return parts.filter((p) => p && p.type === 'text' && typeof p.text === 'string').map((p) => p.text).join('\n');
  }
  return '';
}
