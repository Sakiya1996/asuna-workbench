// L3.5 面板桥接层：连接 UI 面板与内部各运行时控制器。
// - 状态快照集中组装：静态预设文案不在此反复下发（已随 HTML 静态注入），toolEnv 走缓存不在每次推送时读磁盘。
// - 消息分发：用声明式 action -> handler 映射表替代大 switch，新增/修改某个动作只改对应一行和对应小函数。

import fs from 'node:fs';
import { REVERSE_PROFILES, TACTIC_PROFILES } from './reverse-profiles.js';
import { OFFICIAL_IDA_FREE_PAGE } from './tool-installer.js';
import { MASTER_OFF_MSG } from './integrations-view.js';

const DETECT_TTL_MS = 30000;

export function scopeLabel(mode) {
  return ({ current: '仅当前会话', selected: '指定会话', all: '全部会话' })[mode] || mode;
}

export function readToolEnvFromDisk(mcpJsonPath) {
  try {
    const raw = JSON.parse(fs.readFileSync(mcpJsonPath, 'utf8'));
    const env = raw?.mcpServers?.rea?.env || {};
    return {
      REA_IDA_MCP_CONFIG: env.REA_IDA_MCP_CONFIG || '',
      REA_ANALYSIS_PROVIDER: env.REA_ANALYSIS_PROVIDER || '',
      REA_JADX_HEAP_MIB: env.REA_JADX_HEAP_MIB || '',
      REA_JADX_ACTIVE_PROCESSOR_COUNT: env.REA_JADX_ACTIVE_PROCESSOR_COUNT || '',
    };
  } catch {
    return { REA_IDA_MCP_CONFIG: '', REA_ANALYSIS_PROVIDER: '', REA_JADX_HEAP_MIB: '', REA_JADX_ACTIVE_PROCESSOR_COUNT: '' };
  }
}

export class PanelBridge {
  constructor(deps) {
    Object.assign(this, deps);
    // deps 提供：pluginVersion, contextId, state, guard, guide, jobs, view, absecService, reaService,
    // bootstrapService, idaInstaller, getSetting, setSetting, resolveThreadId, toggleMaster,
    // onPersistNow, onSchedulePersist, onNotify, onOpenExternal, findIdaInstallationsFn, icons

    this.panel = null;
    this.statusItem = null;
    this.toolbar = null;
    this.panelVisible = false;
    this.disposed = false;

    this.lastBarIcon = '';
    this.lastBarText = '';
    this.idaScanResults = [];
    this.bootstrapStatus = null;
    this.bootstrapAt = 0;
    this.detectRunning = null;
    this.cachedToolEnv = readToolEnvFromDisk(this.mcpJsonPath);

    this.actions = this._buildActionMap();
  }

  bindUI({ panel, statusItem, toolbar }) {
    if (panel !== undefined) this.panel = panel;
    if (statusItem !== undefined) this.statusItem = statusItem;
    if (toolbar !== undefined) this.toolbar = toolbar;
  }

  refreshToolEnv() {
    let reaInFile = false;
    try { reaInFile = Boolean(JSON.parse(fs.readFileSync(this.mcpJsonPath, 'utf8'))?.mcpServers?.rea); } catch { reaInFile = false; }
    if (reaInFile) {
      this.cachedToolEnv = readToolEnvFromDisk(this.mcpJsonPath);
    } else {
      const fb = this.getFallbackReaEnv?.();
      this.cachedToolEnv = fb
        ? { REA_IDA_MCP_CONFIG: fb.REA_IDA_MCP_CONFIG || '', REA_ANALYSIS_PROVIDER: fb.REA_ANALYSIS_PROVIDER || '', REA_JADX_HEAP_MIB: fb.REA_JADX_HEAP_MIB || '', REA_JADX_ACTIVE_PROCESSOR_COUNT: fb.REA_JADX_ACTIVE_PROCESSOR_COUNT || '' }
        : readToolEnvFromDisk(this.mcpJsonPath);
    }
  }

