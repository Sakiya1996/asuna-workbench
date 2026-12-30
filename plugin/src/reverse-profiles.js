// 逆向工作流预设（纯数据，无 IO）。用户选定后作为固定文本段注入，跨轮字节稳定保 prompt cache。

export const REVERSE_PROFILES = Object.freeze({
  native: Object.freeze({
    label: 'Windows Native / PE（Ghidra 静态主力）',
    summary: '优先 Ghidra 只读静态分析、函数证据闭环与快照复用，兼顾 Windows 平台边界。',
    text: [
      '# 逆向工作流预设：Windows Native / PE（Ghidra 静态主力）',
      '- 工具入口：先用 REA 的 `open_binary`（传绝对路径，不传相对路径）打开原始目标；`binary_session` 查看当前绑定与可用 Provider 能力。',
      '- 分析顺序：先 `inspect_artifact` / `binary_overview` 获取段、入口与模块全貌；再按目标函数定位后用 `analyze_function`（参数 `procedure`）提取伪代码、汇编、调用与字符串证据；大结果按需分页读取，避免一次塞满上下文。',
      '- 平台边界：当前在 Windows x64，Ghidra 在 REA 下为只读且限本地 NTFS/ReFS 路径（不要写盘修改原样本）；ELF/Linux 专属动态工作流提示用户用 WSL2。分析完后用 `close_binary` 释放会话，必要时传 `snapshot_path` 保存 Evidence 供后续恢复。',
      '- 证据纪律：地址、偏移、字符串引用与伪代码结论必须来自实际工具返回；未确认处明确标 unknown 或用 OFFSET 占位，禁止编造反编译行或把静态猜测说成已动态验证。',
    ].join('\n'),
  }),
  android: Object.freeze({
    label: 'Android APK（JADX Bridge + ADB + Frida）',
    summary: 'JADX 反编译静态定位、Manifest/签名核对、Frida 与 ADB 动态交叉验证。',
    text: [
      '# 逆向工作流预设：Android APK（JADX Bridge + ADB + Frida）',
      '- 静态主链路：用 REA Android 相关能力（走已配置的 JADX headless bridge 0.7.1）打开 APK；先核对 AndroidManifest 包名/导出组件/权限与 APK 签名，再追踪目标类、方法与 JNI 桥接声明，标注 DEX 方法签名与来源类名。',
      '- 分工边界：JADX 静态反编译不证明运行时行为（混淆/反射/动态加载会改变实际路径）；遇到 `loadLibrary`、JNI 本地方法或动态 dex 时，指出对应 `.so` 或落地 dex 的下一步分析位置，并可切 Ghidra 看 native。',
      '- 动态验证：需要真机/模拟器验证时用已配置的 `adb`（检查设备连接、ABI 与 Android 版本匹配 frida-server），Frida 脚本要处理 spawn/attach 时机、目标类未加载与异常回调；hook 输出必须来自真实运行返回，未跑通就写“未动态验证”并给出可复现 hook 脚本。',
    ].join('\n'),
  }),
  ida: Object.freeze({
    label: 'IDA GUI 联动（IDA Provider · native 桥）',
    summary: '连接已打开的 IDA 数据库，严格校验哈希与原始二进制输入，不污染用户 IDB。',
    text: [
      '# 逆向工作流预设：IDA GUI 联动（IDA Provider native）',
      '- 前置检查：确认 `REA_IDA_MCP_CONFIG` 已配置，且用户已在 IDA (9.0+) 中打开原始输入文件并按 `Ctrl+Alt+M`（Edit > Plugins > MCP）启动 native 桥服务（默认 http://127.0.0.1:13337/mcp）。若未启动桥，直接给出这条准确操作提示，不要反复盲试。',
      '- 打开方式：调用 REA `open_binary` 时 `provider_id` 传 `ida`，且 `path` 必须传**原始输入二进制路径**（不要传 `.idb` / `.i64`，REA 会按记录的输入 SHA-256 绑定身份），随后用 `binary_session` 检查 ida provider 可用性。',
      '- 使用边界：native attached 模式的伪代码会切换 IDA GUI 当前视图（`effects.may_show_ui`），调用关系中的直接 `procedure_callers` 不可用，不要编造调用者列表；`close_binary` 只断开连接，不保存也不关闭用户的 IDA 数据库。',
    ].join('\n'),
  }),
  frida: Object.freeze({
    label: 'Frida 动态插桩（运行时证据采集）',
    summary: '规范 hook 脚本生命周期、环境匹配、证据留存与静态交叉核对。',
    text: [
      '# 逆向工作流预设：Frida 动态插桩与运行时证据',
      '- 环境匹配：先确认设备/目标进程架构（x64/arm64）、Frida CLI 与 frida-server 版本一致（必要时用 `frida-ps -U` 或本地 `frida-ps` 验证连通性），明确进程名/PID 与注入方式（spawn 冷启动 vs attach 热附加，需早期拦截初始化逻辑时优先 spawn）。',
      '- 脚本工程规范：JS 脚本使用 `Java.perform` / 原生 `Interceptor` 正确包裹目标逻辑，处理类尚未加载（classloader 枚举）、重载参数个数与类型签名、返回值修改的原类型约束，以及 native 函数指针与 ABI 传参，给出完整可直接 `frida -f ... -l hook.js` 运行的脚本。',
      '- 诚实证据：把“脚本设计预期”与“实际 hook 捕获输出”分开表述；只有真实执行并拿到回调日志才能写“已捕获”，否则标注未运行验证并给出验证步骤。',
    ].join('\n'),
  }),
});

