// 状态持久化器：同步捕获深快照 + 防抖合并 + 严格串行写入队列 + 关闭时刷盘。
// 不直接依赖 Alma storage，通过 writeFn 注入，便于单元测试验证顺序与并发安全。

export class StatePersister {
  constructor(writeFn, { debounceMs = 400, onError } = {}) {
    this.writeFn = writeFn;
    this.debounceMs = debounceMs;
    this.onError = onError || (() => {});
    this.timer = null;
    this.pending = undefined;
    this.chain = Promise.resolve();
    this.closed = false;
  }

  schedule(payloadFactory) {
    if (this.closed) return;
    // 立即执行工厂并深拷贝，避免后续对 state 的原地修改污染待写快照
    const payload = structuredClone(payloadFactory());
    this.pending = payload;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.flush();
    }, this.debounceMs);
  }

  async flush() {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    // 所有 flush 串到同一条 Promise 链上，保证写顺序严格有序、互不重叠
    this.chain = this.chain.then(async () => {
      while (this.pending !== undefined) {
        const batch = this.pending;
        this.pending = undefined;
        try {
          await this.writeFn(batch);
        } catch (err) {
          this.onError(err);
        }
      }
    });
    return this.chain;
  }

  async close() {
    if (this.closed) {
      await this.chain.catch(() => {});
      return;
    }
    await this.flush();
    this.closed = true;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.pending = undefined;
    await this.chain.catch(() => {});
  }
}
