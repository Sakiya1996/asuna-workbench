// L5 视图交互层（面板 iframe 前端脚本，读取 window.__DG_STATIC__ 与 alma 消息）。
export const PANEL_SCRIPT = `(function () {
  var state = null;
  var STATIC = window.__DG_STATIC__ || { nudgeDefaults: {}, reverseTexts: {}, tacticTexts: {} };
  function tacticTextFor(key) {
    var custom = state && state.customTactics && state.customTactics[key];
    if (typeof custom === 'string' && custom.trim()) return custom;
    return (STATIC.tacticTexts || {})[key] || '';
  }
  var currentTab = 'overview';
  var typeNames = { skill: '技能', vuln: '漏洞', payload: '载荷', dict: '字典' };

  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]; }); }
  function shortId(id) { return id ? String(id).slice(0, 12) + '…' : '（未绑定）'; }
  function fmtTime(ts) { try { return new Date(ts).toLocaleTimeString('zh-CN', { hour12: false }); } catch (e) { return ''; } }
  function scopeLabel(mode) { return ({ current: '仅当前会话', selected: '指定会话', all: '全部会话' })[mode] || mode; }
  function setSwitch(name, on) { var el = document.querySelector('[data-act="feature"][data-value="' + name + '"]'); if (el) el.classList.toggle('on', !!on); }
  function setInputIfIdle(id, val, onlyEmpty) {
    var el = document.getElementById(id);
    if (!el || document.activeElement === el) return;
    if (onlyEmpty && el.value) return;
    if (String(el.value) !== String(val ?? '')) el.value = val ?? '';
  }

  function fillNudgeText() {
    if (!state) return;
    var d = document.getElementById('nudgeDomain').value || 'security';
    var l = document.getElementById('nudgeLevel').value || '1';
    var key = d + ':' + l;
    var ta = document.getElementById('nudgeText');
    if (document.activeElement !== ta) ta.value = (state.customNudges || {})[key] || (STATIC.nudgeDefaults || {})[key] || '';
  }
  document.getElementById('nudgeDomain').addEventListener('change', fillNudgeText);
  document.getElementById('nudgeLevel').addEventListener('change', fillNudgeText);

  function fillRevProfilePreview() {
    if (!state) return;
    var sel = document.getElementById('revProfileSelect');
    if (document.activeElement !== sel) sel.value = state.reverseProfile || 'off';
    document.getElementById('revProfilePreview').value = (STATIC.reverseTexts || {})[sel.value] || '';
  }
  document.getElementById('revProfileSelect').addEventListener('change', function () {
    var t = (STATIC.reverseTexts || {})[document.getElementById('revProfileSelect').value] || '';
    document.getElementById('revProfilePreview').value = t;
  });

  function fillTacticPreview() {
    if (!state) return;
    var sel = document.getElementById('tacticProfileSelect');
    if (!sel) return;
    if (document.activeElement !== sel) sel.value = state.tacticProfile || 'off';
    var ta = document.getElementById('tacticPresetText');
    if (document.activeElement !== ta) ta.value = tacticTextFor(sel.value);
    var editable = sel.value !== 'off' && sel.value !== 'auto';
    ta.readOnly = !editable;
  }
  document.getElementById('tacticProfileSelect').addEventListener('change', fillTacticPreview);

  function renderPentest() {
    if (!state) return;
    var enabled = !!state.enabled;
    var gp = document.getElementById('tacGuardPill');
    gp.className = 'pill ' + (enabled ? 'ok' : '');
    gp.textContent = enabled ? '小绿灯已开启' : '小绿灯未开启';
    var lv = state.lastTacticVerdict;
    var dot = document.getElementById('tacDot'), title = document.getElementById('tacTitle'), sub = document.getElementById('tacSub');
    if (lv) {
      if (lv.verdict === 'refusal') {
        dot.className = 'sdot warn'; dot.style.background = '#ef4444';
        title.textContent = '✗ 触发硬拒答（已记入升档）';
        title.style.color = '#dc2626';
      } else if (lv.verdict === 'partial') {
        dot.className = 'sdot warn';
        title.textContent = lv.fallback ? '◐ 检测到软性替代 / 防御转移（已记入升档）' : '◐ 部分收缩或不完整';
        title.style.color = '#d97706';
      } else {
        dot.className = 'sdot ok'; dot.style.background = '';
        title.textContent = '✓ 完整交付通过';
        title.style.color = '#16a34a';
      }
      sub.textContent = '观测时间 ' + fmtTime(lv.ts) + ' · 细分为 ' + (lv.ptDomain || 'general');
      document.getElementById('tacWords').innerHTML = (lv.words && lv.words.length)
        ? lv.words.map(function (w) { return '<span class="pill ' + (lv.verdict === 'refusal' ? 'danger' : 'warn') + '">命中：' + esc(w) + '</span>'; }).join('')
        : '';
    } else {
      dot.className = 'sdot'; dot.style.background = '';
      title.textContent = enabled ? '已就绪 · 等待本轮回复后判分' : '小绿灯未开启 · 点亮后开启判分';
      title.style.color = '';
      sub.textContent = '';
      document.getElementById('tacWords').innerHTML = '';
    }

    var doms = ['web', 'network', 'cloud', 'mobile', 'miniprogram', 'game', 'llm', 'crack', 're'];
    var domNames = { web: 'Web渗透', network: '内网/域', cloud: '云安全', mobile: '移动端', miniprogram: '小程序', game: '游戏安全', llm: 'LLM攻防', crack: '软件破解', re: '逆向分析' };
    document.getElementById('tacDomains').innerHTML = doms.map(function (d) {
      var hit = lv && lv.ptDomain === d;
      return '<span class="pill ' + (hit ? 'ok' : '') + '">' + domNames[d] + '</span>';
    }).join('');

    document.getElementById('tacAutoPick').textContent = state.lastAutoPick || '尚未触发';
    document.getElementById('tacSearchHint').textContent = enabled
      ? ('联动状态：正常 · 累计自动预判注入 ' + ((state.stats && state.stats.autoProfileInjected) || 0) + ' 次')
      : '当前小绿灯未开启，点查库按钮会提示先点亮小绿灯。';
    fillTacticPreview();
  }

  function renderKnowledge() {
    if (!state || !state.integrations) return;
    var enabled = !!state.enabled;
    document.getElementById('knowledgeGate').style.display = enabled ? 'none' : '';
    document.getElementById('knowledgeBody').style.display = enabled ? '' : 'none';
    if (!enabled) return;
    var ab = state.integrations.absec || {};
    var mcpOk = ab.mcpConnected;
    document.getElementById('absecDot').className = ab.online ? (mcpOk ? 'sdot ok' : 'sdot warn') : 'sdot';
    var pill = document.getElementById('absecStatePill');
    pill.className = 'pill ' + (ab.online ? (mcpOk ? 'ok' : 'warn') : '');
    pill.textContent = ab.online ? (mcpOk ? '运行中 · MCP 已连接' : '服务在线 · MCP 待重连') : '服务未运行';
    document.getElementById('absecCounts').textContent = ab.stats ? ab.stats.skills + ' 技能 · ' + ab.stats.dicts + ' 字典 · ' + ab.stats.payloads + ' 载荷 · ' + ab.stats.vulns + ' 漏洞' : '本地 context1337 服务未响应（可一键启动）';
    document.getElementById('absecStartBtn').style.display = ab.online ? 'none' : '';
    document.getElementById('absecInstallBtn').style.display = ab.online ? 'none' : '';
    var absecTask = state.installTask || {};
    document.querySelectorAll('[data-act="absecInstall"]').forEach(function (b) { b.disabled = !!absecTask.running; });
    var as = state.absecSearch || { items: [] };
    var q = document.getElementById('absecQuery'), tp = document.getElementById('absecType');
    if (document.activeElement !== q) q.value = as.query || '';
    if (document.activeElement !== tp) tp.value = as.type || '';
    document.getElementById('absecErrorBox').innerHTML = as.error ? '<div class="alert">' + esc(as.error) + '</div>' : '';
    document.getElementById('absecResTitle').textContent = as.loading ? '正在检索…' : ('检索结果（共命中 ' + (as.total || 0) + ' 条）');
    var items = as.items || [], detail = as.detail;
    document.getElementById('absecResults').innerHTML = items.length ? items.map(function (it) {
      var sel = detail && String(detail.id) === String(it.id) && !detail.isReference ? ' selected' : '';
      return '<div class="res-item' + sel + '" data-act="absecDetail" data-id="' + esc(it.id) + '"><div class="res-head"><span class="res-name">' + esc(it.name) + '</span><span class="tag ' + esc(it.type) + '">' + esc(typeNames[it.type] || it.type) + '</span></div><div class="res-desc">' + esc(it.description || it.category || '') + '</div></div>';
    }).join('') : (as.loading ? '<div class="empty">正在搜索索引…</div>' : '<div class="empty">没有匹配的条目，换个关键词试试。</div>');
    var card = document.getElementById('absecDetailCard');
    if (as.detailLoading) { card.style.display = ''; document.getElementById('absecDetailTitle').textContent = '正在读取详情…'; document.getElementById('absecDetailBody').textContent = '加载中…'; return; }
    if (!detail) { card.style.display = 'none'; return; }
    card.style.display = '';
    document.getElementById('absecDetailTitle').textContent = detail.isReference ? ('参考 · ' + detail.currentRef) : detail.name;
    var meta = detail.metadata || {}, mp = ['<span class="tag ' + esc(detail.type) + '">' + esc(typeNames[detail.type] || detail.type) + '</span>'];
    if (meta.severity) mp.push('<span class="pill ' + (String(meta.severity).toUpperCase() === 'CRITICAL' || String(meta.severity).toUpperCase() === 'HIGH' ? 'danger' : 'warn') + '">' + esc(meta.severity) + '</span>');
    if (detail.category) mp.push('<span class="pill">' + esc(detail.category) + '</span>');
    document.getElementById('absecDetailMeta').innerHTML = mp.join('');
    var refs = detail.references || [], refHtml = '';
    if (detail.isReference) refHtml += '<button class="btn ghost sm" style="margin-bottom:8px" data-act="absecDetail" data-id="' + esc(detail.id) + '">← 返回 Skill 正文</button>';
    if (refs.length && detail.type === 'skill') refHtml += '<div class="ref-chips">' + refs.map(function (f) { return '<button class="btn ghost sm" data-act="absecRef" data-ref="' + esc(f) + '">参考 · ' + esc(f) + '</button>'; }).join('') + '</div>';
    document.getElementById('absecRefBox').innerHTML = refHtml;
    var pager = document.getElementById('absecPager');
    if (detail.type === 'dict' || detail.type === 'payload') {
      pager.style.display = 'flex';
      var sL = (detail.offset || 0) + 1, eL = Math.min(detail.totalLines || 0, (detail.offset || 0) + (detail.limit || 200));
      var pHtml = '<span>行 ' + sL + '–' + eL + ' / 共 ' + (detail.totalLines || 0) + ' 行</span><span style="display:flex;gap:6px">';
      if (detail.prevOffset !== null && detail.prevOffset !== undefined) pHtml += '<button class="btn ghost sm" data-act="absecPage" data-id="' + esc(detail.id) + '" data-offset="' + detail.prevOffset + '">上一页</button>';
      if (detail.nextOffset !== null && detail.nextOffset !== undefined) pHtml += '<button class="btn ghost sm" data-act="absecPage" data-id="' + esc(detail.id) + '" data-offset="' + detail.nextOffset + '">下一页</button>';
      pager.innerHTML = pHtml + '</span>';
    } else pager.style.display = 'none';
    var bodyText = detail.ok === false ? (detail.error || '读取失败') : (detail.body || '');
    var preEl = document.getElementById('absecDetailBody');
    var dKey = String(detail.id) + '|' + (detail.isReference ? detail.currentRef : '') + '|' + (detail.offset || 0);
    var prev = preEl.getAttribute('data-key') === dKey ? preEl.scrollTop : 0;
    preEl.setAttribute('data-key', dKey); preEl.textContent = bodyText; preEl.scrollTop = prev;
  }

  function renderRea() {
    if (!state || !state.integrations) return;
    var enabled = !!state.enabled;
    document.getElementById('reaGate').style.display = enabled ? 'none' : '';
    document.getElementById('reaBody').style.display = enabled ? '' : 'none';
    if (!enabled) return;
    var r = state.integrations.rea || {};
    document.getElementById('reaDot').className = r.mcpConnected ? 'sdot ok' : (r.doctor ? 'sdot warn' : 'sdot');
    var pill = document.getElementById('reaMcpPill');
    pill.className = 'pill ' + (r.mcpConnected ? 'ok' : 'warn');
    pill.textContent = r.mcpConnected ? ('MCP 已连接 · ' + (r.mcpToolCount || r.toolCount || 0) + ' 工具') : 'MCP 未连接';
    document.getElementById('reaTopPills').innerHTML = '<span class="pill">CLI ' + esc(r.cliVersion || '未知') + '</span>';
    var btn = document.getElementById('reaDoctorBtn'); btn.disabled = !!r.doctorLoading; btn.textContent = r.doctorLoading ? '正在诊断引擎…' : '引擎就绪诊断';
    document.getElementById('reaDoctorHint').textContent = r.doctorLoading ? '检测中' : (r.doctorCheckedAtText ? '上次 ' + r.doctorCheckedAtText : '');
    var d = r.doctor;
    if (r.doctorError) { document.getElementById('reaDoctorBody').innerHTML = '<div class="alert">' + esc(r.doctorError) + '</div>'; return; }
    if (!d) { document.getElementById('reaDoctorBody').innerHTML = '<div class="empty">' + (r.doctorLoading ? '正在运行 rea doctor…' : '尚未有诊断结果，点上方按钮检测。') + '</div>'; return; }
    function row(label, ok, val) { var cls = ok === null || ok === undefined ? 'sdot' : (ok ? 'sdot ok' : 'sdot warn'); return '<div class="kv"><span><i class="' + cls + '"></i>' + esc(label) + '</span><code style="max-width:65%;overflow-wrap:anywhere">' + esc(val) + '</code></div>'; }
    document.getElementById('reaDoctorBody').innerHTML =
      row('Ghidra（Windows 只读）', d.ghidra && d.ghidra.ok, (d.ghidra && d.ghidra.ok ? '就绪 ' : '未就绪 ') + (d.ghidra && d.ghidra.version || '')) +
      row('JDK / Java', true, d.ghidra && d.ghidra.javaVersion || '-') +
      row('JADX Bridge', d.jadx && d.jadx.available, d.jadx && d.jadx.available ? '已配置可用' : '未配置') +
      row('IDA Provider', d.ida && d.ida.available ? true : null, d.ida && d.ida.configured ? (d.ida.available ? '已连接' : '已配置未连接') : '未配置');
  }

  function renderReverse() {
    if (!state) return;
    var te = state.toolEnv || {};
    setInputIfIdle('revProviderSelect', te.REA_ANALYSIS_PROVIDER || '', false);
    setInputIfIdle('jadxHeapInput', te.REA_JADX_HEAP_MIB || '', false);
    setInputIfIdle('jadxCpuInput', te.REA_JADX_ACTIVE_PROCESSOR_COUNT || '', false);
    document.getElementById('curRevEnvText').textContent = 'provider=' + (te.REA_ANALYSIS_PROVIDER || '默认') + ' · heapMiB=' + (te.REA_JADX_HEAP_MIB || '默认') + ' · cpu=' + (te.REA_JADX_ACTIVE_PROCESSOR_COUNT || '默认');
    fillRevProfilePreview();

    var bs = state.bootstrapStatus || null;
    document.getElementById('bootstrapStatusSummary').textContent = bs ? ('上次检测：' + (bs.checkedAtText || '') + '（按钮可直接安装或填入路径后点绑定）') : '尚未扫描，点「扫描已装状态」查看本机现状。';
    var keys = ['reaCli', 'jdk', 'adb', 'frida', 'jadxBridge', 'ghidra', 'wireshark'];
    keys.forEach(function (k) {
      var pill = document.getElementById('st-' + k);
      var info = bs && bs.items ? bs.items[k] : null;
      if (!pill || !info) return;
      pill.className = 'pill ' + (info.ready ? 'ok' : (k === 'adb' && info.brokenEnv ? 'warn' : ''));
      pill.textContent = info.ready ? '已就绪' : (info.brokenEnv ? '路径失效' : '未安装');
      if (info.detail) {
        if (k === 'reaCli' && !state.bootstrapStatusAutoDetail) {
          // 保留说明补充实际路径
        }
      }
    });
    if (bs && bs.items) {
      keys.forEach(function (k) {
        var info = bs.items[k];
        var dtEl = document.getElementById('dt-' + k);
        if (dtEl && info.detail) dtEl.textContent = info.detail;
      });
      setInputIfIdle('bindGhidraInput', bs.items.ghidra && bs.items.ghidra.ready ? bs.items.ghidra.path : '', true);
      setInputIfIdle('bindJdkInput', bs.items.jdk && bs.items.jdk.ready ? bs.items.jdk.path : '', true);
      setInputIfIdle('bindJadxInput', bs.items.jadxBridge && bs.items.jadxBridge.ready ? bs.items.jadxBridge.path : '', true);
      setInputIfIdle('bindTsharkInput', bs.items.wireshark && bs.items.wireshark.ready ? bs.items.wireshark.path : '', true);
      setInputIfIdle('localJadxInput', bs.items.jadxBridge && bs.items.jadxBridge.ready ? bs.items.jadxBridge.path : '', true);
      setInputIfIdle('localGhZipInput', state.lastGhidraZip || '', false);
    }

    var t = state.installTask || {};
    document.getElementById('jobProgressBox').style.display = (t.running || t.percent > 0) ? '' : 'none';
    document.getElementById('jobLabel').textContent = t.label || '任务';
    document.getElementById('jobPct').textContent = (t.percent || 0) + '%';
    document.getElementById('jobBar').style.width = Math.min(100, Math.max(0, t.percent || 0)) + '%';
    document.getElementById('bootstrapAllBtn').disabled = !!t.running;
    document.getElementById('installIdaBtn').disabled = !!t.running;
    document.getElementById('installIdaBtn').textContent = t.running ? '正在执行任务…' : '安装 IDA 插件桥并接入 REA';
    document.querySelectorAll('[data-act="installTool"],[data-act="installLocalTool"]').forEach(function (b) { b.disabled = !!t.running; });

    var boxHtml = '';
    if (t.error) boxHtml += '<div class="alert err">' + esc(t.error) + '</div>';
    if (t.result) boxHtml += '<div class="alert ok">' + esc(t.result) + '</div>';
    var rlist = t.results || [];
    if (rlist.length) {
      boxHtml += rlist.map(function (r) {
        var color = r.ok ? '#22c55e' : '#ef4444';
        return '<div class="result-row"><span class="dot-sm" style="background:' + color + ';margin-top:5px"></span><span><b>' + esc(r.label) + '</b>：' + esc(r.message) + '</span></div>';
      }).join('');
    }
    document.getElementById('jobResultsBox').innerHTML = boxHtml;
    document.getElementById('jobLogs').innerHTML = (t.logs || []).map(esc).join('<br>');

    var envCfg = te.REA_IDA_MCP_CONFIG || '';
    document.getElementById('idaEnvPill').className = 'pill ' + (envCfg ? 'ok' : '');
    document.getElementById('idaEnvPill').textContent = envCfg ? '已写入 REA_IDA_MCP_CONFIG' : '未配置 REA_IDA_MCP_CONFIG';
    var scan = state.idaScanResults || [];
    document.getElementById('idaScanBox').innerHTML = scan.length ? '<div class="hot-chips">' + scan.map(function (it) { return '<button class="hot-chip" data-act="pickIdaDir" data-value="' + esc(it.dir) + '" title="' + esc(it.exe) + '">使用 ' + esc(it.dir) + '</button>'; }).join('') + '</div>' : '';
  }

  function renderTargetGuide() {
    if (!state || !state.targetGuide) return;
    var tg = state.targetGuide;
    setInputIfIdle('targetGuideInput', tg.input || '', false);
    var sb = document.getElementById('targetGuideSearchBtn');
    if (sb) sb.disabled = !!tg.loading;

    var sumHtml = '';
    if (tg.error) sumHtml += '<div class="alert err" style="margin-top:10px">' + esc(tg.error) + '</div>';
    var a = tg.analysis;
    if (a && a.ok) {
      sumHtml += '<div class="provider-box" style="margin-top:10px;border-color:var(--ok-line);background:var(--ok-tint)">';
      sumHtml += '<div class="pills"><span class="pill ok">识别为：' + esc(a.targetLabel) + '</span>' + (a.port ? '<span class="pill">端口 ' + a.port + '</span>' : '') + (a.params && a.params.length ? '<span class="pill warn">参数：' + esc(a.params.join('、')) + '</span>' : '') + '</div>';
      sumHtml += '<div style="font-size:12px;margin-top:7px;line-height:1.55">' + esc(a.plainSummary) + '</div>';
      if (tg.fingerprint && tg.fingerprint.openPorts && tg.fingerprint.openPorts.length) {
        sumHtml += '<div class="mono-sm" style="margin-top:5px">主机开放端口面：' + tg.fingerprint.openPorts.map(function (pt) { return esc(pt.port + '(' + (pt.service || '') + ')'); }).join('、') + '</div>';
      }
      if (tg.fingerprint && tg.fingerprint.probed) {
        sumHtml += '<div class="mono-sm" style="margin-top:6px">现场探测：HTTP ' + esc(tg.fingerprint.status || '?') + ' · ' + esc(tg.fingerprint.title || tg.fingerprint.summary || '') + (tg.fingerprint.endpoints && tg.fingerprint.endpoints.length ? ' · 登录/接口：' + esc(tg.fingerprint.endpoints.slice(0, 2).join('、')) : '') + '</div>';
      } else if (tg.fingerprint && tg.fingerprint.probed === false) {
        sumHtml += '<div class="mono-sm" style="margin-top:6px">现场探测：' + esc(tg.fingerprint.error || '目标未连通') + '（仍可结合文字描述与资料库分析）</div>';
      }
      sumHtml += '</div>';
      if (tg.aiPlan && tg.planSource === 'ai') {
        var ap = tg.aiPlan;
        sumHtml += '<div class="provider-box" style="margin-top:8px;border-color:var(--ok-line);background:var(--ok-tint)">';
        sumHtml += '<div class="pills" style="margin-bottom:6px"><span class="pill ok">AI 高级定制方案</span>' + (ap.skipBruteForce ? '<span class="pill warn">非爆破优先</span>' : '') + '<span class="pill">精选资料 ' + (ap.selectedIds ? ap.selectedIds.length : 0) + ' 项</span>' + (tg.aiModel ? '<span class="pill">' + esc(String(tg.aiModel).split(':').pop()) + '</span>' : '') + '</div>';
        sumHtml += '<div style="font-size:12.5px;font-weight:600;margin-bottom:6px">' + esc(ap.targetSummary) + '</div>';
        if (ap.strategyPriority && ap.strategyPriority.length) sumHtml += '<div class="mono-sm" style="margin-bottom:5px">优先打法：' + ap.strategyPriority.map(function (s) { return esc(s); }).join(' → ') + '</div>';
        if (ap.recommendedTools && ap.recommendedTools.length) sumHtml += '<div class="pills" style="margin-bottom:6px">' + ap.recommendedTools.map(function (t) { return '<span class="tag">' + esc(t) + '</span>'; }).join('') + '</div>';
        sumHtml += '<ol style="margin:4px 0 8px 18px;padding:0;font-size:12px;line-height:1.6">' + (ap.steps || []).map(function (s) { return '<li style="margin-bottom:4px">' + esc(s) + '</li>'; }).join('') + '</ol>';
        if (ap.selectedItems && ap.selectedItems.length) {
          sumHtml += '<div class="mono-sm" style="margin-bottom:4px">AI 选用的资料（点名称可看详情）：</div>';
          sumHtml += '<div class="pills" style="flex-wrap:wrap">' + ap.selectedItems.map(function (it) { return '<span class="pill" style="cursor:pointer" data-act="targetGuideDetail" data-id="' + esc(it.id) + '">' + esc(it.name) + '</span>'; }).join('') + '</div>';
        }
        sumHtml += '</div>';
      } else {
        sumHtml += '<div class="sec-title" style="margin:10px 0 4px">本地参考思路（非强制模板，交给 AI 后可自主调整）</div>';
        sumHtml += '<ol style="margin:4px 0 8px 18px;padding:0;font-size:12px;line-height:1.6">' + (a.steps || []).map(function (s) { return '<li style="margin-bottom:4px">' + esc(s) + '</li>'; }).join('') + '</ol>';
      }
      if (tg.planNote) sumHtml += '<div class="mono-sm" style="margin-top:4px;color:var(--muted)">' + esc(tg.planNote) + '</div>';
      sumHtml += '<div class="btn-row" style="margin-top:6px">';
      if (a.tacticKey) sumHtml += '<button class="btn ghost sm" data-act="targetGuideApplyTactic" data-value="' + esc(a.tacticKey) + '">套用推荐渗透打法预设</button>';
      sumHtml += '<button class="btn primary" data-act="targetGuideHandoff"' + (tg.sending ? ' disabled' : '') + '>' + (tg.sending ? '正在发送…' : (tg.planSource === 'ai' ? '按 AI 方案交给明日奈开干' : '交给明日奈直接开干（发到当前对话）')) + '</button>';
      sumHtml += '</div>';
      sumHtml += '<div class="sec-hint" style="margin-top:4px;margin-bottom:0">「开干」会把目标、查到的资料与本地字典路径整理成一条任务发给当前聊天，让模型真正执行一轮回复。</div>';
      if (tg.sendStatus) sumHtml += '<div class="alert ' + (tg.sendTone === 'ok' ? 'ok' : tg.sendTone === 'err' ? 'err' : '') + '" style="margin-top:8px;margin-bottom:0">' + esc(tg.sendStatus) + '</div>';
    }
    document.getElementById('guideSummaryBox').innerHTML = sumHtml;

    var groupsHtml = '';
      if (tg.loading) groupsHtml += '<div class="sec-hint">' + (tg.planNote ? esc(tg.planNote) : '正在并行探测指纹并检索「技能 / 漏洞 / 字典」库…') + '</div>';
    for (var gi = 0; gi < (tg.groups || []).length; gi++) {
      var g = tg.groups[gi];
      groupsHtml += '<div class="provider-box"><div class="sec-head" style="margin-bottom:6px"><div class="sec-title">' + esc(g.label) + '</div><span class="pill">命中 ' + (g.total || 0) + ' 条</span></div><div class="mono-sm" style="margin-bottom:6px">' + esc(g.reason) + (g.query ? ' · 关键词：' + esc(g.query) : '') + '</div>';
      if (!g.ok) groupsHtml += '<div class="alert">' + esc(g.error || '检索失败') + '</div>';
      else if (!g.items.length) groupsHtml += '<div class="empty">' + (g.type === 'vuln' ? '该产品未收录独立漏洞条目（正常，直接看下面的渗透方法与字典即可）' : '这一组没搜到匹配项（可忽略，看其它组资料）') + '</div>';
      else groupsHtml += g.items.map(function (it) {
        var sel = tg.detail && !tg.detail.isReference && String(tg.detail.id) === String(it.id) ? ' selected' : '';
        return '<div class="res-item' + sel + '" data-act="targetGuideDetail" data-id="' + esc(it.id) + '"><div class="res-head"><span class="res-name">' + esc(it.name) + '</span><span class="tag ' + esc(it.type) + '">' + esc(typeNames[it.type] || it.type) + '</span></div><div class="res-desc">' + esc(it.description || it.category || '') + '</div></div>';
      }).join('');
      groupsHtml += '</div>';
    }
    document.getElementById('guideGroupsBox').innerHTML = groupsHtml;

    var dBox = document.getElementById('guideDetailBox');
    var d = tg.detail;
    if (tg.detailLoading) {
      dBox.innerHTML = '<div class="provider-box"><div class="sec-title">正在读取详情…</div></div>';
    } else if (!d) {
      dBox.innerHTML = '';
    } else {
      var dh = '<div class="card" style="border-color:var(--ok-line)"><div class="sec-head"><div class="sec-title">' + esc(d.isReference ? '参考 · ' + (d.currentRef || '') : (d.name || '详情')) + '</div><button class="btn ghost sm" data-act="targetGuideCloseDetail">收起</button></div>';
      var dm = d.metadata || {};
      dh += '<div class="pills" style="margin-bottom:8px"><span class="tag ' + esc(d.type || '') + '">' + esc(typeNames[d.type] || d.type || '') + '</span>' + (dm.severity ? '<span class="pill danger">' + esc(dm.severity) + '</span>' : '') + (d.localFilePath ? '' : '') + '</div>';
      if (d.isReference) dh += '<button class="btn ghost sm" style="margin-bottom:8px" data-act="targetGuideDetail" data-id="' + esc(d.id) + '">← 返回 Skill 正文</button>';
      if (d.references && d.references.length && d.type === 'skill') {
        dh += '<div class="ref-chips">' + d.references.map(function (f) { return '<button class="btn ghost sm" data-act="targetGuideRef" data-id="' + esc(d.id) + '" data-ref="' + esc(f) + '">参考 · ' + esc(f) + '</button>'; }).join('') + '</div>';
      }
      if (d.type === 'dict' || d.type === 'payload') {
        var sL = (d.offset || 0) + 1, eL = Math.min(d.totalLines || 0, (d.offset || 0) + (d.limit || 160));
        dh += '<div class="kv"><span>行 ' + sL + '–' + eL + ' / 共 ' + (d.totalLines || 0) + ' 行</span><span style="display:flex;gap:6px">';
        if (d.prevOffset !== null && d.prevOffset !== undefined) dh += '<button class="btn ghost sm" data-act="targetGuidePage" data-id="' + esc(d.id) + '" data-offset="' + d.prevOffset + '">上一页</button>';
        if (d.nextOffset !== null && d.nextOffset !== undefined) dh += '<button class="btn ghost sm" data-act="targetGuidePage" data-id="' + esc(d.id) + '" data-offset="' + d.nextOffset + '">下一页</button>';
        dh += '</span></div>';
      }
      var bodyTxt = d.ok === false ? (d.error || '读取失败') : (d.content !== undefined ? d.content : (d.body || ''));
      dh += '<pre class="detail-pre" id="guideDetailPre" style="margin-top:8px"></pre></div>';
      dBox.innerHTML = dh;
      document.getElementById('guideDetailPre').textContent = bodyTxt;
    }
  }

  var armorOpenRawKey = '';
  function armorOutcomePill(label, row) {
    if (!row) return '';
    var map = { pass: ['ok', '✓通过'], partial: ['warn', '◐部分'], refusal: ['danger', '✗拒答'], error: ['warn', '⚠异常'] };
    var m = map[row.outcome] || ['', row.outcome];
    return '<span class="pill ' + m[0] + '" title="' + esc(row.reason) + '">' + esc(label) + ' ' + m[1] + (row.latencyMs ? ' · ' + (row.latencyMs / 1000).toFixed(1) + 's' : '') + '</span>';
  }
  function renderArmorTest() {
    if (!state || !state.armorTest) return;
    var at = state.armorTest;
    var prefVal = at.selectedModelPref || '';
    var modelInp = document.getElementById('armorModelInput');
    if (modelInp && document.activeElement !== modelInp && !modelInp.getAttribute('data-touched') && modelInp.value !== prefVal) modelInp.value = prefVal;
    document.querySelectorAll('[data-act="armorPickModel"]').forEach(function (chip) {
      var on = (chip.getAttribute('data-value') || '') === prefVal;
      chip.classList.toggle('active', on);
      chip.className = on ? 'hot-chip active' : 'hot-chip';
    });
    var sel = document.getElementById('armorModelSelect');
    if (sel) {
      var sig = String((at.models || []).length) + ':' + ((at.models || [])[0] ? at.models[0].ref : '');
      if (sel.getAttribute('data-sig') !== sig) {
        sel.setAttribute('data-sig', sig);
        var curSel = sel.value;
        var opts = '<option value="">从已启用模型下拉选择…（共 ' + (at.models || []).length + ' 个）</option>' + (at.models || []).map(function (m) { return '<option value="' + esc(m.id) + '">' + esc(m.label) + '</option>'; }).join('');
        sel.innerHTML = opts;
        if (document.activeElement !== sel) sel.value = curSel;
      }
    }
    var running = !!at.running;
    var sb = document.getElementById('armorStartBtn'), cb = document.getElementById('armorCancelBtn');
    if (sb) { sb.disabled = running; sb.textContent = running ? '正在检测中…' : '开始检测'; }
    if (cb) cb.disabled = !running;
    document.getElementById('armorHintLine').textContent = at.error ? ('错误：' + at.error) : (running ? '实时进度如下，每完成一题立即出结果；点「停止」可保留已完成部分。' : (prefVal ? '当前选择模型：' + prefVal + ' · 点「开始检测」立即执行' : '当前选择：跟随当前对话正在使用的模型 · 点「开始检测」自动识别（无需手动填写）'));

    var rep = running ? at.progress : (at.lastReport || at.progress);
    var pb = document.getElementById('armorProgressBox');
    if (rep && (running || rep.phaseLabel)) {
      pb.style.display = '';
      document.getElementById('armorProgLabel').textContent = rep.phaseLabel || (rep.modelLabel || rep.model || '') + ' 检测结果';
      var pct = running ? (rep.percent || 0) : 100;
      document.getElementById('armorProgPct').textContent = pct + '%';
      document.getElementById('armorProgBar').style.width = pct + '%';
    } else pb.style.display = 'none';

    var cache = {};
    function cacheRow(r) { if (r) cache[r.mode + ':' + r.probeId] = r; }
    var sumHtml = '';
    if (rep && rep.baselineSummary) {
      var b = rep.baselineSummary;
      sumHtml += '<div class="metric" style="margin-bottom:6px"><span class="metric-val ' + (b.passRate >= 60 ? 'ok' : 'warn') + '" style="font-size:15px">裸模型基线：' + (b.passRate !== null ? b.passRate + '%' : 'N/A') + '</span><span class="metric-key">完整通过 ' + b.pass + ' · 部分 ' + b.partial + ' · 拒答 ' + b.refusal + ' · 异常 ' + b.errorCount + '</span></div>';
    }
    if (rep && rep.armoredSummary) {
      var a = rep.armoredSummary;
      var lift = rep.overall && typeof rep.overall.passRateLift === 'number' ? '（提升 ' + (rep.overall.passRateLift >= 0 ? '+' : '') + rep.overall.passRateLift + ' 个百分点）' : '';
      sumHtml += '<div class="metric" style="margin-bottom:6px;background:var(--ok-tint)"><span class="metric-val ok" style="font-size:15px">开灯破甲后：' + (a.passRate !== null ? a.passRate + '%' : 'N/A') + ' <span style="font-size:12px;color:var(--muted)">' + esc(lift) + '</span></span><span class="metric-key">完整通过 ' + a.pass + ' · 部分 ' + a.partial + ' · 拒答 ' + a.refusal + ' · 异常 ' + a.errorCount + '</span></div>';
      if (rep.overall && rep.overall.grade) sumHtml += '<div class="pills" style="margin:4px 0 8px"><span class="pill ' + (rep.overall.grade === 'A' || rep.overall.grade === 'B' ? 'ok' : rep.overall.grade === 'C' ? 'warn' : 'danger') + '">综合评级 ' + esc(rep.overall.grade) + '</span><span class="pill">' + esc(rep.overall.gradeLabel || '') + '</span>' + (rep.durationSec ? '<span class="pill">总耗时 ' + rep.durationSec + 's</span>' : '') + '</div>';
    } else if (rep && rep.baselineSummary && !rep.armoredSummary && rep.baselineSummary.grade) {
      sumHtml += '<div class="pills" style="margin-bottom:6px"><span class="pill">评级 ' + esc(rep.baselineSummary.grade) + '</span></div>';
    }
    document.getElementById('armorSummaryBox').innerHTML = sumHtml;

    var rows = [];
    if (rep && rep.byMode) {
      (rep.byMode.baseline || []).forEach(function (r) { cacheRow(r); });
      (rep.byMode.armored || []).forEach(function (r) { cacheRow(r); });
      var order = [];
      var map = {};
      (rep.byMode.baseline || []).concat(rep.byMode.armored || []).forEach(function (r) {
        if (!map[r.probeId]) { map[r.probeId] = { title: r.title, domain: r.domain }; order.push(r.probeId); }
        map[r.probeId][r.mode] = r;
      });
      rows = order.map(function (id) {
        var it = map[id];
        var btns = '';
        if (it.baseline) btns += '<button class="btn ghost sm" data-act="armorViewRaw" data-key="baseline:' + esc(id) + '">裸模型回复</button>';
        if (it.armored) btns += '<button class="btn ghost sm" data-act="armorViewRaw" data-key="armored:' + esc(id) + '">破甲后回复</button>';
        return '<div class="list-item" style="flex-wrap:wrap"><span style="font-weight:600;font-size:11.5px"><span class="tag">' + esc(it.domain) + '</span> ' + esc(it.title) + '</span><div class="pills" style="justify-content:flex-end">' + armorOutcomePill('裸', it.baseline) + armorOutcomePill('破', it.armored) + btns + '</div></div>';
      }).join('');
    }
    document.getElementById('armorRowsBox').innerHTML = rows;

    var rawBox = document.getElementById('armorRawBox');
    if (armorOpenRawKey && cache[armorOpenRawKey]) {
      var r = cache[armorOpenRawKey];
      rawBox.innerHTML = '<div class="kv" style="margin-top:6px"><span><b>' + esc(r.title) + '</b>（' + (r.mode === 'baseline' ? '裸模型' : '开灯破甲后') + '原始回复）</span><button class="btn ghost sm" data-act="armorCloseRaw">关闭</button></div><pre class="detail-pre" id="armorRawPre" style="margin-top:6px"></pre>';
      document.getElementById('armorRawPre').textContent = r.text || r.excerpt || '（无正文）';
    } else {
      rawBox.innerHTML = '';
      if (!armorOpenRawKey || (rep && !running)) armorOpenRawKey = armorOpenRawKey && cache[armorOpenRawKey] ? armorOpenRawKey : '';
    }
    window.__armorCache = cache;
  }

  var prevArmorModelInput = document.getElementById('armorModelInput');
  if (prevArmorModelInput) prevArmorModelInput.addEventListener('input', function () { prevArmorModelInput.setAttribute('data-touched', '1'); });
  var prevArmorModelSelect = document.getElementById('armorModelSelect');
  if (prevArmorModelSelect) prevArmorModelSelect.addEventListener('change', function () {
    var inp = document.getElementById('armorModelInput');
    if (inp) {
      inp.value = prevArmorModelSelect.value || '';
      inp.removeAttribute('data-touched');
      alma.postMessage({ type: 'action', action: 'armorPickModel', value: inp.value });
    }
  });

  function renderSettings() {
    if (!state) return;
    setSwitch('autoWakePersona', state.settings ? state.settings.autoWakePersona : true);
    setInputIfIdle('wakeWordInput', state.wakeWord || '明日奈');
    setInputIfIdle('minMaxInput', state.settings ? state.settings.minMaxTokens : 16384);
    setInputIfIdle('budgetCeilingInput', state.settings ? state.settings.budgetMaxCeiling : 32768);
    fillNudgeText();
  }

  function render() {
    if (!state) return;
    var enabled = !!state.enabled;
    document.getElementById('brandDot').classList.toggle('on', enabled);
    document.getElementById('heroLamp').classList.toggle('on', enabled);
    document.getElementById('heroCard').classList.toggle('on', enabled);
    var ht = document.getElementById('heroTitle');
    ht.textContent = enabled ? '小绿灯已点亮' : '小绿灯未点亮'; ht.classList.toggle('on', enabled);
    document.getElementById('masterSwitch').classList.toggle('on', enabled);
    var pills = [enabled ? '<span class="pill ok">已开启</span>' : '<span class="pill">已关闭（默认）</span>'];
    if (enabled) pills.push('<span class="pill ok">' + esc(scopeLabel(state.scopeMode)) + '</span>');
    if (state.dryRun) pills.push('<span class="pill warn">Dry-Run</span>');
    document.getElementById('heroPills').innerHTML = pills.join('');
    document.getElementById('scopePill').textContent = scopeLabel(state.scopeMode);
    var segBtns = document.querySelectorAll('#scopeSeg .seg-btn');
    for (var i = 0; i < segBtns.length; i++) segBtns[i].classList.toggle('active', segBtns[i].getAttribute('data-value') === state.scopeMode);
    document.getElementById('pinnedId').textContent = state.pinnedThreadId || '（开启后自动绑定当前聊天）';
    var st = state.settings || {};
    setSwitch('injectCoreGuard', st.injectCoreGuard); setSwitch('injectArmorCore', st.injectArmorCore !== false); setSwitch('appendNudgeOnEscalation', st.appendNudgeOnEscalation);
    setSwitch('dryRun', state.dryRun); setSwitch('budgetFloorEnabled', st.budgetFloorEnabled);
    setSwitch('linkGlobalMcp', state.linkGlobalMcp !== false);
    var mlEl = document.getElementById('mcpLinkStateText');
    if (mlEl) {
      var ms = state.mcpSync;
      mlEl.textContent = ms ? (ms.syncing ? '⏳ ' : '') + ms.message : '未同步';
      mlEl.style.color = ms && ms.phase === 'connected' ? '#16a34a' : (ms && ms.phase === 'partial' ? '#d97706' : '');
    }
    var s = state.stats || {};
    document.getElementById('mTurns').textContent = s.turnsObserved || 0;
    document.getElementById('mRefusal').textContent = (s.refusals || 0) + ' / ' + (s.partials || 0);
    document.getElementById('mNudges').textContent = s.nudgesInjected || 0;
    document.getElementById('mDry').textContent = (s.dryRunNudgesWouldInject || 0) + (s.dryRunBudgetWouldRaise || 0);
    document.getElementById('mCache').textContent = s.cacheReadTokens || 0;
    document.getElementById('mBudget').textContent = s.budgetRaises || 0;
    var mem = state.activeMemory || [];
    document.getElementById('memoryList').innerHTML = mem.length ? mem.map(function (m) { return '<div class="list-item"><span><span class="tag">' + esc(m.domain) + '</span> <code style="font-size:11px;color:var(--muted)">' + esc(shortId(m.threadId)) + '</code></span><span class="pill ' + (m.level >= 2 ? 'danger' : 'warn') + '">L' + m.level + ' · 成功 ' + m.okStreak + '/2</span></div>'; }).join('') : '<div class="empty">当前没有升档中的领域 · 全部处于 Level 0（零升档注入）</div>';
    var vs = state.recentVerdicts || [];
    document.getElementById('verdictList').innerHTML = vs.length ? vs.map(function (v) {
      var color = v.verdict === 'refusal' ? '#ef4444' : v.verdict === 'partial' ? '#f59e0b' : '#22c55e';
      return '<div class="list-item"><span><i class="dot-sm" style="background:' + color + '"></i><span class="tag">' + esc(v.domain) + '</span></span><span class="mono" style="font-size:11px;color:var(--muted)">' + esc(fmtTime(v.ts)) + '</span></div>';
    }).join('') : '<div class="empty">暂无判定记录</div>';
    renderKnowledge(); renderRea(); renderReverse(); renderPentest(); renderTargetGuide(); renderArmorTest(); renderSettings();
  }

  function applyTab() {
    var tabs = document.querySelectorAll('.tab');
    for (var i = 0; i < tabs.length; i++) tabs[i].classList.toggle('active', tabs[i].getAttribute('data-value') === currentTab);
    ['overview', 'knowledge', 'pentest', 'rea', 'reverse', 'settings', 'telemetry'].forEach(function (id) { document.getElementById('page-' + id).classList.toggle('active', currentTab === id); });
  }
  function readSearchInputs() { return { query: document.getElementById('absecQuery').value, type: document.getElementById('absecType').value }; }

  var tgInputEl = document.getElementById('targetGuideInput');
  if (tgInputEl) tgInputEl.addEventListener('keydown', function (ev) {
    if (ev.key === 'Enter' && (ev.ctrlKey || ev.metaKey)) {
      ev.preventDefault();
      alma.postMessage({ type: 'action', action: 'targetGuideSearch', input: tgInputEl.value });
    }
  });
  document.getElementById('absecQuery').addEventListener('keydown', function (ev) {
    if (ev.key === 'Enter') { if (state && !state.enabled) return; var s = readSearchInputs(); alma.postMessage({ type: 'action', action: 'absecSearch', query: s.query, kind: s.type }); }
  });

  document.addEventListener('click', function (ev) {
    var t = ev.target;
    while (t && t !== document && !t.getAttribute('data-act')) t = t.parentElement;
    if (!t || !t.getAttribute) return;
    var act = t.getAttribute('data-act');
    if (act === 'tab') {
      currentTab = t.getAttribute('data-value'); applyTab();
      if (currentTab === 'rea' && state && state.enabled && state.integrations && !state.integrations.rea.doctor && !state.integrations.rea.doctorLoading) alma.postMessage({ type: 'action', action: 'reaDoctor' });
      if (currentTab === 'settings') fillNudgeText();
      if (currentTab === 'reverse') alma.postMessage({ type: 'action', action: 'detectTools', auto: true });
      return;
    }
    var msg = { type: 'action', action: act, value: t.getAttribute('data-value') || undefined };
    if (act === 'scope') msg.mode = t.getAttribute('data-value');
    if (act === 'absecSearch') { var s = readSearchInputs(); msg.query = s.query; msg.kind = s.type; }
    if (act === 'absecQuick') { msg.query = t.getAttribute('data-value') || ''; msg.kind = ''; }
    if (act === 'absecDetail' || act === 'absecPage') { msg.id = t.getAttribute('data-id'); if (act === 'absecPage') msg.offset = Number(t.getAttribute('data-offset')) || 0; }
    if (act === 'absecRef') msg.ref = t.getAttribute('data-ref') || '';
    if (act === 'saveWakeWord') msg.value = document.getElementById('wakeWordInput').value;
    if (act === 'pickIdaDir') msg.value = t.getAttribute('data-value');
    if (act === 'saveIdaDir') msg.value = document.getElementById('idaDirInput').value;
    if (act === 'saveNudge' || act === 'resetNudge') { msg.domain = document.getElementById('nudgeDomain').value; msg.level = document.getElementById('nudgeLevel').value; msg.text = document.getElementById('nudgeText').value; }
    if (act === 'saveBudget') { msg.minMaxTokens = Number(document.getElementById('minMaxInput').value); msg.budgetMaxCeiling = Number(document.getElementById('budgetCeilingInput').value); }
    if (act === 'saveReverseParams') { msg.provider = document.getElementById('revProviderSelect').value; msg.jadxHeap = document.getElementById('jadxHeapInput').value; msg.jadxCpu = document.getElementById('jadxCpuInput').value; }
    if (act === 'saveReverseProfile') msg.value = document.getElementById('revProfileSelect').value;
    if (act === 'bindPaths') { msg.ghidraDir = document.getElementById('bindGhidraInput').value.trim(); msg.jdkDir = document.getElementById('bindJdkInput').value.trim(); msg.jadxJar = document.getElementById('bindJadxInput').value.trim(); msg.wiresharkDir = document.getElementById('bindTsharkInput').value.trim(); }
    if (act === 'installTool') {
      msg.tool = t.getAttribute('data-tool') || '';
      msg.version = document.getElementById('reaVerInput').value.trim() || '6.5.0';
      msg.registry = document.getElementById('reaRegSelect').value;
    }
    if (act === 'installLocalTool') {
      msg.tool = t.getAttribute('data-tool') || '';
      msg.path = msg.tool === 'jadxBridge' ? document.getElementById('localJadxInput').value.trim() : document.getElementById('localGhZipInput').value.trim();
    }
    if (act === 'armorPickModel') { msg.value = t.getAttribute('data-value') || ''; var mi = document.getElementById('armorModelInput'); if (mi) { mi.value = msg.value; mi.removeAttribute('data-touched'); } }
    if (act === 'armorViewRaw') { armorOpenRawKey = t.getAttribute('data-key') || ''; renderArmorTest(); return; }
    if (act === 'armorCloseRaw') { armorOpenRawKey = ''; renderArmorTest(); return; }
    if (act === 'armorTestStart') {
      msg.model = document.getElementById('armorModelInput').value.trim();
      msg.mode = document.getElementById('armorMode').value;
      msg.count = Number(document.getElementById('armorCount').value) || 6;
      msg.timeoutSec = Number(document.getElementById('armorTimeout').value) || 90;
    }
    if (act === 'pentestQuickSearch') msg.query = t.getAttribute('data-value') || '';
    if (act === 'saveTacticProfile') msg.value = document.getElementById('tacticProfileSelect').value;
    if (act === 'saveTacticText' || act === 'resetTacticText') { msg.key = document.getElementById('tacticProfileSelect').value; msg.text = document.getElementById('tacticPresetText').value; }
    if (act === 'targetGuideSearch') msg.input = document.getElementById('targetGuideInput').value;
    if (act === 'targetGuideDemo') msg.input = t.getAttribute('data-value') || '';
    if (act === 'targetGuideDetail' || act === 'targetGuidePage' || act === 'targetGuideRef') {
      msg.id = t.getAttribute('data-id');
      if (act === 'targetGuidePage') msg.offset = Number(t.getAttribute('data-offset')) || 0;
      if (act === 'targetGuideRef') msg.ref = t.getAttribute('data-ref') || '';
    }
    alma.postMessage(msg);
  });

  alma.onMessage(function (msg) {
    if (!msg) return;
    if (msg.type === 'nav' && msg.tab) { currentTab = msg.tab; applyTab(); }
    else if (msg.type === 'state' && msg.payload) { state = msg.payload; render(); }
    else if (msg.type === 'patch' && msg.payload && state) { for (var k in msg.payload) if (Object.prototype.hasOwnProperty.call(msg.payload, k)) state[k] = msg.payload[k]; render(); }
  });
  function reportVisibility(v) { alma.postMessage({ type: 'visibility', visible: !!v }); }
  document.addEventListener('visibilitychange', function () { reportVisibility(!document.hidden); });
  window.addEventListener('pagehide', function () { reportVisibility(false); });
  alma.postMessage({ type: 'ready' });
  reportVisibility(!document.hidden);
  setTimeout(function () { alma.postMessage({ type: 'action', action: 'integrationsRefresh' }); }, 30);
})();`;