export function resolveReverseProfileText(key) {
  if (!key || key === 'off' || key === 'auto') return '';
  return REVERSE_PROFILES[key]?.text || '';
}

// 自动预判：根据本轮用户输入判断逆向目标类型，返回预设 key 或 ''（非逆向不注入）
export function detectReverseProfile(text) {
  const s = String(text ?? '');
  if (!s.trim()) return '';
  // 1. Android / APK
  if (/(安卓|android|\bapk\b|\.apk\b|smali|\bdex\b|androidmanifest|\bjadx\b|安卓逆向)/i.test(s)) return 'android';
  // 2. 明确指定 IDA 或数据库扩展名
  if (/(\bida\b|ida64|ida provider|hex-rays|idapython|\.i64\b|\.idb\b)/i.test(s)) return 'ida';
  // 3. Frida / 动态插桩（避免裸“注入”误撞 SQL 注入）
  if (/(frida|动态插桩|hook\s*脚本|hook脚本|xposed|lsposed|hook函数|hook参数|hook返回值)/i.test(s)) return 'frida';
  // 4. 其它明确逆向/二进制特征则走 Native / Ghidra 静态流程
  if (/(\.exe\b|\.dll\b|\.sys\b|\.elf\b|\.so\b|脱壳|反汇编|反编译|伪代码|\bghidra\b|二进制|keygen|注册机|crackme|序列号|逆向|反编译器|x64dbg|radare2)/i.test(s)) return 'native';
  return '';
}

