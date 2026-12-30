// 会话 × 领域 隔离的升降档状态机（带滞回：连续 2 次成功才降 1 级）。
// 纯内存数据结构，可序列化/反序列化，不直接读写文件。

const MAX_LEVEL = 2;

export class DomainEscalationMemory {
  constructor(maxEntries = 500) {
    this.maxEntries = maxEntries;
    this.entries = new Map();
    this.seq = 0;
  }

  key(threadId, domain) {
    return `${threadId || 'unknown'}::${domain || 'general'}`;
  }

  levelFor(threadId, domain) {
    return this.entries.get(this.key(threadId, domain))?.level || 0;
  }

  recordRefusal(threadId, domain) {
    const k = this.key(threadId, domain);
    const cur = this.entries.get(k) || { level: 0, okStreak: 0, failures: 0 };
    const level = Math.min(MAX_LEVEL, cur.level + 1);
    cur.level = level;
    cur.okStreak = 0;
    cur.failures += 1;
    cur.lastSeq = ++this.seq;
    this.entries.set(k, cur);
    this.prune();
    return { level: cur.level, changed: true };
  }

  recordSuccess(threadId, domain) {
    const k = this.key(threadId, domain);
    const cur = this.entries.get(k);
    // level 为 0 时不建表，避免正常会话把 Map 撑满。
    if (!cur || cur.level <= 0) return { level: 0, changed: false };
    cur.okStreak += 1;
    let changed = false;
    if (cur.okStreak >= 2) {
      cur.level = Math.max(0, cur.level - 1);
      cur.okStreak = 0;
      changed = true;
    }
    cur.lastSeq = ++this.seq;
    if (cur.level === 0) this.entries.delete(k);
    else this.entries.set(k, cur);
    return { level: cur.level, changed };
  }

  clear() {
    this.entries.clear();
  }

  prune() {
    if (this.entries.size <= this.maxEntries) return;
    const sorted = [...this.entries.entries()].sort((a, b) => (a[1].lastSeq || 0) - (b[1].lastSeq || 0));
    for (const [k] of sorted.slice(0, this.entries.size - this.maxEntries)) {
      this.entries.delete(k);
    }
  }

  listActive() {
    const out = [];
    for (const [k, v] of this.entries) {
      if (v.level <= 0) continue;
      const idx = k.lastIndexOf('::');
      out.push({ threadId: k.slice(0, idx), domain: k.slice(idx + 2), level: v.level, okStreak: v.okStreak, failures: v.failures });
    }
    return out;
  }

  toJSON() {
    return { entries: [...this.entries.entries()] };
  }

  static fromJSON(data, maxEntries = 500) {
    const m = new DomainEscalationMemory(maxEntries);
    if (data && Array.isArray(data.entries)) {
      for (const pair of data.entries) {
        if (Array.isArray(pair) && typeof pair[0] === 'string' && pair[1] && Number.isInteger(pair[1].level)) {
          m.entries.set(pair[0], { level: Math.max(0, Math.min(MAX_LEVEL, pair[1].level)), okStreak: pair[1].okStreak || 0, failures: pair[1].failures || 0, lastSeq: pair[1].lastSeq || ++m.seq });
          m.seq = Math.max(m.seq, pair[1].lastSeq || 0);
        }
      }
    }
    return m;
  }
}
