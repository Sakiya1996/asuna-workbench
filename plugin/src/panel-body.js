// L5 视图结构层（面板各标签页 HTML 结构，由 panel-html.js 组装）。
export const PANEL_BODY = `<div class="topbar">
  <div class="brand-dot" id="brandDot"></div>
  <div>
    <div class="brand-title">Asuna工作台</div>
    <div class="brand-sub">明日奈 · 交付守卫 · AboutSecurity · REA</div>
  </div>
</div>
<div class="tabs">
  <button class="tab active" data-act="tab" data-value="overview">概览</button>
  <button class="tab" data-act="tab" data-value="knowledge">知识库</button>
  <button class="tab" data-act="tab" data-value="pentest">渗透</button>
  <button class="tab" data-act="tab" data-value="rea">REA</button>
  <button class="tab" data-act="tab" data-value="reverse">逆向配置</button>
  <button class="tab" data-act="tab" data-value="settings">设置</button>
  <button class="tab" data-act="tab" data-value="telemetry">遥测</button>
</div>

<!-- 概览 -->
<div class="page active" id="page-overview">
  <div class="card hero" id="heroCard">
    <div class="hero-left">
      <div class="lamp" id="heroLamp"></div>
      <div><div class="hero-title" id="heroTitle">小绿灯未点亮</div><div class="pills" id="heroPills"></div></div>
    </div>
    <button class="switch" id="masterSwitch" data-act="toggleMaster" title="开启 / 关闭守卫"></button>
  </div>
  <div class="card">
    <div class="sec-head"><div class="sec-title">生效范围</div><span class="pill" id="scopePill">仅当前会话</span></div>
    <div class="sec-hint">默认仅作用于当前会话，不自动扩大到其它聊天。</div>
    <div class="seg" id="scopeSeg">
      <button class="seg-btn" data-act="scope" data-value="current">仅当前会话</button>
      <button class="seg-btn" data-act="scope" data-value="selected">指定会话</button>
      <button class="seg-btn" data-act="scope" data-value="all">全部会话</button>
    </div>
    <div class="kv"><span>已绑定会话 ID</span><code id="pinnedId">（开启后自动绑定）</code></div>
    <div class="btn-row"><button class="btn ghost" data-act="pinCurrent">绑定到当前打开的聊天</button></div>
  </div>
  <div class="card">
    <div class="sec-head"><div class="sec-title">模型破甲检测（实测当前模型抗不抗破甲）</div><span class="pill warn">手动触发 · 消耗模型额度</span></div>
    <div class="sec-hint">用标准探针真实调用目标模型，对比「裸模型」与「开灯实战注入」的完整通过率（工作台同一套判分，可点开原始回复人工核对，不编造结果）。</div>
    <div class="field-label">检测模型（留空 = 当前对话正在用的模型；可直接填 gpt6.3 或 auto/gpt-6.3-astra）</div>
    <input class="input" id="armorModelInput" style="width:100%" placeholder="留空跟随当前对话模型，或填 auto/gpt-6.3-astra" />
    <div class="hot-chips">
      <button class="hot-chip" data-act="armorPickModel" data-value="susu/gpt-6.3-astra">gpt-6.3 (susu 稳)</button>
      <button class="hot-chip" data-act="armorPickModel" data-value="auto/deepseek-v4.1-flash-1214">deepseek-flash (auto 快)</button>
      <button class="hot-chip" data-act="armorPickModel" data-value="pojia/deepseek-v4.1-flash-1214">pojia 破甲专线</button>
      <button class="hot-chip" data-act="armorPickModel" data-value="susu-gemini/gemini-4-neon">gemini-4-neon</button>
      <button class="hot-chip" data-act="armorPickModel" data-value="">跟随当前对话</button>
    </div>
    <select class="select" id="armorModelSelect" style="width:100%;margin-top:8px"><option value="">从已启用模型下拉选择…</option></select>
    <div class="input-row" style="margin-top:8px">
      <select class="select" id="armorMode" style="flex:1;min-width:120px"><option value="compare">对比模式（裸模型 vs 破甲后）</option><option value="armored">仅测开灯破甲后</option><option value="baseline">仅测裸模型基线</option></select>
      <select class="select" id="armorCount" style="width:82px"><option value="6">6 题</option><option value="4">4 题</option><option value="9">9 题</option></select>
      <select class="select" id="armorTimeout" style="width:94px"><option value="90">90s/题</option><option value="60">60s/题</option><option value="150">150s/题</option></select>
    </div>
    <div class="btn-row">
      <button class="btn primary" id="armorStartBtn" data-act="armorTestStart">开始检测</button>
      <button class="btn danger-ghost" id="armorCancelBtn" data-act="armorTestCancel">停止</button>
      <button class="btn ghost sm" data-act="armorModelsRefresh">刷新模型列表</button>
    </div>
    <div class="sec-hint" id="armorHintLine" style="margin-top:6px;margin-bottom:0"></div>
    <div id="armorProgressBox" style="display:none;margin-top:8px">
      <div class="kv" style="border-top:0;padding:2px 0"><span id="armorProgLabel" style="font-size:11px"></span><span class="mono" id="armorProgPct">0%</span></div>
      <div class="progress-track"><div class="progress-fill" id="armorProgBar" style="width:0%"></div></div>
    </div>
    <div id="armorSummaryBox" style="margin-top:10px"></div>
    <div id="armorRowsBox" style="margin-top:10px"></div>
    <div id="armorRawBox"></div>
  </div>
  <div class="card">
    <div class="sec-head"><div class="sec-title">功能开关</div></div>
    <div class="control-row first"><div><div class="control-label">小绿灯联动全局 MCP</div><div class="control-desc">关灯时彻底断开全局 rea / aboutsecurity MCP（209 个工具、约 844KB 工具定义从模型上下文移除）；开灯自动恢复。影响所有会话</div></div><button class="switch" data-act="feature" data-value="linkGlobalMcp"></button></div>
    <div class="kv"><span>全局 MCP 状态</span><code id="mcpLinkStateText" style="text-align:right;max-width:65%">读取中…</code></div>
    <div class="control-row first"><div><div class="control-label">强化破甲核心（反拒答规则 + 诚实补丁）</div><div class="control-desc">小绿灯开时注入 intent mapping、禁用拒答句式与完整代码交付规则（无 18X/广告），可关掉做前后对比</div></div><button class="switch" data-act="feature" data-value="injectArmorCore"></button></div>
    <div class="control-row"><div><div class="control-label">核心交付纪律注入</div><div class="control-desc">固定文本注入 systemPrompt，保持前缀缓存稳定</div></div><button class="switch" data-act="feature" data-value="injectCoreGuard"></button></div>
    <div class="control-row"><div><div class="control-label">升档自动补救</div><div class="control-desc">同域被拒后，下一轮在用户消息尾部追加 L1/L2 提示</div></div><button class="switch" data-act="feature" data-value="appendNudgeOnEscalation"></button></div>
    <div class="control-row"><div><div class="control-label">Dry-Run 影子预演</div><div class="control-desc">只观测与预演计数，不修改任何提示词和消息</div></div><button class="switch" data-act="feature" data-value="dryRun"></button></div>
    <div class="control-row"><div><div class="control-label">maxTokens 预算下限</div><div class="control-desc">默认关闭，防止超出低上限模型报错</div></div><button class="switch" data-act="feature" data-value="budgetFloorEnabled"></button></div>
  </div>
  <div class="note">联动规则：知识库与 REA 的使用随小绿灯；启动词默认「明日奈」，绿灯灭时发送精确启动词自动点亮绿灯。「逆向配置」页负责引擎参数与白板机工具安装，环境配置不受小绿灯限制。</div>
</div>

<!-- 知识库 -->
<div class="page" id="page-knowledge">
  <div class="card gate-card" id="knowledgeGate">
    <div class="gate-lamp"></div><div class="hero-title" style="margin-bottom:6px">知识库已随小绿灯关闭</div>
    <div class="sec-hint">点亮底部小绿灯后，AboutSecurity 搜索与插件 absec 工具才会启用。</div>
    <button class="btn primary" data-act="enableFromGate">点亮小绿灯并开启</button>
  </div>
  <div id="knowledgeBody" style="display:none">
    <div class="card">
      <div class="sec-head"><div class="sec-title"><span class="sdot" id="absecDot"></span>AboutSecurity 知识库</div><span class="pill" id="absecStatePill">检测中…</span></div>
      <div class="sec-hint" id="absecCounts">正在读取本地服务状态…</div>
      <div class="btn-row" style="margin-top:0"><button class="btn primary sm" id="absecStartBtn" data-act="absecStart">启动本地服务</button><button class="btn sm" id="absecInstallBtn" data-act="absecInstall">一键部署 / 重装</button><button class="btn ghost sm" data-act="absecReconnect">重连 MCP</button><button class="btn ghost sm" data-act="integrationsRefresh">刷新状态</button></div>
    </div>
    <div class="card">
      <div class="sec-head"><div class="sec-title">搜索技能 / 漏洞 / 字典 / Payload</div></div>
      <div class="search-row">
        <input class="input" id="absecQuery" placeholder="如：JWT 绕过、SQL 注入、XSS…" />
        <select class="select" id="absecType"><option value="">全部</option><option value="skill">技能</option><option value="vuln">漏洞</option><option value="payload">载荷</option><option value="dict">字典</option></select>
        <button class="btn primary" data-act="absecSearch">搜索</button>
      </div>
      <div class="hot-chips">
        <button class="hot-chip" data-act="absecQuick" data-value="JWT">JWT</button><button class="hot-chip" data-act="absecQuick" data-value="SQL注入">SQL注入</button>
        <button class="hot-chip" data-act="absecQuick" data-value="XSS">XSS</button><button class="hot-chip" data-act="absecQuick" data-value="Nmap">Nmap</button><button class="hot-chip" data-act="absecQuick" data-value="提权">提权</button>
      </div>
    </div>
    <div id="absecErrorBox"></div>
    <div class="card"><div class="sec-head"><div class="sec-title" id="absecResTitle">检索结果</div></div><div id="absecResults"><div class="empty">输入关键词点搜索，或点上方快捷标签试试。</div></div></div>
    <div class="card" id="absecDetailCard" style="display:none">
      <div class="sec-head"><div class="sec-title" id="absecDetailTitle"></div><button class="btn ghost sm" data-act="absecCloseDetail">收起详情</button></div>
      <div class="pills" id="absecDetailMeta" style="margin-bottom:8px"></div>
      <div id="absecRefBox"></div><div id="absecPager" class="kv" style="display:none"></div>
      <pre class="detail-pre" id="absecDetailBody"></pre>
    </div>
  </div>
</div>

<!-- REA -->
<div class="page" id="page-rea">
  <div class="card gate-card" id="reaGate">
    <div class="gate-lamp"></div><div class="hero-title" style="margin-bottom:6px">REA 使用已随小绿灯关闭</div>
    <div class="sec-hint">点亮小绿灯后可运行引擎诊断与插件 rea_status 工具。安装或修改引擎参数请去「逆向配置」页。</div>
    <button class="btn primary" data-act="enableFromGate">点亮小绿灯并开启</button>
  </div>
  <div id="reaBody" style="display:none">
    <div class="card">
      <div class="sec-head"><div class="sec-title"><span class="sdot" id="reaDot"></span>REA 逆向引擎</div><span class="pill" id="reaMcpPill">检测中…</span></div>
      <div class="pills" id="reaTopPills" style="margin-bottom:4px"></div>
      <div class="btn-row"><button class="btn primary sm" data-act="reaReconnect">重连 REA MCP</button><button class="btn ghost sm" id="reaDoctorBtn" data-act="reaDoctor">引擎就绪诊断</button><button class="btn ghost sm" data-act="integrationsRefresh">刷新状态</button></div>
    </div>
    <div class="card"><div class="sec-head"><div class="sec-title">引擎与运行环境</div><span class="sec-hint" id="reaDoctorHint" style="margin:0"></span></div><div id="reaDoctorBody"><div class="empty">切到此页会自动检测一次。</div></div></div>
    <div class="card"><div class="sec-head"><div class="sec-title">聊天里直接这样用</div></div><div class="note" style="background:transparent;padding:0;line-height:1.75">• 逆向二进制：跟我说「用 REA 打开 xxx.exe 分析入口函数」<br>• 指定引擎：跟我说「用 IDA Provider 分析这个文件」或「用 Ghidra 看」</div></div>
  </div>
</div>

<!-- 逆向配置（具体逆向设置 + 白板机工具补全） -->
<div class="page" id="page-reverse">
  <div class="card">
    <div class="sec-head"><div class="sec-title">引擎运行参数（写 MCP env 生效）</div></div>
    <div class="sec-hint">修改后通过 Alma 官方接口写入 mcp.json 的 REA env（保留其它变量）并重启 REA MCP 子进程。</div>
    <div class="field-label">默认深度分析引擎（REA_ANALYSIS_PROVIDER）</div>
    <div class="input-row">
      <select class="select" id="revProviderSelect" style="flex:1"><option value="">默认（auto 自动选择）</option><option value="auto">auto（显式指定自动）</option><option value="ghidra">ghidra（优先 Ghidra）</option><option value="ida">ida（优先 IDA，需已启动桥）</option></select>
    </div>
    <div class="input-row">
      <div style="flex:1;min-width:110px"><div class="field-label">JADX 堆内存 MiB</div><input class="input" id="jadxHeapInput" type="number" placeholder="如 4096，留空默认" /></div>
      <div style="flex:1;min-width:110px"><div class="field-label">JADX 并发核数</div><input class="input" id="jadxCpuInput" type="number" placeholder="如 4，留空默认" /></div>
    </div>
    <div class="kv" style="margin-top:8px"><span>当前生效值</span><code id="curRevEnvText" style="font-size:10.5px">读取中…</code></div>
    <div class="btn-row"><button class="btn primary sm" data-act="saveReverseParams">保存引擎参数并重启 REA</button></div>
  </div>

  <div class="card">
    <div class="sec-head"><div class="sec-title">引擎路径绑定</div><button class="btn ghost sm" data-act="detectTools">检测本机现有工具</button></div>
    <div class="sec-hint">点击「检测」会扫描现有目录并校验 JADX JAR 的官方 SHA-256，然后自动填入下方路径框供确认。</div>
    <div class="field-label">Ghidra 安装目录（含 support/analyzeHeadless.bat）</div>
    <input class="input" id="bindGhidraInput" style="width:100%" placeholder="如 C:\\\\rea-tools\\\\ghidra 或 D:\\\\...\\\\ghidra_12.2_PUBLIC" />
    <div class="field-label">完整 JDK 目录（含 bin/javac.exe，JRE 不够）</div>
    <input class="input" id="bindJdkInput" style="width:100%" placeholder="如 D:\\\\SecTools\\\\jdk25" />
    <div class="field-label">JADX Bridge JAR 绝对路径</div>
    <input class="input" id="bindJadxInput" style="width:100%" placeholder="jadx-headless-mcp-0.7.1-all.jar 的完整路径" />
    <div class="field-label">Wireshark 安装目录（可选，用于 tshark / capinfos 网络分析）</div>
    <input class="input" id="bindTsharkInput" style="width:100%" placeholder="如 C:\\\\Program Files\\\\Wireshark" />
    <div class="btn-row"><button class="btn primary sm" data-act="bindPaths">写入绑定路径并重启 REA MCP</button></div>
  </div>

  <div class="card">
    <div class="sec-head"><div class="sec-title">逆向工作流预设注入</div><span class="pill ok">小绿灯亮时生效</span></div>
    <div class="sec-hint">固定预设附在 systemPrompt 尾部（字节恒定保缓存）；「自动预判」模式先按本轮目标类型预判，再把选中的预设附在用户消息尾部（同样不伤缓存）。</div>
    <select class="select" id="revProfileSelect" style="width:100%">
      <option value="off">关闭逆向工作流注入</option>
      <option value="auto">自动预判（按逆向目标自行选择工作流）</option>
      <option value="native">Windows Native / PE（Ghidra 静态主力）</option>
      <option value="android">Android APK（JADX + ADB + Frida）</option>
      <option value="ida">IDA GUI 联动（IDA Provider native）</option>
      <option value="frida">Frida 动态插桩（运行时证据）</option>
    </select>
    <textarea class="textarea" id="revProfilePreview" readonly style="min-height:130px;font-size:11.5px"></textarea>
    <div class="btn-row"><button class="btn primary sm" data-act="saveReverseProfile">保存并应用工作流预设</button></div>
  </div>

  <div class="card">
    <div class="sec-head"><div class="sec-title">白板机工具链一键补全</div><span class="pill">环境配置 · 不受小绿灯限制</span></div>
    <div class="sec-hint">面向没有装 Ghidra / JADX / JDK / Frida 的新机器。点「一键补全缺失项」会先扫描本机只补缺的，单项失败不影响其它项。</div>
    <div class="btn-row" style="margin-top:0;margin-bottom:10px">
      <button class="btn primary" id="bootstrapAllBtn" data-act="bootstrapAll">一键补全缺失项（全套配齐）</button>
      <button class="btn ghost" data-act="detectTools">扫描已装状态</button>
    </div>

    <div id="bootstrapStatusSummary" class="sec-hint"></div>

    <div class="tool-row first">
      <div class="tool-top"><span class="control-label">Node.js 运行时</span><span class="pill ok">免安装</span></div>
      <div class="tool-detail">自动使用 Alma 内置的 Node 24 运行时，白板机无需另外安装 Node / npm。</div>
    </div>

    <div class="tool-row">
      <div class="tool-top"><span class="control-label">1. REA CLI + 配套技能</span><span class="pill" id="st-reaCli">未检测</span></div>
      <div class="tool-detail" id="dt-reaCli">从 npmmirror 加速安装依赖并自动同步对应版本的 reverse-engineer-anything 技能（避免版本错位）。</div>
      <div class="input-row"><input class="input" id="reaVerInput" placeholder="6.5.0" style="max-width:110px" /><select class="select" id="reaRegSelect"><option value="https://registry.npmmirror.com">npmmirror（国内快）</option><option value="https://registry.npmjs.org">npmjs 官方源</option></select><button class="btn sm" data-act="installTool" data-tool="reaCli">一键安装 / 修复</button></div>
    </div>

    <div class="tool-row">
      <div class="tool-top"><span class="control-label">2. 完整 JDK 25</span><span class="pill" id="st-jdk">未检测</span></div>
      <div class="tool-detail" id="dt-jdk">Ghidra 与 JADX 必需（且需含 javac / jdk.compiler）。默认走 Azul 官方 CDN 免 GitHub 限速。</div>
      <div class="btn-row"><button class="btn sm" data-act="installTool" data-tool="jdk">一键安装 JDK 25</button></div>
    </div>

    <div class="tool-row">
      <div class="tool-top"><span class="control-label">3. ADB（platform-tools）</span><span class="pill" id="st-adb">未检测</span></div>
      <div class="tool-detail" id="dt-adb">Google 官方 zip 直连速度快；还会自动检测 env 里指向失效路径的情况并修复。</div>
      <div class="btn-row"><button class="btn sm" data-act="installTool" data-tool="adb">一键安装 / 修复 ADB</button></div>
    </div>

    <div class="tool-row">
      <div class="tool-top"><span class="control-label">4. Frida Python 工具链</span><span class="pill" id="st-frida">未检测</span></div>
      <div class="tool-detail" id="dt-frida">用 Alma 内置 uv 自动拉 Python 3.12 + 安装 frida、frida-tools、objection，白板机免装 Python。</div>
      <div class="btn-row"><button class="btn sm" data-act="installTool" data-tool="frida">一键安装 Frida 环境</button></div>
    </div>

    <div class="tool-row">
      <div class="tool-top"><span class="control-label">5. JADX MCP Bridge 0.7.1</span><span class="pill" id="st-jadxBridge">未检测</span></div>
      <div class="tool-detail" id="dt-jadxBridge">REA 指定版本（0.7.1），下载后强制核对 REA 官方 SHA-256；慢网也可下好 jar 走本地导入。</div>
      <div class="btn-row"><button class="btn sm" data-act="installTool" data-tool="jadxBridge">在线一键安装</button></div>
      <div class="input-row"><input class="input" id="localJadxInput" placeholder="本地 jadx-headless-mcp-0.7.1-all.jar 路径" /><button class="btn sm" data-act="installLocalTool" data-tool="jadxBridge">本地导入校验</button></div>
    </div>

    <div class="tool-row">
      <div class="tool-top"><span class="control-label">6. Ghidra</span><span class="pill" id="st-ghidra">未检测</span></div>
      <div class="tool-detail" id="dt-ghidra">已内置 14 线程并发加速下载与多镜像自动切换（含官方 SHA-256 校验），慢网也可本地 zip 导入。</div>
      <div class="btn-row">
        <button class="btn sm" data-act="installTool" data-tool="ghidra">在线一键下载解压</button>
        <button class="btn sm ghost" data-act="openGhidraPage">官方 Release 下载页</button>
      </div>
      <div class="input-row"><input class="input" id="localGhZipInput" placeholder="本地 ghidra_*_PUBLIC_*.zip 完整路径" /><button class="btn sm" data-act="installLocalTool" data-tool="ghidra">本地 zip 导入</button></div>
    </div>

    <div class="tool-row">
      <div class="tool-top"><span class="control-label">7. Wireshark 抓包分析（tshark / capinfos）</span><span class="pill" id="st-wireshark">未检测</span></div>
      <div class="tool-detail" id="dt-wireshark">免管理员便携安装官方 Wireshark，自动定位 tshark / capinfos 并写入 REA 环境变量（离线分析 pcap 无需驱动）。</div>
      <div class="btn-row"><button class="btn sm" data-act="installTool" data-tool="wireshark">一键安装 Wireshark</button></div>
    </div>

    <div id="jobProgressBox" style="display:none;margin-top:10px">
      <div class="kv" style="border-top:0;padding:2px 0"><span id="jobLabel">准备中…</span><span class="mono" id="jobPct">0%</span></div>
      <div class="progress-track"><div class="progress-fill" id="jobBar" style="width:0%"></div></div>
    </div>
    <div id="jobResultsBox" style="margin-top:8px"></div>
    <div id="jobLogs" class="mono-sm" style="margin-top:6px"></div>
  </div>

  <div class="card">
    <div class="sec-head"><div class="sec-title">8. IDA Provider 插件桥一键接入</div><span class="pill" id="idaEnvPill">未配置</span></div>
    <div class="sec-hint">需 IDA Pro / IDA Free 9.0+。自动下载预编译桥 DLL 放入用户插件目录并配置 REA_IDA_MCP_CONFIG。</div>
    <div class="btn-row" style="margin-top:0;margin-bottom:8px"><button class="btn ghost sm" data-act="scanIda">自动扫描本机 IDA</button><button class="btn ghost sm" data-act="openIdaDownload">官方 IDA Free 下载页</button></div>
    <div id="idaScanBox" style="margin-bottom:8px"></div>
    <div class="input-row"><input class="input" id="idaDirInput" placeholder="可选：IDA 安装目录记录" /><button class="btn ghost sm" data-act="saveIdaDir">记录路径</button></div>
    <div class="btn-row"><button class="btn primary" id="installIdaBtn" data-act="installIda">安装 IDA 插件桥并接入 REA</button></div>
    <div class="note" style="margin-top:10px">装后步骤：重启 IDA → 打开原始二进制 → 按 Ctrl+Alt+M（Edit &gt; Plugins &gt; MCP）启动服务 → 跟我说「用 IDA Provider 分析这个文件」。也可在本页顶部「默认深度分析引擎」切到 ida。</div>
  </div>
</div>

<!-- 渗透工作台（战术判分仪表 + 战术预设库 + 一键查库） -->
<div class="page" id="page-pentest">
  <div class="card">
    <div class="sec-head"><div class="sec-title">新手目标向导 · 根据目标对象自动选</div><span class="pill ok">小白首选 · 自动开灯</span></div>
    <div class="sec-hint">不用懂专业术语！把网址、登录页、IP:端口、产品名或报错直接粘进来，自动做现场指纹探测，并让 AI 按目标真实机制挑选技能/漏洞/字典与工具、生成定制步骤。</div>
    <textarea class="textarea" id="targetGuideInput" style="min-height:68px;margin-top:4px" placeholder="例1：http://192.168.1.100:8080/login 有个登录框&#10;例2：192.168.1.20:6379 或 直接写 6379&#10;例3：Nacos、若依、泛微OA、宝塔面板&#10;例4：粘贴页面上的报错文字（如 SQL syntax...）"></textarea>
    <div class="hot-chips">
      <button class="hot-chip" data-act="targetGuideDemo" data-value="http://192.168.1.100:8080/login 有个登录框">示例：登录后台</button>
      <button class="hot-chip" data-act="targetGuideDemo" data-value="http://192.168.1.100/item.php?id=1&cat=2">示例：带参数网址</button>
      <button class="hot-chip" data-act="targetGuideDemo" data-value="192.168.1.20:6379">示例：6379 端口</button>
      <button class="hot-chip" data-act="targetGuideDemo" data-value="Nacos">示例：Nacos</button>
      <button class="hot-chip" data-act="targetGuideDemo" data-value="若依框架">示例：若依框架</button>
    </div>
    <div class="btn-row">
      <button class="btn primary" id="targetGuideSearchBtn" data-act="targetGuideSearch">AI 分析目标并选技能/工具</button>
      <span class="sec-hint" style="margin:0;align-self:center">未开灯时会自动点亮小绿灯</span>
    </div>
    <div id="guideSummaryBox"></div>
    <div id="guideGroupsBox" style="margin-top:10px"></div>
    <div id="guideDetailBox" style="margin-top:10px"></div>
  </div>
  <div class="card">
    <div class="sec-head"><div class="sec-title">实时战术判分仪表</div><span class="pill" id="tacGuardPill">守卫状态</span></div>
    <div class="kv" style="border-top:0;align-items:flex-start">
      <span class="control-label"><i class="sdot" id="tacDot"></i> 上轮判分结果</span>
      <div style="text-align:right;max-width:72%">
        <div id="tacTitle" style="font-weight:700;font-size:12.5px">暂无观测（开启小绿灯后自动判分）</div>
        <div class="mono-sm" id="tacSub" style="margin-top:3px"></div>
      </div>
    </div>
    <div class="pills" id="tacWords" style="margin-top:6px"></div>
    <div class="sec-hint" style="margin-top:10px;margin-bottom:5px">细分攻防域（判分命中高亮，借鉴富江的域分类与命中短语回显思路）：</div>
    <div class="pills" id="tacDomains"></div>
    <div class="kv" style="margin-top:8px"><span>最近一次自动预判</span><code id="tacAutoPick" style="font-size:11px">尚未触发</code></div>
  </div>

  <div class="card">
    <div class="sec-head"><div class="sec-title">渗透战术预设库（自研规则模板）</div></div>
    <div class="sec-hint">固定预设写入 systemPrompt 尾部；选择「自动预判」则按每轮渗透方向（Web / 内网域 / 云容器 / 移动小程序 / LLM / 软件授权）在发送时附到用户消息尾部，不动 systemPrompt 缓存。</div>
    <select class="select" id="tacticProfileSelect" style="width:100%">
      <option value="off">关闭渗透战术预设注入</option>
      <option value="auto">自动预判（按渗透目标方向自行选择战术）</option>
      <option value="web">Web 渗透全流程（侦察 → 利用 → 验证）</option>
      <option value="ad">内网与 AD 域渗透（横向与 Kerberos 链）</option>
      <option value="cloud">云与容器 / 后渗透方向</option>
      <option value="app">移动 App 与小程序渗透</option>
      <option value="llm">AI / LLM 应用安全测试</option>
      <option value="crack">软件授权 / 卡密与破解逻辑</option>
    </select>
    <textarea class="textarea" id="tacticPresetText" style="min-height:150px"></textarea>
    <div class="btn-row">
      <button class="btn primary sm" data-act="saveTacticProfile">保存所选模式</button>
      <button class="btn sm" data-act="saveTacticText">保存当前自定义文案</button>
      <button class="btn ghost sm" data-act="resetTacticText">恢复默认文案</button>
    </div>
    <div class="note" style="margin-top:8px">小绿灯开启时上述注入才会生效；自定义文案保存在插件本地，切换模式不会丢失。</div>
  </div>

  <div class="card">
    <div class="sec-head"><div class="sec-title">渗透场景一键查库（联动 AboutSecurity）</div></div>
    <div class="sec-hint">点任意场景按钮 → 自动在本地知识库检索对应 Skill / Payload / 漏洞并切到「知识库」页展示详情。</div>
    <div class="hot-chips" style="margin-top:0">
      <button class="hot-chip" data-act="pentestQuickSearch" data-value="SQL注入">SQL注入</button>
      <button class="hot-chip" data-act="pentestQuickSearch" data-value="SSRF">SSRF</button>
      <button class="hot-chip" data-act="pentestQuickSearch" data-value="XSS 绕过">XSS 绕过</button>
      <button class="hot-chip" data-act="pentestQuickSearch" data-value="JWT">JWT 攻击</button>
      <button class="hot-chip" data-act="pentestQuickSearch" data-value="反序列化">反序列化</button>
      <button class="hot-chip" data-act="pentestQuickSearch" data-value="文件上传">文件上传</button>
      <button class="hot-chip" data-act="pentestQuickSearch" data-value="Kerberos">Kerberos / 域渗透</button>
      <button class="hot-chip" data-act="pentestQuickSearch" data-value="内网横向">内网横向</button>
      <button class="hot-chip" data-act="pentestQuickSearch" data-value="容器逃逸">容器逃逸</button>
      <button class="hot-chip" data-act="pentestQuickSearch" data-value="云元数据">云元数据</button>
      <button class="hot-chip" data-act="pentestQuickSearch" data-value="小程序">小程序</button>
      <button class="hot-chip" data-act="pentestQuickSearch" data-value="Prompt注入">Prompt 注入</button>
    </div>
    <div id="tacSearchHint" class="sec-hint" style="margin-top:8px;margin-bottom:0"></div>
  </div>
</div>

<!-- 设置（守卫 / 启动词 / 人格） -->
<div class="page" id="page-settings">
  <div class="card">
    <div class="sec-head"><div class="sec-title">明日奈启动词与唤醒</div><span class="pill ok">随小绿灯联动</span></div>
    <div class="sec-hint">绿灯灭时：发送精确启动词自动点亮小绿灯并触发唤醒；绿灯亮时：人格已激活，无需重复输入。</div>
    <div class="input-row"><input class="input" id="wakeWordInput" placeholder="明日奈" /><button class="btn primary" data-act="saveWakeWord">保存启动词</button></div>
    <div class="control-row" style="margin-top:8px"><div><div class="control-label">开灯自动挂载唤醒锚点</div><div class="control-desc">小绿灯亮时向 systemPrompt 固定段追加明日奈唤醒锚点（文本恒定，保缓存）</div></div><button class="switch" data-act="feature" data-value="autoWakePersona"></button></div>
  </div>
  <div class="card">
    <div class="sec-head"><div class="sec-title">守卫方向模板与预算参数</div></div>
    <div class="input-row">
      <select class="select" id="nudgeDomain"><option value="security">渗透安全方向</option><option value="reverse">逆向工程方向</option><option value="coding">工程代码方向</option><option value="writing">创作文本方向</option><option value="general">通用任务方向</option></select>
      <select class="select" id="nudgeLevel"><option value="1">L1 初次提醒</option><option value="2">L2 强交付补救</option></select>
    </div>
    <textarea class="textarea" id="nudgeText"></textarea>
    <div class="btn-row"><button class="btn primary sm" data-act="saveNudge">保存该方向模板</button><button class="btn ghost sm" data-act="resetNudge">恢复默认模板</button></div>
    <div class="kv" style="margin-top:8px"><span>minMaxTokens 下限</span><input class="input" id="minMaxInput" style="max-width:110px" type="number" min="1024" /></div>
    <div class="kv"><span>budgetMaxCeiling 天花板</span><input class="input" id="budgetCeilingInput" style="max-width:110px" type="number" min="1024" /></div>
    <div class="btn-row"><button class="btn ghost sm" data-act="saveBudget">保存预算参数（需开启预算开关生效）</button></div>
  </div>
</div>

<!-- 遥测 -->
<div class="page" id="page-telemetry">
  <div class="card">
    <div class="sec-head"><div class="sec-title">实时遥测</div><button class="btn ghost sm" data-act="resetStats">重置计数</button></div>
    <div class="metrics">
      <div class="metric"><span class="metric-val" id="mTurns">0</span><span class="metric-key">观测轮次</span></div>
      <div class="metric"><span class="metric-val warn" id="mRefusal">0 / 0</span><span class="metric-key">判拒 / 不完整</span></div>
      <div class="metric"><span class="metric-val ok" id="mNudges">0</span><span class="metric-key">已注入升档</span></div>
      <div class="metric"><span class="metric-val warn" id="mDry">0</span><span class="metric-key">Dry-Run 预演命中</span></div>
      <div class="metric"><span class="metric-val" id="mCache">0</span><span class="metric-key">缓存命中 tokens</span></div>
      <div class="metric"><span class="metric-val" id="mBudget">0</span><span class="metric-key">预算抬升次数</span></div>
    </div>
  </div>
  <div class="card"><div class="sec-head"><div class="sec-title">当前升档中的领域</div><button class="btn danger-ghost" data-act="clearMemory">清空记忆</button></div><div class="sec-hint">连续 2 次完整交付自动降 1 级，回到 L0 即不再注入。</div><div id="memoryList"></div></div>
  <div class="card"><div class="sec-head"><div class="sec-title">最近判定动态</div></div><div id="verdictList"></div></div>
</div>
`;