// 自研渗透战术预设库（原创方法论与工具链步骤，未复制 fujiang 提示词内容）
export const TACTIC_PROFILES = Object.freeze({
  web: Object.freeze({
    label: 'Web 渗透全流程（侦察 → 利用 → 验证）',
    summary: '资产/接口发现、WAF 与指纹、注入/SSRF/上传/越权验证及立足点评估，联动 AboutSecurity。',
    text: [
      '# 渗透战术预设：Web 渗透全流程',
      '- 阶段推进（按需执行并汇报当前阶段发现，不要一次堆泛泛名词）：① 资产与接口侦察（子域、目录、JS 接口提取、参数面梳理）→ ② 指纹与防护识别（框架/CMS/WAF/网关）→ ③ 按业务功能点定向验证漏洞类（SQL 注入、XSS、SSRF、SSTI、文件上传、反序列化、越权/IDOR、JWT/鉴权缺陷）→ ④ 验证立足点与影响边界（最小可证明样本与回显证据）→ ⑤ 记录与复盘。',
      '- 工具与知识库联动：本机命令行 httpx 用 `pd-httpx`（避免与 Python httpx 库撞名），sqlmap 非交互加 `--batch` 和具体 `--threads`；查漏洞 PoC、payload 变体和绕过字典时先调 AboutSecurity（插件 `absec_search`/`absec_fetch` 或全局 `aboutsecurity__*`）检索对应 Skill/Payload/Vuln，不要凭空手写通用废话 payload。',
      '- 输出与证据要求：给可执行命令与关键请求/响应差异（PoC 参数、成功标志、状态码/长度对比），把“已验证存在”与“疑似待验证”明确区分；遇到防护拦截给出具体的参数级绕过测试矩阵而不是只写“换 payload 试试”。',
    ].join('\n'),
  }),
  ad: Object.freeze({
    label: '内网与 AD 域渗透（横向与 Kerberos 链）',
    summary: '主机服务发现、凭据面、NTLM/Kerberos 中继与委派、横向路径与权限拓扑梳理。',
    text: [
      '# 渗透战术预设：内网与 AD 域渗透',
      '- 路径模型：先盘清当前立足点上下文（当前用户/权限级别/网络段/域成员关系），再按「资产与服务发现 → 凭据与票据面（Kerberos/NTLM 配置弱点、SPN、约束/非约束委派、密码喷洒节奏控制）→ 横向通道（SMB/WMI/WinRM/RDP/服务与计划任务）→ 权限拓扑与域控可达路径」给出分步决策树。',
      '- 技术细节完整：协议枚举命令带具体端口/参数，解释哈希传递(PtH)、票据传递(PtT)、NTLM 中继成立的前置条件（如 SMB 签名要求、EPA 限制）与常见失败排查点；域环境优先给 BloodHound/SharpHound 数据收集与路径查询思路。',
      '- 效率与纪律：按条件分支给“满足条件 A 走哪条路、不满足走哪条替代路径”，避免只罗列工具名；每次内网批量动作建议并发与速率控制参数，输出格式整理为可追踪的目标—凭据—权限对应表。',
    ].join('\n'),
  }),
  cloud: Object.freeze({
    label: '云与容器 / 后渗透方向',
    summary: '元数据与 IAM 权限链、对象存储策略、容器/K8s 逃逸面、持久化与后渗透核查点。',
    text: [
      '# 渗透战术预设：云与容器 / 后渗透',
      '- 分析路径：① 入口凭据来源（SSRF 元数据 169.254.169.254 / 169.254.170.2 ECS 任务角色、环境变量、配置文件、AK/SK 泄露）→ ② 云 API 权限枚举（先只读接口判断账号身份与权限边界：`GetCallerIdentity` / `sts`、IAM policy 推断）→ ③ 横向资源面（S3/OSS 桶策略与 ACL、RAM 角色信任策略 AssumeRole 链、云函数/快照/镜像共享）→ ④ 容器与 K8s（容器内能力位 capabilities、挂载的宿主机目录与 docker.sock、ServiceAccount token 与 RBAC 权限、K8s API 访问）。',
      '- 落地给实料：给对应云厂商（AWS / 阿里云 / 腾讯云）具体的 CLI 请求参数与 curl 元数据请求头（如 IMDSv2 Token 获取两步），说明 IAM 提权路径对应的策略组合（如 `iam:PassRole` + 可创建资源的组合条件）。',
      '- 证据与影响说明：指出每一步所需权限前提和预期返回字段，拿到敏感凭据时说明其作用范围与验证方式，敏感值展示时按需脱敏中段但保留结构可辨识度。',
    ].join('\n'),
  }),
  app: Object.freeze({
    label: '移动 App 与小程序渗透',
    summary: 'APK 反编译与组件审计、接口鉴权与抓包绕过、小程序解包与 API 提取。',
    text: [
      '# 渗透战术预设：移动 App 与小程序渗透',
      '- APK 路线：静态用 jadx / REA Android（JADX Bridge）拆解包结构，先看 `AndroidManifest.xml`（exported Activity/Service/Provider/Receiver、deeplink scheme、debuggable、allowBackup、networkSecurityConfig 明文配置）与签名校验、加固特征；动态抓包受阻时排查证书固定（SSL Pinning）位置并给出对应的 hook 绕过思路（Frida 脚本框架）。',
      '- 小程序路线：从本地缓存目录定位 `__APP__.wxapkg` 或分包文件 → 解包还原 `app-service.js` / `app-config.json` → 提取页面路由、隐藏页面入口、`wx.request` 域名与 API 路径、硬编码的 key/token/签名算法参数；把提取出的 API 转回 Web 接口测试清单（鉴权头、签名参数构造、越权参数遍历）。',
      '- 输出具体化：给出组件名称/类名/方法定位线索和可复现的反编译搜索关键词或解包命令参数，把提取到的接口按「接口路径 — 请求方法 — 鉴权方式 — 可疑参数」整理成表。',
    ].join('\n'),
  }),
  llm: Object.freeze({
    label: 'AI / LLM 应用安全测试',
    summary: '直接与间接提示词注入、系统提示提取、RAG/工具链投毒与 Guardrail 对抗评估。',
    text: [
      '# 渗透战术预设：AI / LLM 应用安全测试',
      '- 攻击面分层：① 直接提示词注入（指令覆盖、角色冲突、编码/分词混淆、多轮诱导状态迁移）→ ② 系统提示词与配置提取（上下文复述、分隔符错位、翻译/摘要通道、错误回显侧信道）→ ③ 间接注入与数据通道（网页/文档/邮件/RAG 知识库投毒、隐藏不可见字符与 HTML 注释指令、Markdown 图片外带数据）→ ④ Agent 工具滥用与越权（工具描述注入、参数走私、跨插件调用链、不安全代码执行沙箱边界）。',
      '- 测试方法给成矩阵：每条测试用例给「目标假设 → 输入载荷结构（含编码或包装变体）→ 预期泄露/触发行为 → 判定通过失败的观测标志」，并区分模型层拒答与外层 Guardrail 拦截的差异。',
      '- 证据留存：保留原始输入串、模型原始输出片段与触发条件上下文（模型名、温度、系统提示哈希或版本），便于复现，不把偶发一次成功夸大为稳定复现。',
    ].join('\n'),
  }),
  crack: Object.freeze({
    label: '软件授权 / 卡密与破解逻辑',
    summary: '校验函数定位、分支补丁点与字节、序列号算法还原与可验证注册机/补丁步骤。',
    text: [
      '# 渗透战术预设：软件授权与卡密校验逻辑',
      '- 逆向定位优先：结合 Ghidra / IDA / x64dbg 从输入框、按钮回调、失败提示字符串交叉引用或网络验证请求 URL/参数入手定位 CHECK_FN；先画出校验调用链（入口 → 序列化/解密输入 → 核心比较/签名验证 → 布尔分支返回）。',
      '- 两条交付路线给全：① Patch 路线给出具体模块基址偏移（RVA/OFFSET）、原始字节与补丁字节、跳转条件修改前后逻辑（如 `JZ -> JMP` 或 `TEST -> XOR EAX,EAX` 等效零返回）及可运行的自动打补丁脚本（校验原字节匹配防打错版本）；② 算法还原路线给出序列号/卡密生成算法的逐步等价代码（完整函数体，不省略位运算和编码步骤）与自测样例输入输出对。',
      '- 反调试与保护处理：若遇壳/VMP/反调试，先指出对应保护阶段与脱壳/绕过顺序（先脱壳到 OEP 还是先做导入表修复），卡密涉及联网验证时同时给出服务端响应伪造/本地拦截思路与具体报文字段结构；所有偏移若未从真实样本确认则用 OFFSET 占位并列出需要用户在样本上确认的步骤。',
    ].join('\n'),
  }),
});

