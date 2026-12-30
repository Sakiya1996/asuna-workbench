// L3 后台任务执行器：安装与配置类长任务的单一执行者。
// 特性：互斥运行（busy 显式回调不静默吞操作）、进度节流推送、关闭后不再触发 afterJob 子进程刷新。

export class JobRunner {
  constructor({ onUpdate, onBusy, onSettled, throttleMs = 200 } = {}) {
    this.onUpdate = onUpdate || (() => {});
    this.onBusy = onBusy || (() => {});
    this.onSettled = onSettled || (async () => {});
    this.throttleMs = throttleMs;
    this.task = { running: false, label: '', percent: 0, logs: [], result: '', error: '', results: [] };
    this.disposed = false;
    this.abortController = null;
  }

  isBusy() {
    return this.task.running;
  }

  async run(initialLabel, worker) {
    if (this.disposed) return { started: false, disposed: true };
    if (this.task.running) {
      this.onBusy(initialLabel);
      return { started: false, busy: true };
    }

    const t = this.task;
    t.running = true;
    t.label = initialLabel;
    t.percent = 0;
    t.logs = [];
    t.result = '';
    t.error = '';
    t.results = [];
    this.onUpdate();

    let lastPush = Date.now();
    const onProgress = (a, b) => {
      if (this.disposed) return;
      const label = typeof a === 'string' ? a : a?.label || '';
      const pct = typeof a === 'string' ? b : a?.percent;
      if (label) {
        t.logs.push(label);
        if (t.logs.length > 25) t.logs.shift();
        t.label = label.slice(0, 56);
      }
      if (typeof pct === 'number' && Number.isFinite(pct)) t.percent = Math.max(t.percent, Math.min(100, Math.round(pct)));
      const now = Date.now();
      if (now - lastPush > this.throttleMs || t.percent >= 100) { lastPush = now; this.onUpdate(); }
    };

    try {
      this.abortController = new AbortController();
      const r = await worker(onProgress, this.abortController.signal);
      if (this.disposed) return { started: true, disposed: true };
      if (r?.results && Array.isArray(r.results)) {
        t.results = r.results;
        t.result = r.summary || '批量任务完成';
      } else {
        t.result = r?.result || r?.summary || r?.note || (r?.path ? `完成：${r.path}` : (r?.message || '任务执行完成'));
      }
      t.percent = 100;
      t.label = '任务完成';
      return { started: true, ok: true, result: r };
    } catch (err) {
      if (!this.disposed) {
        t.error = String(err?.message || err);
        t.label = '任务失败';
      }
      return { started: true, ok: false, error: String(err?.message || err) };
    } finally {
      t.running = false;
      if (!this.disposed) {
        this.onUpdate();
        try { await this.onSettled(); } catch { /* 任务收尾的刷新失败不向外抛 */ }
      }
    }
  }

  dispose() {
    this.disposed = true;
    this.abortController?.abort();
  }
}