  updateStatusBar(updateTooltip = true) {
    const st = this.statusItem;
    if (!st) return;
    const on = Boolean(this.state.enabled);
    const icon = on ? this.icons.lampOn : this.icons.lampOff;
    const text = on
      ? `🟢 工作台已开启 · ${scopeLabel(this.state.scopeMode)}${this.state.dryRun ? ' · DryRun' : ''}`
      : '⚪ 工作台未开启';
    if (icon !== this.lastBarIcon) { st.icon = icon; this.lastBarIcon = icon; }
    if (text !== this.lastBarText) { st.text = text; this.lastBarText = text; }
    if (updateTooltip) {
      st.tooltip = `点击切换小绿灯开关（知识库、REA、明日奈唤醒与逆向/渗透预设随小绿灯联动）\n当前：${on ? '已开启' : '已关闭'} · 范围：${scopeLabel(this.state.scopeMode)}\n点击旁边的盾牌图标打开 Asuna工作台`;
    }
  }

  updateToolbar() {
    if (!this.toolbar) return;
    this.toolbar.icon = this.state.enabled ? this.icons.toolbarOn : this.icons.toolbarOff;
    this.toolbar.tooltip = `Asuna工作台（渗透 / 知识库 / 逆向配置 / 守卫，当前${this.state.enabled ? '小绿灯亮' : '小绿灯灭'}）`;
  }

  pushUi() {
    if (this.disposed) return;
    this.updateStatusBar(true);
    this.updateToolbar();
    if (this.panel) {
      try { this.panel.postMessage({ type: 'state', payload: this.snapshot() }); } catch { /* ignore */ }
    }
  }

  pushTurnTelemetry() {
    if (this.disposed) return;
    this.updateStatusBar(false);
    if (this.panelVisible && this.panel) {
      try { this.panel.postMessage({ type: 'patch', payload: this.guard.telemetryPatch() }); } catch { /* ignore */ }
    }
  }

  snapshot(extra = {}) {
    const st = this.state;
    const t = this.jobs.task;
    return {
      plugin: this.contextId,
      version: this.pluginVersion,
      enabled: st.enabled,
      scopeMode: st.scopeMode,
      pinnedThreadId: st.pinnedThreadId,
      selectedThreadIds: [...st.selectedThreadIds],
      dryRun: st.dryRun,
      wakeWord: st.wakeWord,
      customNudges: { ...st.customNudges },
      reverseProfile: st.reverseProfile,
      tacticProfile: st.tacticProfile,
      customTactics: { ...(st.customTactics || {}) },
      linkGlobalMcp: st.linkGlobalMcp !== false,
      mcpSync: st.mcpSync || null,
      lastAutoPick: this.guard.lastAutoPick,
      lastTacticVerdict: this.guard.lastTacticVerdict,
      idaDir: st.idaDir,
      idaScanResults: this.idaScanResults,
      installTask: { ...t, logs: t.logs.slice(-12) },
      bootstrapStatus: this.bootstrapStatus,
      toolEnv: this.cachedToolEnv,
      settings: {
        injectCoreGuard: Boolean(this.getSetting('injectCoreGuard', true)),
        injectArmorCore: Boolean(this.getSetting('injectArmorCore', true)),
        appendNudgeOnEscalation: Boolean(this.getSetting('appendNudgeOnEscalation', true)),
        autoWakePersona: Boolean(this.getSetting('autoWakePersona', true)),
        budgetFloorEnabled: Boolean(this.getSetting('budgetFloorEnabled', false)),
        minMaxTokens: Number(this.getSetting('minMaxTokens', 16384)),
        budgetMaxCeiling: Number(this.getSetting('budgetMaxCeiling', 32768)),
      },
      activeMemory: this.guard.memory.listActive(),
      dryRunActiveMemory: this.guard.dryMemory.listActive(),
      recentVerdicts: this.guard.recentVerdicts.slice(0, 12),
      stats: { ...st.stats },
      integrations: this.view.snapshotIntegrations(),
      absecSearch: this.view.snapshotSearch(),
      targetGuide: { ...this.guide.data },
      armorTest: this.armorRunner ? this.armorRunner.snapshot() : null,
      ...extra,
    };
  }