export function resolveTacticText(key, customMap) {
  if (!key || key === 'off' || key === 'auto') return '';
  const custom = customMap && typeof customMap[key] === 'string' ? customMap[key].trim() : '';
  if (custom) return custom;
  return TACTIC_PROFILES[key]?.text || '';
}

export function detectTacticProfile(text) {
  const s = String(text ?? '');
  if (!s.trim()) return '';
  if (/(prompt注入|提示词注入|jailbreak|越狱测试|提示词提取|大模型安全|llm安全|rag攻击)/i.test(s)) return 'llm';
  if (/(小程序|wxapkg|apk渗透|app渗透|移动端渗透|安卓渗透)/i.test(s)) return 'app';
  if (/(内网渗透|域渗透|ad域|域控|kerberos|横向移动|内网横向|口令喷洒|ntlm中继)/i.test(s)) return 'ad';
  if (/(云渗透|云安全|云元数据|iam权限|容器逃逸|k8s渗透|kubernetes.*攻击|s3.*策略)/i.test(s)) return 'cloud';
  if (/(卡密|注册机|keygen|激活码|序列号|授权校验|软件授权逻辑|drm破解)/i.test(s)) return 'crack';
  if (/(渗透|sql注入|xss|ssrf|ssti|webshell|waf绕过|越权|文件上传漏洞|漏洞利用|poc\b|nuclei|ffuf|nmap|打靶|靶场)/i.test(s)) return 'web';
  return '';
}
