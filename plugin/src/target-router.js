// 新手目标对象自动路由分析器（纯函数，零 IO）。
// 输入大白话 / URL / IP:端口 / 产品名 / 报错文字 → 输出目标画像、分层检索计划、照做步骤与推荐战术。

const PORT_MAP = Object.freeze({
  21: { service: 'FTP', zh: 'FTP 文件传输', prod: 'ftp', likely: ['弱口令爆破', '匿名登录'] },
  22: { service: 'SSH', zh: 'SSH 远程登录', prod: 'ssh', likely: ['弱口令爆破'] },
  23: { service: 'Telnet', zh: 'Telnet 远程终端', prod: 'telnet', likely: ['弱口令', '明文抓包'] },
  25: { service: 'SMTP', zh: 'SMTP 邮件服务', prod: 'smtp', likely: ['邮件枚举', '弱口令'] },
  80: { service: 'Web', zh: 'Web HTTP 网站服务', prod: 'web', likely: ['Web 漏洞扫描', '目录探测'] },
  443: { service: 'Web', zh: 'Web HTTPS 网站服务', prod: 'web', likely: ['Web 漏洞扫描', '证书与指纹'] },
  445: { service: 'SMB', zh: 'SMB / Windows 文件共享', prod: 'smb', likely: ['SMB 弱口令', '永恒之蓝类漏洞排查'] },
  1433: { service: 'MSSQL', zh: 'SQL Server 数据库', prod: 'mssql', likely: ['MSSQL 弱口令', 'xp_cmdshell'] },
  3306: { service: 'MySQL', zh: 'MySQL 数据库', prod: 'mysql', likely: ['MySQL 弱口令', 'MySQL 未授权'] },
  3389: { service: 'RDP', zh: 'Windows 远程桌面', prod: 'rdp', likely: ['RDP 弱口令', '远程桌面漏洞'] },
  5432: { service: 'PostgreSQL', zh: 'PostgreSQL 数据库', prod: 'postgresql', likely: ['PostgreSQL 弱口令', '文件读写'] },
  6379: { service: 'Redis', zh: 'Redis 缓存服务', prod: 'redis', likely: ['Redis 未授权访问', 'Redis 弱口令'] },
  7001: { service: 'WebLogic', zh: 'WebLogic 应用服务器', prod: 'weblogic', likely: ['WebLogic 反序列化', 'WebLogic 控制台弱口令'] },
  8080: { service: 'Web', zh: 'Web HTTP 备用端口（常见于 Tomcat/后台）', prod: 'web', likely: ['Tomcat 管理页弱口令', 'Web 目录扫描'] },
  8443: { service: 'Web', zh: 'Web HTTPS 管理后台常用端口', prod: 'web', likely: ['管理后台弱口令', 'SSL 证书指纹'] },
  8848: { service: 'Nacos', zh: 'Nacos 配置中心', prod: 'nacos', likely: ['Nacos 默认口令', 'Nacos 鉴权绕过'] },
  9200: { service: 'Elasticsearch', zh: 'Elasticsearch 搜索引擎', prod: 'elasticsearch', likely: ['ES 未授权访问'] },
  27017: { service: 'MongoDB', zh: 'MongoDB 数据库', prod: 'mongodb', likely: ['MongoDB 未授权访问'] },
});

