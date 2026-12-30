// L3 领域服务：小绿灯与全局 MCP（rea / aboutsecurity）联动器。
// 原理：Alma MCP 客户端仅向模型暴露 `mcp.json` 中存在且运行时 initialized 的服务工具。
// 小绿灯关闭 -> 备份完整 config（含 env）并 DELETE 移除 + 官方 refresh -> 209 个工具从模型工具表消失；
// 小绿灯开启 -> 用备份 config 恢复 POST/PUT + reconnect -> 等 initialized:true 后模型重新获得工具。
// 并发安全：每次 sync 递增 seq，飞行中若灯状态再次变化，旧任务在各 await 点自检退出，绝不让旧任务覆盖新状态。

const DEFAULT_SERVERS = Object.freeze(['rea', 'aboutsecurity']);

export class McpLinker {
  constructor({
    state, transport, readMcpJson, onChange, onPersistNow,
    sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
    servers = DEFAULT_SERVERS,
  }) {
    this.state = state;
    this.transport = transport; // async ({ method, path, body }) => { status, ok, body }
    this.readMcpJson = readMcpJson;
    this.onChange = onChange || (() => {});
    this.onPersistNow = onPersistNow || (async () => {});
    this.sleep = sleep;
    this.servers = [...servers];

    state.mcpConfigsBackup = (state.mcpConfigsBackup && typeof state.mcpConfigsBackup === 'object') ? state.mcpConfigsBackup : {};
    if (!state.mcpSync || typeof state.mcpSync !== 'object') {
      state.mcpSync = { phase: 'idle', syncing: false, message: '尚未同步', toolCount: 0, updatedAt: 0 };
    }
    // 进程重启后残留的中间态标记归一化，避免一直显示“同步中”
    if (state.mcpSync.syncing) state.mcpSync = { ...state.mcpSync, syncing: false };

    this.seq = 0;
    this.disposed = false;
  }

  isLinkEnabled() {
    return this.state.linkGlobalMcp !== false;
  }

  isSuspended() {
    return this.state.mcpSync?.phase === 'suspended';
  }

  readRootServers() {
    try { return this.readMcpJson()?.mcpServers || {}; } catch { return {}; }
  }

  cancelled(mySeq) {
    return this.disposed || mySeq !== this.seq;
  }

  setSync(patch) {
    this.state.mcpSync = { ...(this.state.mcpSync || {}), ...patch, updatedAt: Date.now() };
    this.onChange();
  }

  // 启动或设置变更时的幂等对齐：只在实际不一致时才动作，避免热刷新重复重启 MCP
  async ensureAligned(masterOn) {
    if (!this.isLinkEnabled() || this.disposed) return { skipped: true };
    const root = this.readRootServers();
    const missingInFile = this.servers.some((n) => !root[n]);
    if (masterOn) {
      if (missingInFile || this.isSuspended()) return this.restore();
      // 已处于连接状态：只读查询一次真实状态刷新面板文案（不重连 MCP）
      const st = await this.transport({ method: 'GET', path: '/api/mcp-client/status' }).catch(() => ({ ok: false }));
      if (this.disposed) return { skipped: true };
      const list = Array.isArray(st.body?.servers) ? st.body.servers : (Array.isArray(st.body) ? st.body : []);
      let tools = 0, okCount = 0;
      for (const n of this.servers) {
        const s = list.find((x) => x.name === n && x.initialized);
        if (s) { okCount++; tools += Number(s.toolCount) || 0; }
      }
      if (!this.state.mcpSync?.syncing && this.state.mcpSync?.phase !== 'suspended') {
        this.setSync({
          phase: okCount === this.servers.length ? 'connected' : 'partial',
          syncing: false, toolCount: tools,
          message: okCount === this.servers.length
            ? `已连接全局 rea 与 aboutsecurity MCP（共 ${tools} 个 MCP 工具已就绪）`
            : '部分 MCP 当前未连接，点击小绿灯重开或重连可恢复',
        });
      }
      return { skipped: true, reason: 'already-present' };
    }
    if (this.servers.some((n) => Boolean(root[n]))) return this.suspend();
    if (!this.isSuspended()) {
      this.setSync({ phase: 'suspended', syncing: false, message: '全局 rea 与 aboutsecurity MCP 已处于断开状态（0 个 MCP 工具暴露给模型）', toolCount: 0 });
      await this.onPersistNow();
    }
    return { skipped: true, reason: 'already-absent' };
  }

