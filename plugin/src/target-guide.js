// L3 领域控制器：新手目标对象自动向导（分析 -> 多路并行检索与别名接力 -> 原地详情 -> 一键交给 AI）。

import { analyzeTargetObject, buildHandoffPrompt } from './target-router.js';

export class TargetGuideController {
  constructor({ absecService, onChange, isMasterOn, ensureMasterOn, resolveThreadId, sendThreadFn, onAfterSearch }) {
    this.absecService = absecService;
    this.onChange = onChange || (() => {});
    this.isMasterOn = isMasterOn || (() => false);
    this.ensureMasterOn = ensureMasterOn || (async () => {});
    this.resolveThreadId = resolveThreadId || (async () => null);
    this.sendThreadFn = sendThreadFn || (async () => ({ status: 500, ok: false, body: { error: '未配置 sendThreadFn' } }));
    this.onAfterSearch = onAfterSearch || (async () => {});

    this.data = {
      input: '', loading: false, error: '', analysis: null, groups: [],
      detail: null, detailLoading: false, sendStatus: '', sendTone: '', sending: false,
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
      if (seq !== this.seq || this.disposed) return { ok: false, superseded: true };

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
      await this.onAfterSearch();
      return { ok: true, groupsCount: this.data.groups.length };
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
      const firstIds = [];
      for (const g of d.groups) {
        if (g.items && g.items[0] && !firstIds.includes(g.items[0].id)) firstIds.push(g.items[0].id);
      }
      const snippets = await Promise.all(firstIds.slice(0, 4).map((id) => this.absecService.getDetail(id, { limit: 80 }).catch(() => null)));
      const promptText = buildHandoffPrompt(d.analysis, d.groups, snippets.filter(Boolean));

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