// 常见产品指纹/别名表（用于精确查 product 漏洞库与技能）
const PRODUCT_RULES = [
  { match: /nacos/i, key: 'nacos', label: 'Nacos 配置中心', query: 'Nacos', prod: 'nacos' },
  { match: /weblogic/i, key: 'weblogic', label: 'WebLogic 中间件', query: 'WebLogic', prod: 'weblogic' },
  { match: /shiro/i, key: 'shiro', label: 'Apache Shiro 框架', query: 'Shiro', prod: 'shiro' },
  { match: /fastjson/i, key: 'fastjson', label: 'Fastjson 组件', query: 'Fastjson', prod: 'fastjson' },
  { match: /thinkphp/i, key: 'thinkphp', label: 'ThinkPHP 框架', query: 'ThinkPHP', prod: 'thinkphp' },
  { match: /struts\s*2|struts/i, key: 'struts2', label: 'Struts2 框架', query: 'Struts2', prod: 'struts2' },
  { match: /springboot|spring\s*boot|whitelabel|actuator/i, key: 'springboot', label: 'Spring Boot 应用', query: 'SpringBoot', prod: 'spring_boot' },
  { match: /tomcat/i, key: 'tomcat', label: 'Tomcat 中间件', query: 'Tomcat', prod: 'tomcat' },
  { match: /jenkins/i, key: 'jenkins', label: 'Jenkins 持续集成平台', query: 'Jenkins', prod: 'jenkins' },
  { match: /ruoyi|若依/i, key: 'ruoyi', label: '若依（RuoYi）后台框架', query: '若依', prod: 'ruoyi', skillAlt: ['反序列化', '鉴权绕过'] },
  { match: /泛微|ecology|e-cology/i, key: 'weaver', label: '泛微 e-cology OA', query: '泛微', prod: 'ecology' },
  { match: /致远|seeyon/i, key: 'seeyon', label: '致远互联 OA', query: '致远OA', prod: 'seeyon' },
  { match: /蓝凌|landray/i, key: 'landray', label: '蓝凌 OA', query: '蓝凌', prod: 'landray' },
  { match: /通达|tongda/i, key: 'tongda', label: '通达 OA', query: '通达OA', prod: 'tongda' },
  { match: /宝塔|bt\.cn|baota/i, key: 'baota', label: '宝塔面板', query: '宝塔', prod: 'bt', skillAlt: ['鉴权绕过'] },
  { match: /apache/i, key: 'apache', label: 'Apache httpd 服务', query: 'Apache', prod: 'apache' },
  { match: /nginx/i, key: 'nginx', label: 'Nginx 服务器', query: 'Nginx', prod: 'nginx' },
  { match: /gitlab/i, key: 'gitlab', label: 'GitLab 代码平台', query: 'GitLab', prod: 'gitlab' },
  { match: /harbor/i, key: 'harbor', label: 'Harbor 镜像仓库', query: 'Harbor', prod: 'harbor' },
  { match: /wordpress|wp-login|wp-content/i, key: 'wordpress', label: 'WordPress 站点', query: 'WordPress', prod: 'wordpress' },
  { match: /phpmyadmin/i, key: 'phpmyadmin', label: 'phpMyAdmin 数据库管理页', query: 'phpMyAdmin', prod: 'phpmyadmin' },
  { match: /confluence/i, key: 'confluence', label: 'Confluence 知识库', query: 'Confluence', prod: 'confluence' },
  { match: /dify/i, key: 'dify', label: 'Dify AI 平台', query: 'Dify', prod: 'dify' },
  { match: /comfyui/i, key: 'comfyui', label: 'ComfyUI 平台', query: 'ComfyUI', prod: 'comfyui' },
  { match: /redis/i, key: 'redis', label: 'Redis 缓存服务', query: 'Redis', prod: 'redis' },
  { match: /elasticsearch|\bes\b/i, key: 'elasticsearch', label: 'Elasticsearch 搜索', query: 'Elasticsearch', prod: 'elasticsearch' },
  { match: /mysql/i, key: 'mysql', label: 'MySQL 数据库', query: 'MySQL', prod: 'mysql' },
  { match: /mssql|sqlserver|sql\s*server/i, key: 'mssql', label: 'MSSQL 数据库', query: 'MSSQL', prod: 'mssql' },
  { match: /docker/i, key: 'docker', label: 'Docker 容器环境', query: 'Docker逃逸', prod: 'docker' },
  { match: /kubernetes|\bk8s\b/i, key: 'k8s', label: 'Kubernetes 集群', query: 'Kubernetes', prod: 'kubernetes' },
];

function extractParamsFromUrl(u) {
  try { return [...new Set([...u.searchParams.keys()].filter((k) => k && k.length < 30))].slice(0, 6); }
  catch { return []; }
}

