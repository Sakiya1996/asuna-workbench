// L3 视图状态层：面板知识库页与 REA 页的状态、判分无关的搜索/详情防乱序控制。
// 与守卫 domain/scope 逻辑完全解耦，只由小绿灯总开关 state.enabled 决定可用性。

export const MASTER_OFF_MSG = '小绿灯未开启：请先点亮底部状态栏的「工作台小绿灯」后再使用知识库 / REA 功能';

export class IntegrationsView {
  constructor({ absecService, reaService, isEnabled, onUpdate }) {
    this.absecService = absecService;
    this.reaService = reaService;
    this.isEnabled = isEnabled || (() => false);
    this.onUpdate = onUpdate || (() => {}); // (alwaysPush:boolean) => void

    this.absecStatus = { online: false, mcpConnected: false, mcpToolCount: 0, stats: null };
    this.reaStatus = { mcpConnected: false, mcpToolCount: 0, cliVersion: '', doctor: null, doctorLoading: false, doctorError: '', doctorCheckedAtText: '' };
    this.absecSearch = {
      query: '', type: '', items: [], total: 0, loading: false, error: '',
      detail: null, detailLoading: false, currentSkillId: null,
    };
    this.searchSeq = 0;
    this.detailSeq = 0;
    this.disposed = false;
  }

  async refreshStatus() {
    try {
      const [abst, mcp] = await Promise.all([this.absecService.getStatus(), this.reaService.getAlmaMcpStatus()]);
      if (this.disposed) return;
      this.absecStatus.online = Boolean(abst.online);
      this.absecStatus.stats = abst.stats || null;
      this.absecStatus.mcpConnected = Boolean(mcp.aboutsecurity?.connected);
      this.absecStatus.mcpToolCount = mcp.aboutsecurity?.toolCount || 0;
      this.reaStatus.mcpConnected = Boolean(mcp.rea?.connected);
      this.reaStatus.mcpToolCount = mcp.rea?.toolCount || 0;
      if (!this.reaStatus.cliVersion) this.reaStatus.cliVersion = await this.reaService.getCliVersion();
    } catch { /* 外部服务暂不可达时保持上一次状态 */ }
    if (!this.disposed) this.onUpdate(false);
  }

  async runDoctor(force = false, checkMaster = false) {
    if (this.reaStatus.doctorLoading) return;
    if (this.reaStatus.doctor && !force) return;
    if (checkMaster && !this.isEnabled()) { this.reaStatus.doctorError = MASTER_OFF_MSG; this.onUpdate(true); return; }
    this.reaStatus.doctorLoading = true;
    this.reaStatus.doctorError = '';
    this.onUpdate(true);
    try {
      this.reaStatus.doctor = await this.reaService.runDoctor(true);
      this.reaStatus.doctorCheckedAtText = new Date().toLocaleTimeString('zh-CN', { hour12: false });
    } catch (err) {
      this.reaStatus.doctorError = err?.message || String(err);
    } finally {
      this.reaStatus.doctorLoading = false;
      if (!this.disposed) this.onUpdate(true);
    }
  }

  async search(query, type) {
    if (!this.isEnabled()) { this.absecSearch.error = MASTER_OFF_MSG; this.onUpdate(true); return; }
    const seq = ++this.searchSeq;
    this.absecSearch.query = String(query ?? '');
    this.absecSearch.type = type || '';
    this.absecSearch.loading = true;
    this.absecSearch.error = '';
    this.onUpdate(true);
    try {
      const res = await this.absecService.search({ query: this.absecSearch.query, type: this.absecSearch.type, limit: 16 });
      if (seq !== this.searchSeq || this.disposed) return;
      this.absecSearch.items = res.items || [];
      this.absecSearch.total = res.total || 0;
      this.absecSearch.error = res.ok === false ? (res.error || '检索失败') : '';
      if (res.ok && !this.absecStatus.online) await this.reaService.reconnectMcp('aboutsecurity');
      await this.refreshStatus();
    } catch (err) {
      if (seq === this.searchSeq && !this.disposed) this.absecSearch.error = String(err?.message || err);
    } finally {
      if (seq === this.searchSeq && !this.disposed) { this.absecSearch.loading = false; this.onUpdate(true); }
    }
  }

  async detail(kind, payload = {}) {
    if (!this.isEnabled()) { this.absecSearch.error = MASTER_OFF_MSG; this.onUpdate(true); return; }
    const id = payload.id ?? this.absecSearch.currentSkillId;
    if (!id) return;
    const seq = ++this.detailSeq;
    this.absecSearch.detailLoading = true;
    this.onUpdate(true);
    try {
      const opts = kind === 'ref' ? { refName: payload.ref || '' } : { offset: Number(payload.offset) || 0, limit: 160 };
      const d = await this.absecService.getDetail(id, opts);
      if (seq !== this.detailSeq || this.disposed) return;
      this.absecSearch.detail = d;
      if (d.type === 'skill' && !d.isReference) this.absecSearch.currentSkillId = d.id;
    } catch (err) {
      if (seq === this.detailSeq && !this.disposed) this.absecSearch.detail = { ok: false, id, body: String(err?.message || err) };
    } finally {
      if (seq === this.detailSeq && !this.disposed) { this.absecSearch.detailLoading = false; this.onUpdate(true); }
    }
  }

  closeDetail() {
    this.detailSeq += 1; // 使进行中的详情请求失效
    this.absecSearch.detail = null;
    this.absecSearch.detailLoading = false;
    this.onUpdate(true);
  }

  setError(service, msg) {
    if (service === 'rea') this.reaStatus.doctorError = msg || MASTER_OFF_MSG;
    else this.absecSearch.error = msg || MASTER_OFF_MSG;
    this.onUpdate(true);
  }

  snapshotIntegrations() {
    return { absec: { ...this.absecStatus }, rea: { ...this.reaStatus } };
  }

  snapshotSearch() {
    const s = this.absecSearch;
    return { query: s.query, type: s.type, items: s.items, total: s.total, loading: s.loading, error: s.error, detail: s.detail, detailLoading: s.detailLoading };
  }

  dispose() {
    this.disposed = true;
    this.searchSeq += 1;
    this.detailSeq += 1;
  }
}