  async refreshBootstrapStatus(force = false) {
    if (force) this.bootstrapAt = 0;
    if (this.bootstrapStatus && Date.now() - this.bootstrapAt < DETECT_TTL_MS) {
      this.pushUi();
      return this.bootstrapStatus;
    }
    if (this.detectRunning) return this.detectRunning;
    this.detectRunning = (async () => {
      try {
        const items = typeof this.bootstrapService.detectTools === 'function' ? await this.bootstrapService.detectTools() : {};
        if (this.disposed) return null;
        this.bootstrapStatus = { items, checkedAtText: new Date().toLocaleTimeString('zh-CN', { hour12: false }) };
        this.bootstrapAt = Date.now();
      } catch { /* 保留上次结果 */ } finally {
        this.detectRunning = null;
      }
      if (!this.disposed) this.pushUi();
      return this.bootstrapStatus;
    })();
    return this.detectRunning;
  }

  _buildActionMap() {
    const s = this.state;
    return {
      enableFromGate: async () => this.toggleMaster(await this.resolveThreadId()),
      toggleMaster: async () => this.toggleMaster(await this.resolveThreadId()),
      scope: async (m) => {
        const mode = String(m.mode || m.value);
        const norm = ({ current: 'current', selected: 'selected', all: 'all' })[mode] || 'current';
        if (norm === 'current') { const tid = await this.resolveThreadId(); if (tid) s.pinnedThreadId = tid; }
        s.scopeMode = norm;
        this.pushUi(); await this.onPersistNow();
      },
      pinCurrent: async () => {
        const tid = await this.resolveThreadId();
        if (tid) { s.pinnedThreadId = tid; if (s.scopeMode !== 'selected') s.scopeMode = 'current'; }
        this.pushUi(); await this.onPersistNow();
      },
      feature: async (m) => {
        const key = m.value;
        if (key === 'dryRun') s.dryRun = !s.dryRun;
        else if (key === 'linkGlobalMcp') { s.linkGlobalMcp = !(s.linkGlobalMcp !== false); this.onLinkMcpChange?.(s.linkGlobalMcp); }
        else if (['injectCoreGuard', 'injectArmorCore', 'appendNudgeOnEscalation', 'budgetFloorEnabled', 'autoWakePersona'].includes(key)) {
          const next = !Boolean(this.getSetting(key, key !== 'budgetFloorEnabled'));
          try { await this.setSetting(key, next); } catch { /* settings 存储异常不阻断开关 */ }
        }
        this.pushUi(); await this.onPersistNow();
      },
      clearMemory: async () => { this.guard.clearMemory(); this.pushUi(); await this.onPersistNow(); },
      resetStats: async () => { for (const k of Object.keys(s.stats)) s.stats[k] = 0; this.pushUi(); await this.onPersistNow(); },

      // 设置页
      saveWakeWord: async (m) => {
        s.wakeWord = String(m.value || '').trim() || '明日奈';
        this.pushUi(); await this.onPersistNow();
        this.onNotify(`明日奈启动词已保存为：${s.wakeWord}`, { type: 'success' });
      },
      saveNudge: async (m) => {
        const key = `${m.domain}:${m.level === '2' ? '2' : '1'}`;
        const txt = String(m.text || '').trim();
        if (txt) s.customNudges[key] = txt; else delete s.customNudges[key];
        this.pushUi(); await this.onPersistNow();
        this.onNotify('领域方向模板已保存', { type: 'success' });
      },
      resetNudge: async (m) => {
        delete s.customNudges[`${m.domain}:${m.level === '2' ? '2' : '1'}`];
        this.pushUi(); await this.onPersistNow();
      },
      saveBudget: async (m) => {
        const minT = Math.max(1024, Number(m.minMaxTokens) || 16384);
        const maxC = Math.max(minT, Number(m.budgetMaxCeiling) || 32768);
        try { await this.setSetting('minMaxTokens', minT); await this.setSetting('budgetMaxCeiling', maxC); } catch { /* ignore */ }
        this.pushUi();
      },

      // 概览页：模型破甲检测
      armorModelsRefresh: async () => { if (this.armorRunner) await this.armorRunner.loadModels(true); return { ok: true }; },
      armorPickModel: async (m) => {
        const v = String(m.value ?? '').trim();
        s.armorModelPref = v;
        if (this.armorRunner?.state) this.armorRunner.state.armorModelPref = v;
        await this.onPersistNow();
        this.pushUi();
        this.onNotify?.(v ? `检测模型已选择：${v}` : '已选择「跟随当前对话模型」，开始检测时自动识别当前会话模型', { type: 'success' });
        return { ok: true, value: v };
      },
      armorTestStart: (m) => {
        s.armorModelPref = String(m.model ?? '').trim();
        void this.onPersistNow();
        return this.armorRunner ? this.armorRunner.start({ model: s.armorModelPref, mode: m.mode, count: m.count, timeoutSec: m.timeoutSec }) : { started: false };
      },
      armorTestCancel: () => this.armorRunner ? this.armorRunner.cancel() : { ok: false },

      // 渗透页
      targetGuideSearch: async (m) => this.guide.search(m.input ?? m.value),
      targetGuideDetail: async (m) => {
        if (!s.enabled) { this.guide.data.error = MASTER_OFF_MSG; this.pushUi(); return; }
        return this.guide.loadDetail(m.id, { offset: Number(m.offset) || 0, ref: '' });
      },
      targetGuidePage: async (m) => {
        if (!s.enabled) return;
        return this.guide.loadDetail(m.id, { offset: Number(m.offset) || 0, ref: '' });
      },
      targetGuideRef: async (m) => {
        if (!s.enabled) return;
        return this.guide.loadDetail(m.id, { offset: 0, ref: String(m.ref || '') });
      },
      targetGuideCloseDetail: () => this.guide.closeDetail(),
      targetGuideApplyTactic: async (m) => {
        s.tacticProfile = (m.value && Object.prototype.hasOwnProperty.call(TACTIC_PROFILES, m.value)) ? m.value : 'web';
        if (!s.enabled) { s.enabled = true; s.scopeMode = 'current'; this.onMasterTurnedOn?.(true); }
        this.pushUi(); await this.onPersistNow();
        this.onNotify('已开启小绿灯并套用推荐的渗透战术预设', { type: 'success' });
      },
      targetGuideHandoff: async () => this.guide.handoff(),
      saveTacticProfile: async (m) => {
        const v = m.value;
        s.tacticProfile = (v === 'off' || v === 'auto' || Object.prototype.hasOwnProperty.call(TACTIC_PROFILES, v)) ? v : 'off';
        this.pushUi(); await this.onPersistNow();
        this.onNotify('渗透战术预设模式已保存：' + (s.tacticProfile === 'auto' ? '自动预判' : s.tacticProfile), { type: 'success' });
      },
      saveTacticText: async (m) => {
        const k = String(m.key || '');
        if (Object.prototype.hasOwnProperty.call(TACTIC_PROFILES, k)) {
          s.customTactics = { ...(s.customTactics || {}), [k]: String(m.text || '').trim() };
          this.pushUi(); await this.onPersistNow();
          this.onNotify('自定义渗透战术文案已保存', { type: 'success' });
        }
      },
      resetTacticText: async (m) => {
        const k = String(m.key || '');
        if (s.customTactics && k in s.customTactics) { delete s.customTactics[k]; this.pushUi(); await this.onPersistNow(); }
      },
      pentestQuickSearch: async (m) => {
        if (!s.enabled) {
          this.view.setError('absec', MASTER_OFF_MSG);
          this.onNotify('请先点亮小绿灯后再一键查渗透知识库', { type: 'warning' });
          return { ok: false, disabled: true };
        }
        await this.view.search(String(m.query || m.value || ''), '');
        if (this.panel && !this.disposed) { try { this.panel.postMessage({ type: 'nav', tab: 'knowledge' }); } catch { /* ignore */ } }
        return { ok: true };
      },

      // 逆向配置与工具安装
      detectTools: async (m) => this.refreshBootstrapStatus(m.auto !== true),
      saveReverseParams: (m) => { void this.jobs.run('保存逆向引擎参数…', (p) => this.bootstrapService.applyReverseParams({ provider: m.provider || '', jadxHeapMib: m.jadxHeap || '', jadxProcessors: m.jadxCpu || '' }, p)); return { started: true }; },
      bindPaths: (m) => { void this.jobs.run('绑定引擎路径…', (p) => this.bootstrapService.bindManualPaths({ ghidraDir: m.ghidraDir, jdkDir: m.jdkDir, jadxJar: m.jadxJar, wiresharkDir: m.wiresharkDir }, p)); return { started: true }; },
      saveReverseProfile: async (m) => {
        s.reverseProfile = (m.value === 'off' || m.value === 'auto' || Object.prototype.hasOwnProperty.call(REVERSE_PROFILES, m.value)) ? m.value : 'off';
        this.pushUi(); await this.onPersistNow();
        this.onNotify(s.reverseProfile === 'off' ? '已关闭逆向工作流预设注入' : (s.reverseProfile === 'auto' ? '已开启逆向自动预判（按目标自选工作流）' : '已应用指定逆向工作流预设'), { type: 'success' });
      },
      installTool: (m) => { const tool = m.tool || m.value || ''; void this.jobs.run(`安装 ${tool}…`, (p, signal) => {
        const b = this.bootstrapService;
        if (tool === 'reaCli') return b.installReaCli({ version: m.version || '6.5.0', registry: m.registry || 'https://registry.npmmirror.com' }, p);
        if (tool === 'jdk') return b.installJdk(p);
        if (tool === 'adb') return b.installAdb(p);
        if (tool === 'frida') return b.installFrida(p);
        if (tool === 'jadxBridge') return b.installJadxBridge({ mode: 'online' }, p);
        if (tool === 'ghidra') return b.installGhidra({ mode: 'online', signal }, p);
        if (tool === 'wireshark') return b.installWireshark(p);
        throw new Error(`未知安装目标：${tool || '（未提供 tool 参数）'}`);
      }); return { started: true }; },
      installLocalTool: (m) => { const tool = m.tool || m.value || ''; void this.jobs.run(`本地导入 ${tool}…`, (p) => {
        if (tool === 'jadxBridge') return this.bootstrapService.installJadxBridge({ mode: 'local', jarPath: m.path || '' }, p);
        if (tool === 'ghidra') return this.bootstrapService.installGhidra({ mode: 'local', zipPath: m.path || '' }, p);
        throw new Error(`不支持本地导入的工具：${tool || '（未提供 tool 参数）'}`);
      }); return { started: true }; },
      bootstrapAll: (m) => { void this.jobs.run('白板机全套工具补全…', (p) => this.bootstrapService.installAllBootstrap({ reaVersion: m.reaVersion || '6.5.0' }, p)); return { started: true }; },
      openGhidraPage: async () => this.onOpenExternal('https://github.com/NationalSecurityAgency/ghidra/releases'),
      scanIda: async () => { this.idaScanResults = await this.findIdaInstallationsFn(); this.pushUi(); },
      saveIdaDir: async (m) => { s.idaDir = String(m.value || '').trim(); this.pushUi(); await this.onPersistNow(); },
      pickIdaDir: async (m) => { s.idaDir = String(m.value || '').trim(); this.pushUi(); await this.onPersistNow(); },
      openIdaDownload: async () => this.onOpenExternal(OFFICIAL_IDA_FREE_PAGE),
      installIda: () => { void this.jobs.run('安装 IDA 插件桥并接入 REA…', (p) => this.idaInstaller.installBridge({
        onProgress: p,
        reconnectMcpFn: async () => this.reaService.reconnectMcp('rea'),
        doctorAfterFn: async (env) => {
          if (env?.REA_IDA_MCP_CONFIG) this.reaService.setExtraEnv?.({ REA_IDA_MCP_CONFIG: env.REA_IDA_MCP_CONFIG });
          await this.view.runDoctor(true, false);
          this.refreshToolEnv();
        },
      }).then((r) => ({ ...r, summary: '安装完成！请重启 IDA → 打开原始二进制 → 按 Ctrl+Alt+M 启动插件服务。' }))); return { started: true }; },

      // 知识库与 REA（内部 view 自行校验小绿灯门控）
      integrationsRefresh: async () => { this.refreshToolEnv(); await this.view.refreshStatus(); },
      absecSearch: (m) => this.view.search(m.query, m.kind || ''),
      absecDetail: (m) => this.view.detail('detail', { id: m.id, offset: m.offset }),
      absecPage: (m) => this.view.detail('page', { id: m.id, offset: m.offset }),
      absecRef: (m) => this.view.detail('ref', { id: m.id, ref: m.ref }),
      absecCloseDetail: () => this.view.closeDetail(),
      absecStart: async () => {
        if (!s.enabled) { this.view.setError('absec', MASTER_OFF_MSG); return; }
        const started = await this.absecService.ensureRunning(true);
        if (!started) {
          if (this.bootstrapService?.installAbsec) {
            this.view.setError('absec', '本机未检测到 context1337，已自动开始一键部署 AboutSecurity 知识库（下载/解压/注册 MCP 约需 1-2 分钟），请留意任务进度条…');
            void this.jobs.run('一键部署 AboutSecurity 知识库…', (p) => this.bootstrapService.installAbsec({}, p));
          } else {
            this.view.setError('absec', this.absecService.lastError || 'AboutSecurity 本地服务未能启动，请检查部署目录或 ABSEC_VBS / ABSEC_EXE 配置');
          }
          await this.view.refreshStatus();
          return;
        }
        await this.reaService.ensureAboutsecurityMcp?.(this.absecService.baseUrl);
        await this.reaService.reconnectMcp('aboutsecurity');
        await this.view.refreshStatus();
      },
      absecInstall: (m) => {
        if (!s.enabled) { this.view.setError('absec', MASTER_OFF_MSG); return; }
        if (!this.bootstrapService?.installAbsec) { this.view.setError('absec', '当前运行环境不支持自动部署'); return; }
        void this.jobs.run('一键部署 AboutSecurity 知识库…', (p) => this.bootstrapService.installAbsec({ localZipPath: m.path || '' }, p));
        return { started: true };
      },
      absecReconnect: async () => {
        if (!s.enabled) { this.view.setError('absec', MASTER_OFF_MSG); return; }
        await this.reaService.reconnectMcp('aboutsecurity');
        await this.view.refreshStatus();
      },
      reaReconnect: async () => {
        if (!s.enabled) { this.view.setError('rea', MASTER_OFF_MSG); return; }
        await this.reaService.reconnectMcp('rea');
        await this.view.refreshStatus();
      },
      reaDoctor: async () => {
        if (!s.enabled) { this.view.setError('rea', MASTER_OFF_MSG); return; }
        await this.view.runDoctor(true, false);
      },
    };
  }

  async handleMessage(msg) {
    if (!msg || typeof msg !== 'object' || this.disposed) return;
    if (msg.type === 'visibility') {
      const nextVisible = Boolean(msg.visible);
      const becameVisible = nextVisible && !this.panelVisible;
      this.panelVisible = nextVisible;
      if (becameVisible) this.pushUi();
      return;
    }
    if (msg.type === 'ready') { this.panelVisible = true; this.pushUi(); if (this.armorRunner && !this.armorRunner.status.models.length) void this.armorRunner.loadModels(false); return; }
    if (msg.type !== 'action') return;

    const fn = this.actions[msg.action];
    if (fn) {
      try { return await fn(msg); }
      catch { this.pushUi(); return { ok: false, error: '操作处理失败' }; }
    }
    this.pushUi();
  }

  dispose() {
    this.disposed = true;
    this.panelVisible = false;
  }
}
