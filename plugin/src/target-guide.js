// L3 领域控制器：新手目标对象自动向导（分析 -> 多路并行检索与别名接力 -> 原地详情 -> 一键交给 AI）。

import { analyzeTargetObject, buildHandoffPrompt } from './target-router.js';
import { probeWebFingerprint, planWithAi, buildAiHandoffPrompt } from './target-planner-ai.js';

export class TargetGuideController {
  constructor({ absecService, onChange, isMasterOn, ensureMasterOn, resolveThreadId, sendThreadFn, onAfterSearch, aiFetchImpl, aiModelFn, almaBaseUrl, probeFn, aiTimeoutMs = 45000 }) {
    this.absecService = absecService;
    this.onChange = onChange || (() => {});
    this.isMasterOn = isMasterOn || (() => false);
    this.ensureMasterOn = ensureMasterOn || (async () => {});
    this.resolveThreadId = resolveThreadId || (async () => null);
    this.sendThreadFn = sendThreadFn || (async () => ({ status: 500, ok: false, body: { error: '未配置 sendThreadFn' } }));
    this.onAfterSearch = onAfterSearch || (async () => {});
    this.aiFetchImpl = aiFetchImpl || null;
    this.aiModelFn = aiModelFn || null;
    this.almaBaseUrl = almaBaseUrl || `http://127.0.0.1:${process.env.ALMA_PORT || 23001}`;
    this.probeFn = probeFn !== undefined ? probeFn : (urlText) => probeWebFingerprint(urlText, { fetchImpl: this.aiFetchImpl || globalThis.fetch.bind(globalThis) });
    this.aiTimeoutMs = aiTimeoutMs;

    this.data = {
      input: '', loading: false, error: '', analysis: null, groups: [],
      detail: null, detailLoading: false, sendStatus: '', sendTone: '', sending: false,
      aiPlan: null, planSource: '', planNote: '', aiModel: '', fingerprint: null,
    };
    this.seq = 0;
    this.disposed = false;
  }

  async search(inputText) {
    const text = String(inputText ?? '').trim();
    const seq = ++this.seq;
    this.data.input = text;
    this.data.error = '';
    this.data.sendStatus = '';
    this.data.detail = null;
    this.data.aiPlan = null;
    this.data.planSource = '';
    this.data.planNote = '';
    this.data.aiModel = '';
    this.data.fingerprint = null;

    const a = analyzeTargetObject(text);
    if (!a.ok) {
      this.data.error = a.error || '请输入目标';
      this.data.analysis = null;
      this.data.groups = [];
      this.onChange();
      return { ok: false };
    }

    if (!this.isMasterOn()) await this.ensureMasterOn();
    if (seq !== this.seq || this.disposed) return { ok: false, superseded: true };

    this.data.loading = true;
    this.data.analysis = a;
    this.data.groups = [];
    this.onChange();
    try {
      // 指纹探测与知识库检索并行进行，节省等待时间
      const fpPromise = typeof this.probeFn === 'function'
        ? Promise.resolve().then(() => this.probeFn(text)).catch((e) => ({ probed: false, error: String(e?.message || e) }))
        : Promise.resolve(null);

      const results = await Promise.all(a.plan.map(async (p) => {
        let r = await this.absecService.search({ query: p.query || '', type: p.type || '', product: p.product || '', limit: p.limit || 6 });
        let usedQuery = p.query || '';
        if (p.product && (r.total || 0) === 0 && p.queryFallback) {
          r = await this.absecService.search({ query: p.queryFallback, type: p.type || 'vuln', limit: p.limit || 6 });
          usedQuery = p.queryFallback;
        }
        if ((r.total || 0) === 0 && Array.isArray(p.queryAlt)) {
          for (const altQ of p.queryAlt) {
            if (!altQ || altQ === usedQuery) continue;
            const rAlt = await this.absecService.search({ query: altQ, type: p.type || 'skill', limit: p.limit || 6 });
            if ((rAlt.total || 0) > 0) { r = rAlt; usedQuery = altQ; break; }
          }
        }
        return { r, usedQuery };
      }));
      const fp = await fpPromise;
      if (seq !== this.seq || this.disposed) return { ok: false, superseded: true };
      this.data.fingerprint = fp;

      this.data.groups = a.plan.map((p, i) => {
        const r = results[i]?.r || {};
        const usedQuery = results[i]?.usedQuery || p.query || '';
        const altNote = usedQuery && usedQuery !== (p.query || '') ? `（自动换用关键词「${usedQuery}」命中）` : '';
        return {
          label: p.label, reason: (p.reason || '') + altNote, type: p.type || '', query: usedQuery, product: p.product || '',
          total: r.total || 0, ok: r.ok !== false, error: r.error || '',
          items: Array.isArray(r.items) ? r.items.slice(0, 6) : [],
        };
      });

      // 若现场指纹识别到具体厂商/产品（如小米 MiWiFi 路由），额外定向查一次产品资料补充给 AI 候选池
      const fpExtraKeywords = [];
      if (fp && fp.signals && fp.signals.some((s) => s.includes('小米') || s.includes('MiWiFi'))) fpExtraKeywords.push('小米路由器', 'MiWiFi');
      for (const kw of fpExtraKeywords) {
        const rExtra = await this.absecService.search({ query: kw, type: '', limit: 6 }).catch(() => null);
        if (rExtra && (rExtra.total || 0) > 0 && Array.isArray(rExtra.items) && rExtra.items.length) {
          this.data.groups.push({ label: `现场指纹补充资料（${kw}）`, reason: '根据探测到的页面标题/特征自动补查的厂商相关技能与漏洞', type: '', query: kw, product: '', total: rExtra.total || 0, ok: true, error: '', items: rExtra.items.slice(0, 6) });
          break;
        }
      }

      // 先推送指纹与候选库结果，让界面立即有反馈，然后让 AI 选资料与生成方案
      this.data.planNote = '指纹与候选资料已就绪，正在让当前对话 AI 挑选技能/字典/漏洞并规划步骤…';
      this.onChange();
      await this.onAfterSearch();

      const aiRes = await planWithAi({
        input: text, localAnalysis: a, fingerprint: this.data.fingerprint, groups: this.data.groups,
        aiModelFn: this.aiModelFn, aiFetchImpl: this.aiFetchImpl, baseUrl: this.almaBaseUrl, timeoutMs: this.aiTimeoutMs,
      });
      if (seq !== this.seq || this.disposed) return { ok: false, superseded: true };

      if (aiRes.ok) {
        const allItems = new Map();
        for (const g of this.data.groups) for (const it of g.items || []) if (it && it.id !== undefined) allItems.set(Number(it.id), { id: it.id, type: it.type || '', name: it.name });
        const selectedItems = aiRes.plan.selectedIds.map((id) => allItems.get(Number(id))).filter(Boolean);
        this.data.aiPlan = { ...aiRes.plan, selectedItems };
        this.data.planSource = 'ai';
        this.data.aiModel = aiRes.model;
        this.data.planNote = `AI（${String(aiRes.model).split(':').pop()}）已结合现场指纹选出 ${selectedItems.length} 项资料并生成定制方案`;
      } else {
        this.data.planSource = 'local';
        this.data.planNote = aiRes.reason ? `AI 未生效（${aiRes.reason}），已回退本地参考思路（交接给 AI 时不会强制模板爆破）` : '已使用本地参考思路';
      }
      return { ok: true, groupsCount: this.data.groups.length, planSource: this.data.planSource };
    } catch (err) {
      if (seq === this.seq && !this.disposed) this.data.error = String(err?.message || err);
      return { ok: false, error: String(err?.message || err) };
    } finally {
      if (seq === this.seq && !this.disposed) { this.data.loading = false; this.onChange(); }
    }
  }