function findPort(text) {
  const m = text.match(/\b\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}:(\d{1,5})\b/) || text.match(/[:：]\s*(\d{2,5})(?!\d)/) || text.match(/端口\s*(\d{2,5})/);
  if (m) return Number(m[1]);
  const t = text.trim();
  if (/^\d{2,5}$/.test(t)) return Number(t);
  return null;
}

function dedupePlan(plan, maxItems = 4) {
  const seen = new Set();
  const out = [];
  for (const p of plan) {
    const sig = `${p.type || ''}|${p.query || ''}|${p.product || ''}`;
    if (seen.has(sig)) continue;
    seen.add(sig);
    out.push({ limit: 6, ...p });
    if (out.length >= maxItems) break;
  }
  return out;
}

export function analyzeTargetObject(rawInput) {
  const input = String(rawInput ?? '').trim().replace(/\s+/g, ' ');
  if (!input) {
    return { ok: false, error: '请先输入一个目标（比如网址、IP:端口、产品名或一段报错文字）' };
  }

  // 1. 提取 URL、IP/端口、参数
  const urls = input.match(/https?:\/\/[^\s，。、"'<>（）()]+/gi) || [];
  const mainUrl = urls[0] || null;
  let parsedUrl = null;
  let paramNames = [];
  if (mainUrl) {
    try { parsedUrl = new URL(mainUrl); paramNames = extractParamsFromUrl(parsedUrl); } catch { parsedUrl = null; }
  }
  const port = findPort(input);
  const portInfo = port && PORT_MAP[port] ? PORT_MAP[port] : null;

  // 2. 优先识别产品/组件指纹
  const hasSqlError = /SQL syntax.*MySQL|mysql_fetch|ORA-\d{4}|SQLServer.*(?:error|Exception)|ODBC.*SQL|postgresql.*ERROR|sqlite3?\.OperationalError/i.test(input);
  let prod = null;
  if (!hasSqlError) {
    for (const r of PRODUCT_RULES) {
      if (r.match.test(input)) { prod = r; break; }
    }
  }

  const isLoginHint = Boolean(/login|signin|admin|manager\/html|后台|登录|登陆|管理系统/i.test(input) || (parsedUrl && /login|admin|signin/i.test(parsedUrl.pathname)));
  const isCidr = /\b(\d{1,3}\.){3}\d{1,3}\/\d{1,2}\b/.test(input);
  const isApk = /\.apk\b|安卓安装包/i.test(input);
  const isExeBin = /\.(exe|dll|elf|so)\b/i.test(input);

  // 3. 分类分支：构建画像 + 检索计划 + 步骤
  let targetKind, targetLabel, plainSummary, tacticKey, steps, plan;

  if (isApk) {
    targetKind = 'apk';
    targetLabel = 'Android 安装包（APK）';
    plainSummary = '这是一个手机 App 安装包，重点先看里面声明了哪些可对外调用的组件和敏感权限，以及有没有硬编码的接口密钥。';
    tacticKey = 'app';
    plan = dedupePlan([
      { label: 'APK 逆向与渗透方法', query: 'Android', type: 'skill', reason: 'Android 渗透通用 Skill' },
      { label: '小程序与移动端参考', query: '移动应用', type: 'skill', reason: '移动端测试参考' },
    ]);
    steps = [
      '先把这个 APK 发给我让我用 jadx / REA 拆解，或者你本地双击用 jadx-gui 打开看包名与 Manifest。',
      '在 Manifest 里重点看 exported="true" 的组件和 debuggable、allowBackup 配置。',
      '如果 App 登录后有接口鉴权，下一步配合抓包或 Frida 看接口请求怎么签名。',
    ];
  } else if (isExeBin && !prod) {
    targetKind = 'binary';
    targetLabel = '本地程序二进制文件（非网络目标）';
    plainSummary = '你给的是程序文件（exe/dll 等），这类更适合用逆向引擎而不是 Web 渗透字典。我帮你切到逆向自动工作流思路。';
    tacticKey = null;
    plan = dedupePlan([{ label: '二进制分析参考', query: '二进制', type: 'skill', reason: '二进制分析参考' }]);
    steps = [
      '直接点下方「交给明日奈开干」，让我用 REA（Ghidra）打开这个文件做静态分析。',
      '告诉我你想干嘛：是找校验密码的函数（破解/卡密）、找漏洞还是还原算法。',
    ];
  } else if (prod) {
    targetKind = 'product';
    targetLabel = `产品 / 组件：${prod.label}`;
    plainSummary = `识别到目标是「${prod.label}」。我按「该产品专属漏洞库 + 对应利用技能 + 弱口令字典」三路一起帮你查资料。`;
    tacticKey = ['docker', 'k8s'].includes(prod.key) ? 'cloud' : (['dify'].includes(prod.key) ? 'llm' : 'web');
    plan = dedupePlan([
      { label: '该产品漏洞库', product: prod.prod, query: '', queryFallback: prod.query, type: 'vuln', reason: `精确筛选产品 ${prod.prod} 的历史漏洞（无结果自动按关键词补搜）` },
      { label: '利用方法与 Skill', query: prod.query, queryAlt: [prod.prod, ...(prod.skillAlt || [])], type: 'skill', reason: `找 ${prod.label} 对应的渗透方法论（自动别名接力）` },
      { label: '默认/弱口令字典', query: '弱口令', type: 'dict', reason: '管理后台常见弱口令字典备用' },
    ]);
    steps = [
      `第一步：先看下面「该产品漏洞库」分组里有没有命中的已知漏洞（展开详情能直接看 PoC 和影响版本），并核对你的目标版本是否受影响。`,
      '第二步：如果目标带后台登录页，看「弱口令字典」分组里的字典（点详情能直接翻前 200 个常用密码），或让我帮你测默认口令。',
      `第三步：点下方「交给明日奈开干」，我会按查到的 Skill 步骤和漏洞 PoC 帮你一步步验证，你不用自己敲复杂命令。`,
    ];
  } else if (!hasSqlError && (isLoginHint || (mainUrl && paramNames.length > 0))) {
    targetKind = isLoginHint ? 'web-login' : 'web-params';
    targetLabel = isLoginHint
      ? (mainUrl ? `Web 登录/管理页面（${mainUrl.slice(0, 60)}）` : '登录框 / 后台入口')
      : `带参数 URL（重点参数：${paramNames.join('、')}）`;
    plainSummary = isLoginHint
      ? '识别为登录/后台页面。小白最常出成果的三个点是：默认或弱口令、登录绕过（SQL 注入）、后台暴露的信息。'
      : `识别为带参数的网址（参数名 ${paramNames.join('、')}）。参数值会直接传给服务器处理，最优先测 SQL 注入和 XSS 反射。`;
    tacticKey = 'web';
    plan = isLoginHint
      ? dedupePlan([
          { label: '登录 SQL 注入绕过', query: 'SQL注入', type: 'skill', reason: '登录框注入绕过方法论' },
          { label: '弱口令与默认口令字典', query: '弱口令', type: 'dict', reason: '拿来就能用的爆破/尝试字典' },
          { label: 'Web 通用渗透流程', query: '渗透', type: 'skill', reason: '后台侦察与利用流程' },
        ])
      : dedupePlan([
          { label: '参数 SQL 注入方法', query: 'SQL注入', type: 'skill', reason: `针对参数 ${paramNames.join('、')} 的注入检测` },
          { label: 'XSS Payload 参考', query: 'XSS', type: 'payload', reason: '参数反射型 XSS 测试载荷' },
          { label: '越权与 IDOR 参考', query: '越权', type: 'skill', reason: '数字 ID 参数常见的越权风险' },
        ]);
    steps = isLoginHint
      ? [
          '第一步：手动试 2–3 组最常见组合（如 admin / admin123、admin / 123456），同时看报错提示是“用户不存在”还是“密码错误”（能判断用户名枚举）。',
          '第二步：让我用查到的「弱口令字典」帮你小批量尝试常见密码（不要一上来跑几万条触发封 IP）。',
          '第三步：让我对登录参数测试 SQL 注入绕过（用上方查到的 SQL 注入 Skill 里的经典语句验证回显差异）。',
        ]
      : [
          `第一步：先原样访问一次 URL 记录正常页面的状态码与长度，然后给参数 ${paramNames[0] || 'id'} 加个单引号 ' 看是否报数据库错误或页面异常。`,
          `第二步：把目标地址交给我（点下方「交给明日奈开干」），我会用 sqlmap 加 -p ${paramNames[0] || 'id'} 指定参数做非交互验证（--batch）。`,
          '第三步：如果不是数字参数而是搜索框，可再测 XSS 反射（看输入的特殊字符有没有原样出现在网页源代码里）。',
        ];
  } else if (isCidr) {
    targetKind = 'cidr';
    targetLabel = `内网网段（${input.match(/\b(?:\d{1,3}\.){3}\d{1,3}\/\d{1,2}\b/)?.[0] || 'CIDR'}）`;
    plainSummary = '你给出的是一个网段范围。对小白来说正确顺序是先做主机存活和端口扫描摸清有几台机器开了什么服务，再挑服务下手，别盲目全端口猛扫。';
    tacticKey = 'ad';
    plan = dedupePlan([
      { label: '端口与服务扫描方法', query: 'nmap', type: 'skill', reason: '主机发现与端口识别技能' },
      { label: '内网横向与网络服务', query: '内网', type: 'skill', reason: '内网渗透后续打法参考' },
    ]);
    steps = [
      '第一步：让我用 nmap 先扫存活主机和常见 Top 端口（注意加 -Pn -sT 适应当前网络环境），输出一张「IP — 开放端口 — 服务指纹」表。',
      '第二步：拿到表里发现的 Web 后台、Redis、SMB、数据库后，再回到本向导输入对应服务（如“某IP:6379”）做针对性测试。',
    ];
  } else if (hasSqlError || (portInfo && portInfo.service === 'Web')) {
    targetKind = 'web-error';
    targetLabel = hasSqlError ? '数据库报错回显（疑似 SQL 注入点）' : `${portInfo.zh}`;
    plainSummary = hasSqlError
      ? '报错里直接露出了数据库特征！这通常说明输入被拼进了 SQL 语句，是 SQL 注入的高危信号，我帮你查了报错注入与联合查询注入的方法。'
      : '识别为普通 Web 服务端口。先跑指纹识别看后端用了什么语言或框架，再按具体漏洞类型测试。';
    tacticKey = 'web';
    plan = dedupePlan([
      { label: 'SQL 注入利用与绕过', query: 'SQL注入', type: 'skill', reason: hasSqlError ? '报错已带数据库特征，直接查对应注入 Skill' : 'Web 最常见注入测试' },
      { label: 'Payload 速查', query: hasSqlError ? 'SQL注入' : 'XSS', type: 'payload', reason: '可直接验证的 Payload 参考' },
    ]);
    steps = [
      '第一步：保留原始报错页面 URL 和触发参数（问号后面的参数名），发给我直接做注入点确认。',
      '第二步：如果能确认注入，优先用最小化查询证明（如取当前数据库名），不要一上来脱库。',
    ];
  } else if (portInfo || port) {
    const svc = portInfo || { service: '未知端口服务', zh: `端口 ${port} 服务`, prod: '', likely: ['端口服务识别'] };
    targetKind = 'port-service';
    targetLabel = port ? `${svc.zh}（端口 ${port}）` : input;
    plainSummary = `识别为端口 ${port} 对应的服务（${svc.zh}）。这类服务常见切入点是：${svc.likely.join('、')}。我已经帮你查了对应的服务渗透技能、漏洞和爆破字典。`;
    tacticKey = ['smb', 'ssh'].includes(svc.prod) ? 'ad' : 'web';
    plan = dedupePlan([
      { label: '对应端口服务渗透技能', query: svc.service, type: 'skill', reason: `按端口/协议匹配 ${svc.service} 服务渗透方法` },
      { label: '配套字典（如有）', query: svc.prod || svc.service, type: 'dict', reason: `查询 ${svc.prod || svc.service} 相关爆破字典` },
      { label: '相关已知漏洞', query: svc.service, type: 'vuln', reason: `查询与 ${svc.service} 相关的漏洞库记录` },
    ]);
    steps = [
      `第一步：先确认目标 IP 的 ${port} 端口确实能从你机器连上（服务是否对外开放）。`,
      `第二步：下面「对应端口服务渗透技能」里点第一条展开就是专门针对 ${svc.service} 的详细步骤说明，可直接照着看。`,
      '第三步：点下方「交给明日奈开干」，让我根据目标 IP 直接跑无损检测（先检测是否存在弱口令或未授权，不乱改数据）。',
    ];
  } else {
    // 兜底：把输入当关键词在技能与漏洞库搜索
    targetKind = 'keyword';
    targetLabel = `自定义描述 / 产品名：「${input.slice(0, 40)}」`;
    plainSummary = '我暂时没认出具体的端口或标准产品名，已按你输入的关键词直接查技能库和漏洞库，并把结果按相关度排好。';
    tacticKey = 'web';
    plan = dedupePlan([
      { label: '相关渗透技能', query: input.slice(0, 20), type: 'skill', reason: '按描述匹配方法论 Skill' },
      { label: '相关漏洞库条目', query: input.slice(0, 20), type: 'vuln', reason: '匹配漏洞库 PoC 与影响版本' },
    ]);
    steps = [
      '看看下方两组结果有没有和你目标名字接近的条目，点任意一条就能展开阅读详细步骤。',
      '如果想更精准，可以把目标的网址、IP:端口、登录页面或报错截图文字贴进来再试一次，识别会更准。',
    ];
  }

  return {
    ok: true,
    input,
    targetKind,
    targetLabel,
    plainSummary,
    params: paramNames,
    port: port || null,
    urls,
    tacticKey,
    steps,
    plan,
  };
}

// 组装一键交给明日奈执行的自然语言提示（长度受控，字典优先给本地路径不占上下文）
export function buildHandoffPrompt(analysis, groupResults, detailSnippets = []) {
  const lines = [
    `帮我处理这个渗透目标（新手引导已做本地初步识别并查好资料，请发挥你的专业判断，不要机械照套模板）：`,
    `- 我的原始描述：${analysis.input}`,
    `- 初步识别结果：${analysis.targetLabel}`,
    analysis.params?.length ? `- 重点参数：${analysis.params.join('、')}` : '',
    '',
    `请自主结合目标真实指纹、页面 JS/接口机制与已查到的资料制定验证方案，不要一上来就盲目弱口令爆破或套 SQL 注入模板（例如自定义加密哈希登录、特定固件/CMS 应优先分析真实请求与已知漏洞；工具方面 httpx 命令行若使用请写 pd-httpx，sqlmap 加 --batch 并设超时）：`,
    ...analysis.steps.map((s, i) => `${i + 1}. 本地参考思路（可调整或跳过不适用项）：${s}`),
  ].filter(Boolean);

  // 附上查到的最有价值的资料入口（本地绝对路径让 AI 自己用工具读，避免塞爆上下文）
  const fileRefs = [];
  const skillsSummary = [];
  for (const d of detailSnippets.slice(0, 4)) {
    if (!d || d.ok === false) continue;
    if (d.localFilePath && (d.type === 'dict' || d.type === 'payload' || d.type === 'skill')) {
      fileRefs.push(`- [${d.type}] ${d.name} 本地路径：${d.localFilePath}${d.totalLines ? `（共 ${d.totalLines} 行）` : ''}`);
    } else if (d.type === 'skill' && d.body) {
      skillsSummary.push(`【参考资料：${d.name}】\n${String(d.body).slice(0, 1400)}`);
    } else if (d.type === 'vuln' && d.body) {
      skillsSummary.push(`【漏洞参考：${d.name}】\n${String(d.body).slice(0, 1000)}`);
    }
  }
  if (fileRefs.length) {
    lines.push('', '可直接读取利用的本机资料文件（用 Read 或命令读取，不必让我手动翻页）：', ...fileRefs.slice(0, 5));
  }
  if (skillsSummary.length) {
    lines.push('', '已为你从知识库检索到的关键参考（节选，按此思路执行）：', ...skillsSummary.slice(0, 2));
  }
  return lines.join('\n').slice(0, 9000);
}