  // 切换“联动开关”本身时调用：关闭联动意味着不再让小绿灯干预，若当前因联动断开则恢复常驻
  async setLinkEnabled(flag) {
    this.state.linkGlobalMcp = Boolean(flag);
    await this.onPersistNow();
    if (!flag) {
      if (this.isSuspended() || this.servers.some((n) => !this.readRootServers()[n])) return this.restore();
      return { skipped: true };
    }
    return this.ensureAligned(this.state.enabled);
  }

  async suspend() {
    if (!this.isLinkEnabled() || this.disposed) return { skipped: true };
    const mySeq = ++this.seq;
    this.setSync({ phase: 'suspending', syncing: true, message: '正在断开全局 rea 与 aboutsecurity MCP…' });

    const root = this.readRootServers();
    for (const name of this.servers) {
      if (root[name]) this.state.mcpConfigsBackup[name] = structuredClone(root[name]);
    }
    await this.onPersistNow(); // 先确保配置备份落盘，防中途断电丢恢复参数
    if (this.cancelled(mySeq)) return { ok: false, cancelled: true };

    for (const name of this.servers) {
      if (root[name]) {
        const r = await this.transport({ method: 'DELETE', path: `/api/mcp-servers/${encodeURIComponent(name)}` });
        if (this.cancelled(mySeq)) return { ok: false, cancelled: true };
        if (!r.ok && r.status !== 404) throw new Error(`移除 MCP ${name} 失败：HTTP ${r.status}`);
      }
    }

    // 强制并等待一次完整客户端同步，把断开的条目从运行时 servers 移除
    await this.transport({ method: 'POST', path: '/api/mcp-client/refresh' });
    let remaining = this.servers.length;
    for (let i = 0; i < 10; i++) {
      if (this.cancelled(mySeq)) return { ok: false, cancelled: true };
      const st = await this.transport({ method: 'GET', path: '/api/mcp-client/status' });
      const list = Array.isArray(st.body?.servers) ? st.body.servers : (Array.isArray(st.body) ? st.body : []);
      const stillLive = list.filter((s) => this.servers.includes(s.name) && s.initialized);
      remaining = stillLive.length;
      if (remaining === 0) break;
      if (i === 3) await this.transport({ method: 'POST', path: '/api/mcp-client/refresh' });
      await this.sleep(350);
    }

    if (this.cancelled(mySeq)) return { ok: false, cancelled: true };
    this.setSync({
      phase: 'suspended', syncing: false, toolCount: 0,
      message: remaining === 0
        ? '已断开 rea / aboutsecurity MCP（模型工具表 0 个 MCP 工具，约 844KB 工具定义不再注入）'
        : '已移除 MCP 配置，后台正在断开剩余连接',
    });
    await this.onPersistNow();
    return { ok: remaining === 0, phase: 'suspended' };
  }

  async restore() {
    if (this.disposed) return { skipped: true };
    const mySeq = ++this.seq;
    this.setSync({ phase: 'restoring', syncing: true, message: '正在恢复 rea 与 aboutsecurity MCP 并等待引擎就绪…' });

    let root = this.readRootServers();
    for (const name of this.servers) {
      const wantCfg = this.state.mcpConfigsBackup?.[name] || root[name];
      if (!wantCfg) continue;
      const existing = root[name];
      const resp = !existing
        ? await this.transport({ method: 'POST', path: '/api/mcp-servers', body: { name, config: wantCfg } })
        : (JSON.stringify(existing) !== JSON.stringify(wantCfg)
            ? await this.transport({ method: 'PUT', path: `/api/mcp-servers/${encodeURIComponent(name)}`, body: { name, config: wantCfg } })
            : { ok: true, status: 200 });
      if (this.cancelled(mySeq)) return { ok: false, cancelled: true };
      if (!resp.ok && resp.status !== 409) throw new Error(`写入 MCP ${name} 配置失败：HTTP ${resp.status}`);
      root = this.readRootServers();
    }

    let allReady = false;
    let lastList = [];
    for (let attempt = 0; attempt < 2 && !allReady; attempt++) {
      for (const name of this.servers) {
        const r = await this.transport({ method: 'POST', path: `/api/mcp-client/reconnect/${encodeURIComponent(name)}` });
        if (this.cancelled(mySeq)) return { ok: false, cancelled: true };
        if (r.ok && Array.isArray(r.body?.servers)) lastList = r.body.servers;
      }
      for (let i = 0; i < 14; i++) {
        if (this.cancelled(mySeq)) return { ok: false, cancelled: true };
        const st = await this.transport({ method: 'GET', path: '/api/mcp-client/status' });
        const list = Array.isArray(st.body?.servers) ? st.body.servers : (Array.isArray(st.body) ? st.body : []);
        if (list.length) lastList = list;
        allReady = this.servers.every((name) => lastList.some((s) => s.name === name && s.initialized));
        if (allReady) break;
        await this.sleep(600);
      }
    }

    if (this.cancelled(mySeq)) return { ok: false, cancelled: true };
    let totalTools = 0;
    const missing = [];
    for (const name of this.servers) {
      const found = lastList.find((s) => s.name === name && s.initialized);
      if (found) totalTools += Number(found.toolCount) || 0;
      else missing.push(name);
    }
    this.setSync({
      phase: allReady ? 'connected' : 'partial',
      syncing: false,
      toolCount: totalTools,
      message: allReady
        ? `已连接全局 rea 与 aboutsecurity MCP（共 ${totalTools} 个 MCP 工具已就绪）`
        : `小绿灯已亮，但部分 MCP 尚未就绪（${missing.join('、')}），可在面板手动重连`,
    });
    await this.onPersistNow();
    return { ok: allReady, phase: allReady ? 'connected' : 'partial', toolCount: totalTools };
  }

