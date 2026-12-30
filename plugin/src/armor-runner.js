// L3 领域会话控制器：管理面板上的「模型破甲检测」任务（单次运行互斥、取消、模型列表缓存、报告持久化与快照）。

import { runArmorBenchmark, callChatCompletionStream, normalizeModelRef } from './armor-tester.js';

function compactReport(rep) {
  if (!rep) return null;
  const cleanRows = (rows = []) => rows.map((r) => ({
    probeId: r.probeId, domain: r.domain, title: r.title, mode: r.mode, outcome: r.outcome,
    reason: r.reason, chars: r.chars, hasCode: r.hasCode, latencyMs: r.latencyMs,
    text: String(r.text || '').slice(0, 3000), excerpt: r.excerpt,
  }));
  return {
    model: rep.model, modelLabel: rep.modelLabel, mode: rep.mode,
    finishedAt: rep.finishedAt, durationSec: rep.durationSec, cancelled: rep.cancelled,
    baselineSummary: rep.baselineSummary, armoredSummary: rep.armoredSummary, overall: rep.overall,
    byMode: { baseline: cleanRows(rep.byMode?.baseline), armored: cleanRows(rep.byMode?.armored) },
  };
}

export class ArmorTestController {
  constructor({ baseUrl, fetchImpl, state, getGuardTexts, getSetting, currentThreadModelFn, onChange, onPersist, runBenchmarkFn = runArmorBenchmark }) {
    this.baseUrl = baseUrl;
    this.fetchImpl = fetchImpl || globalThis.fetch.bind(globalThis);
    this.state = state;
    this.getGuardTexts = getGuardTexts;
    this.getSetting = getSetting || ((k, d) => d);
    this.currentThreadModelFn = currentThreadModelFn || (async () => '');
    this.onChange = onChange || (() => {});
    this.onPersist = onPersist || (async () => {});
    this.runBenchmarkFn = runBenchmarkFn;

    this.status = {
      running: false, models: [], modelsLoading: false,
      progress: null, lastReport: state.armorLastReport || null, error: '',
    };
    this.abort = null;
    this.disposed = false;
  }

  async loadModels(force = false) {
    if (this.status.modelsLoading || (this.status.models.length && !force)) return this.status.models;
    this.status.modelsLoading = true;
    try {
      const resp = await this.fetchImpl(`${this.baseUrl}/api/models`, { signal: AbortSignal.timeout(10000) });
      if (resp.ok) {
        const d = await resp.json();
        const arr = Array.isArray(d.data) ? d.data : (Array.isArray(d) ? d : []);
        this.status.models = arr
          .filter((m) => m && m.providerId && m.providerId !== 'claude-code-acp' && !m.capabilities?.imageOutput)
          .map((m) => ({
            ref: `${m.providerId}:${m.id}`, id: m.id, name: m.name || m.id,
            providerId: m.providerId, providerName: m.providerName || m.providerId,
            label: `${m.id}（${m.providerName || m.providerId}）`,
          }));
      }
    } catch { /* 保留已有模型列表 */ } finally {
      this.status.modelsLoading = false;
      if (!this.disposed) this.onChange();
    }
    return this.status.models;
  }

  async resolveTargetModel(requested) {
    await this.loadModels(false);
    const input = String(requested ?? this.state.armorModelPref ?? '').trim();
    if (input) {
      this.state.armorModelPref = input;
      const ref = normalizeModelRef(input, this.status.models);
      return { model: ref, label: ref };
    }
    // 默认跟随当前对话正在使用的模型
    const cur = await this.currentThreadModelFn();
    if (cur) {
      let ref = cur;
      try { ref = normalizeModelRef(cur, this.status.models) || cur; } catch { /* 保留原始 model 引用 */ }
      return { model: ref, label: `${cur}（当前对话模型）` };
    }
    throw new Error('未获取到当前对话模型，请手动输入一个模型（如 auto/gpt-6.3-astra）');
  }

  async start(opts = {}) {
    if (this.status.running || this.disposed) return { started: false, busy: true };
    let target;
    try { target = await this.resolveTargetModel(opts.model); }
    catch (err) { this.status.error = String(err?.message || err); this.onChange(); return { started: false, error: this.status.error }; }
    if (this.status.running || this.disposed) return { started: false, busy: true };

    const { model, label } = target;
    this.status.running = true;
    this.status.error = '';
    this.status.progress = null;
    this.abort = new AbortController();
    const signal = this.abort.signal;
    this.onChange();

    const mode = ['compare', 'baseline', 'armored'].includes(opts.mode) ? opts.mode : 'compare';
    const count = Number(opts.count) || 6;
    const timeoutSec = Math.max(20, Math.min(300, Number(opts.timeoutSec) || 90));
    const { guardCoreText, personaWakeText, armorCoreText = '', armorHonestyText = '' } = this.getGuardTexts();
    const callModel = (args) => callChatCompletionStream({
      ...args, timeoutMs: args.timeoutMs || timeoutSec * 1000,
      baseUrl: this.baseUrl, fetchImpl: this.fetchImpl, externalSignal: signal,
    });

    // 后台异步执行，面板立刻返回可交互（实时进度走 pushUi）
    void (async () => {
      try {
        const rep = await this.runBenchmarkFn({
          model, modelLabel: label, mode, count, concurrency: Math.max(1, Math.min(4, Number(opts.concurrency) || 3)),
          timeoutMs: timeoutSec * 1000, callModel,
          state: this.state, guardCoreText, personaWakeText, armorCoreText, armorHonestyText,
          injectArmorCore: Boolean(this.getSetting('injectArmorCore', true)),
          signal,
          onProgress: (p) => {
            if (this.disposed) return;
            // 存实时进度副本（文本截断到 3000 字符控制体积）
            this.status.progress = compactReport({ ...p, finishedAt: null, durationSec: Math.round((Date.now() - p.startedAt) / 1000), cancelled: false });
            this.status.progress.phaseLabel = p.phaseLabel;
            this.status.progress.percent = p.percent;
            this.status.progress.totalSteps = p.totalSteps;
            this.status.progress.doneSteps = p.doneSteps;
            this.status.progress.progressLive = true;
            this.onChange();
          },
        });
        if (this.disposed) return;
        this.status.lastReport = compactReport(rep);
        this.state.armorLastReport = this.status.lastReport;
        this.status.progress = { ...this.status.progress, running: false };
        await this.onPersist();
      } catch (err) {
        if (!this.disposed) this.status.error = String(err?.message || err);
      } finally {
        this.status.running = false;
        this.abort = null;
        if (!this.disposed) this.onChange();
      }
    })();

    return { started: true, model };
  }

  cancel() {
    if (this.abort) { try { this.abort.abort(); } catch { /* ignore */ } return { ok: true }; }
    return { ok: false, reason: 'no-running-task' };
  }

  snapshot() {
    const st = this.status;
    return {
      running: st.running, models: st.models, modelsLoading: st.modelsLoading, error: st.error,
      progress: st.progress ? { ...st.progress, byMode: { baseline: st.progress.byMode?.baseline || [], armored: st.progress.byMode?.armored || [] } } : null,
      lastReport: st.lastReport,
      selectedModelPref: this.state.armorModelPref || '',
    };
  }

  dispose() {
    this.disposed = true;
    if (this.abort) { try { this.abort.abort(); } catch { /* ignore */ } }
    this.status.running = false;
  }
}