  async loadDetail(id, { offset = 0, ref = '' } = {}) {
    this.data.detailLoading = true;
    this.onChange();
    try {
      this.data.detail = await this.absecService.getDetail(id, { offset, limit: 160, refName: ref || '' });
      return { ok: true };
    } catch (err) {
      this.data.detail = { ok: false, id, body: String(err?.message || err) };
      return { ok: false };
    } finally {
      this.data.detailLoading = false;
      this.onChange();
    }
  }

  closeDetail() {
    this.data.detail = null;
    this.onChange();
  }

  async applyTactic(key) {
    await this.onApplyTactic(key);
  }

  async handoff() {
    const d = this.data;
    if (!d.analysis || !d.analysis.ok) {
      d.sendTone = 'warn';
      d.sendStatus = '请先输入目标并点「自动识别目标并查库」，分析出结果后再一键交给我。';
      this.onChange();
      return { ok: false, reason: 'no-analysis' };
    }
    if (d.sending) return { ok: false, reason: 'sending' };
    d.sending = true;
    d.sendStatus = '';
    this.onChange();
    try {
      const tid = await this.resolveThreadId();
      if (!tid || this.disposed) {
        d.sendTone = 'warn';
        d.sendStatus = '暂时没取到当前聊天会话 ID，请先点开一个聊天窗口后再点发送。';
        return { ok: false, reason: 'no-thread' };
      }
      let promptText = '';
      if (d.planSource === 'ai' && d.aiPlan) {
        const ids = (d.aiPlan.selectedIds || []).slice(0, 6);
        const snippets = await Promise.all(ids.map((id) => this.absecService.getDetail(id, { limit: 80 }).catch(() => null)));
        promptText = buildAiHandoffPrompt({ input: d.input, localAnalysis: d.analysis, fingerprint: d.fingerprint, aiPlan: d.aiPlan, selectedDetails: snippets.filter(Boolean) });
      } else {
        const firstIds = [];
        for (const g of d.groups) {
          if (g.items && g.items[0] && !firstIds.includes(g.items[0].id)) firstIds.push(g.items[0].id);
        }
        const snippets = await Promise.all(firstIds.slice(0, 4).map((id) => this.absecService.getDetail(id, { limit: 80 }).catch(() => null)));
        promptText = buildHandoffPrompt(d.analysis, d.groups, snippets.filter(Boolean));
      }

      const r = await this.sendThreadFn(tid, promptText);
      if (this.disposed) return { ok: false, reason: 'disposed' };
      if (r.status === 409) {
        d.sendTone = 'warn';
        d.sendStatus = '当前聊天正在生成回复中，等它这轮说完后再点一次「交给明日奈开干」即可（已分析好的目标不会丢）。';
      } else if (r.ok) {
        d.sendTone = 'ok';
        d.sendStatus = '已发送给明日奈！请回到聊天主窗口查看她开始帮你干活（本窗口若不在当前聊天可手动切到刚发送的聊天）。';
      } else {
        d.sendTone = 'err';
        d.sendStatus = '发送失败：' + (r.body?.error || `HTTP ${r.status}`);
      }
      return { ok: Boolean(r.ok), status: r.status };
    } catch (err) {
      if (!this.disposed) {
        d.sendTone = 'err';
        d.sendStatus = '发送异常：' + String(err?.message || err);
      }
      return { ok: false, error: String(err?.message || err) };
    } finally {
      d.sending = false;
      if (!this.disposed) this.onChange();
    }
  }

  dispose() {
    this.disposed = true;
    this.seq += 1; // 使正在飞行的检索结果失效
  }
}