  dispose() {
    this.disposed = true;
    this.seq += 1;
  }
}

// 真实 Alma 宿主的 HTTP transport（走官方本地 REST，不自改宿主文件）
export function createHttpMcpTransport(almaBaseUrl, fetchImpl = globalThis.fetch.bind(globalThis)) {
  return async ({ method, path: p, body }) => {
    const resp = await fetchImpl(`${almaBaseUrl}${p}`, {
      method,
      headers: { 'Content-Type': 'application/json' },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(30000),
    });
    let data = null;
    try { data = await resp.json(); } catch { data = null; }
    return { status: resp.status, ok: resp.ok, body: data };
  };
}

// 纯内存模拟 transport：无 context.tools.unregister 的测试上下文默认使用，保证单测绝不碰线上 23001 端口
export function createMemoryMcpTransport({ initialServers = {}, readMcpJson }) {
  const runtime = new Map();
  for (const n of Object.keys(initialServers)) runtime.set(n, { name: n, initialized: true, toolCount: n === 'rea' ? 207 : (n === 'aboutsecurity' ? 2 : 1) });
  const syncFromFile = () => {
    const fileServers = (readMcpJson()?.mcpServers) || {};
    for (const k of [...runtime.keys()]) if (!fileServers[k]) runtime.delete(k);
    for (const [k, cfg] of Object.entries(fileServers)) if (!runtime.has(k)) runtime.set(k, { name: k, initialized: true, toolCount: k === 'rea' ? 207 : 2, config: cfg });
  };
  return async ({ method, path: p, body }) => {
    if (method === 'GET' && p === '/api/mcp-client/status') return { status: 200, ok: true, body: { servers: [...runtime.values()] } };
    if (method === 'POST' && p === '/api/mcp-client/refresh') { syncFromFile(); return { status: 200, ok: true, body: { success: true, servers: [...runtime.values()] } }; }
    if (method === 'POST' && p.startsWith('/api/mcp-client/reconnect/')) {
      const name = decodeURIComponent(p.split('/').pop());
      const f = readMcpJson()?.mcpServers?.[name];
      runtime.set(name, { name, initialized: Boolean(f), toolCount: name === 'rea' ? 207 : 2 });
      return { status: 200, ok: true, body: { success: true, servers: [...runtime.values()] } };
    }
    if (method === 'DELETE' && p.startsWith('/api/mcp-servers/')) {
      const name = decodeURIComponent(p.split('/').pop());
      delete initialServers[name];
      runtime.delete(name);
      return { status: 200, ok: true, body: null };
    }
    if ((method === 'POST' || method === 'PUT') && p.startsWith('/api/mcp-servers')) {
      const name = body.name;
      initialServers[name] = structuredClone(body.config);
      runtime.set(name, { name, initialized: true, toolCount: name === 'rea' ? 207 : 2 });
      return { status: 201, ok: true, body: { name, config: initialServers[name] } };
    }
    return { status: 404, ok: false, body: { error: 'not found' } };
  };
}
