// AboutSecurity (context1337 本地 REST) 与 REA (CLI doctor + Alma MCP 状态) 集成服务层。
// 并发保护：ensureRunning / doctor / skill 索引构建均带 single-flight 单飞锁，避免并发重复拉起进程。
// 文件读取：生产默认走 fs.promises 异步非阻塞 + 64KB 分块行窗口，避免在主线程读切大文件。

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn as nodeSpawn } from 'node:child_process';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readLineWindow } from './io-utils.js';

const execFileAsync = promisify(execFile);

const LOCAL_APP_DATA = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
const safeExists = (fsImpl, p) => { try { return Boolean(p) && fsImpl.existsSync(p); } catch { return false; } };
const firstExisting = (list, fallback, fsImpl = fs) => list.find((p) => safeExists(fsImpl, p)) || fallback;

const absecHomeDir = () => process.env.ABSEC_HOME || '';
export const absecVbsCandidates = () => [
  process.env.ABSEC_VBS || '',
  absecHomeDir() ? path.join(absecHomeDir(), 'context1337-hidden.vbs') : '',
  'D:\\SecTools\\context1337\\context1337-hidden.vbs',
  path.join(LOCAL_APP_DATA, 'context1337', 'context1337-hidden.vbs'),
  path.join(os.homedir(), '.context1337', 'context1337-hidden.vbs'),
].filter(Boolean);

export const DEFAULT_ABSEC_BASE = process.env.ABSEC_BASE_URL || 'http://127.0.0.1:1337';
export const DEFAULT_ABSEC_DATA_DIR = process.env.ABSEC_DATA_DIR || firstExisting([
  process.env.ABSEC_HOME ? path.join(process.env.ABSEC_HOME, 'data') : '',
  'D:\\SecTools\\context1337\\data',
  path.join(LOCAL_APP_DATA, 'context1337', 'data'),
  path.join(os.homedir(), '.context1337', 'data'),
], path.join(LOCAL_APP_DATA, 'context1337', 'data'));
export const DEFAULT_ABSEC_VBS = process.env.ABSEC_VBS || firstExisting(absecVbsCandidates(), path.join(LOCAL_APP_DATA, 'context1337', 'context1337-hidden.vbs'));

export function reaScriptCandidates({ explicit = '', env = process.env, mcpJsonPath = path.join(os.homedir(), '.config', 'alma', 'mcp.json'), toolchainRoot = path.join(LOCAL_APP_DATA, 'AsunaToolchain'), fsImpl = fs } = {}) {
  const list = [explicit, env.REA_SCRIPT_PATH];
  try {
    const raw = JSON.parse(fsImpl.readFileSync(mcpJsonPath, 'utf8'));
    const args = raw?.mcpServers?.rea?.args;
    if (Array.isArray(args)) for (const a of args) if (typeof a === 'string' && a.endsWith('rea.mjs')) list.push(a);
  } catch { /* mcp.json 不存在或不可读时忽略 */ }
  list.push(
    path.join(toolchainRoot, 'rea-cli', 'node_modules', 'rea-agents', 'scripts', 'rea.mjs'),
    path.join(LOCAL_APP_DATA, 'AsunaToolchain', 'rea-cli', 'node_modules', 'rea-agents', 'scripts', 'rea.mjs'),
    path.join(LOCAL_APP_DATA, 'hermes', 'node', 'node_modules', 'rea-agents', 'scripts', 'rea.mjs'),
    path.join(os.homedir(), '.dsh', 'fujiang-skills', 'rea', 'node_modules', 'rea-agents', 'scripts', 'rea.mjs'),
    path.join(os.homedir(), 'AsunaToolchain', 'rea-cli', 'node_modules', 'rea-agents', 'scripts', 'rea.mjs'),
  );
  return [...new Set(list.filter(Boolean))];
}

export function findReaScript(opts = {}) {
  const fsImpl = opts.fsImpl || fs;
  return reaScriptCandidates({ ...opts, fsImpl }).find((p) => safeExists(fsImpl, p)) || '';
}

export const DEFAULT_REA_SCRIPT = findReaScript() || path.join(os.homedir(), 'AsunaToolchain', 'rea-cli', 'node_modules', 'rea-agents', 'scripts', 'rea.mjs');
export const DEFAULT_NODE_EXE = firstExisting([
  path.join(LOCAL_APP_DATA, 'Programs', 'Alma', 'alma-server', 'runtime', 'node.exe'),
], process.execPath);

// ---------- 纯函数工具 ----------

export function truncateText(text, maxChars = 20000) {
  const s = String(text ?? '');
  if (s.length <= maxChars) return { text: s, truncated: false };
  return { text: s.slice(0, maxChars), truncated: true };
}

export function sliceLines(content, { offset = 0, limit = 200, totalLines } = {}) {
  const all = String(content ?? '').split(/\r?\n/);
  const total = typeof totalLines === 'number' && totalLines >= 0 ? totalLines : all.length;
  const off = Math.max(0, Math.floor(Number(offset) || 0));
  const lim = Math.min(1000, Math.max(1, Math.floor(Number(limit) || 200)));
  const slice = all.slice(off, off + lim);
  const part = slice.join('\n');
  const nextOffset = off + slice.length < total && slice.length > 0 ? off + slice.length : null;
  return { content: part, offset: off, limit: lim, totalLines: total, nextOffset };
}

export function safeJoinInside(rootDir, relPath, allowedExt = null) {
  if (!rootDir || !relPath || typeof relPath !== 'string') return null;
  if (/^([a-zA-Z]:[\\/]|\\\\|\/)/.test(relPath)) return null;
  const normalizedRel = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
  if (!normalizedRel || normalizedRel.split('/').includes('..')) return null;
  if (allowedExt && !normalizedRel.toLowerCase().endsWith(allowedExt.toLowerCase())) return null;
  const rootAbs = path.resolve(rootDir);
  const resolved = path.resolve(rootAbs, normalizedRel);
  const rootWithSep = rootAbs.endsWith(path.sep) ? rootAbs : rootAbs + path.sep;
  if (resolved !== rootAbs && !resolved.startsWith(rootWithSep)) return null;
  return resolved;
}

export function extractFrontmatterName(mdText) {
  const s = String(mdText ?? '').replace(/^\uFEFF/, '');
  if (!s.startsWith('---')) return '';
  const end = s.indexOf('\n---', 3);
  if (end < 0) return '';
  const fm = s.slice(3, end);
  const m = fm.match(/^name:\s*(.+?)\s*$/m);
  if (!m) return '';
  return m[1].replace(/^['"]|['"]$/g, '').trim();
}

export function compactSearchItems(items = [], descMax = 240) {
  return (Array.isArray(items) ? items : []).map((it) => ({
    id: it.id,
    stableId: it.stable_id || it.stableId || '',
    type: it.type || '',
    name: it.name || '',
    category: it.category || '',
    description: truncateText(it.description || '', descMax).text,
  }));
}

export function parseMetaJson(meta) {
  if (!meta) return {};
  if (typeof meta === 'object') return meta;
  try { return JSON.parse(meta); } catch { return {}; }
}

export function summarizeReaDoctor(d) {
  const checks = Array.isArray(d?.checks) ? d.checks : (Array.isArray(d?.scope_checks) ? d.scope_checks : []);
  const find = (name) => checks.find((c) => c && c.name === name) || {};
  const plist = Array.isArray(d?.providerInspections) ? d.providerInspections : (Array.isArray(d?.providers) ? d.providers : []);
  const provider = (id) => plist.find((p) => p?.id === id) || {};
  const ghidraP = provider('ghidra');
  const jadx = provider('jadx');
  const ida = provider('ida');
  const ghidraChecks = checks.filter((c) => String(c?.name || '').startsWith('ghidra'));
  const ghidraOk = Boolean(ghidraP.available) || (ghidraChecks.length > 0 && ghidraChecks.every((c) => c.ok));

  return {
    cliVersion: d?.identity?.cli_package_version || '',
    node: { ok: find('node').ok !== false, version: String(find('node').detail || '') },
    ghidra: {
      ok: ghidraOk || Boolean(find('ghidra').ok),
      version: String(ghidraP.providerVersion || find('ghidra-version').detail || ''),
      path: String(ghidraP.checks?.find((c) => c?.name === 'configuration')?.detail || find('ghidra').detail || ''),
      nativeDecompilerOk: ghidraP.checks?.find((c) => c?.name === 'native_decompiler')?.ok ?? find('ghidra-native_decompiler').ok ?? null,
      javaVersion: String(ghidraP.checks?.find((c) => c?.name === 'java')?.detail || find('ghidra-java').detail || ''),
    },
    jadx: {
      configured: Boolean(jadx.configured || find('jadx').ok),
      available: Boolean(jadx.available || find('jadx').ok),
    },
    ida: {
      configured: Boolean(ida.configured || find('ida-registration').configured),
      available: Boolean(ida.available || find('ida-registration').ok),
    },
  };
}

function defaultSleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

// ---------- AboutSecurity 本地服务客户端 ----------

export class AbsecService {
  constructor(opts = {}) {
    this.baseUrl = opts.baseUrl || DEFAULT_ABSEC_BASE;
    this.dataDir = opts.dataDir || DEFAULT_ABSEC_DATA_DIR;
    this.vbsPath = opts.vbsPath || DEFAULT_ABSEC_VBS;
    this.fetchImpl = opts.fetchImpl || globalThis.fetch.bind(globalThis);
    this.spawnImpl = opts.spawnImpl || nodeSpawn;
    this.fsImpl = opts.fs || fs;
    this.fsPromises = opts.fsPromises || this.fsImpl.promises || null;
    this.sleep = opts.sleep || defaultSleep;
    this.absecExe = opts.absecExe || process.env.ABSEC_EXE || '';
    this.lastError = '';
    this.skillIndex = null;
    this.skillIndexAt = 0;
    this.skillIndexPromise = null;
    this.startingPromise = null;
  }

  async httpGetJson(urlPath, timeoutMs = 4000) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const resp = await this.fetchImpl(`${this.baseUrl}${urlPath}`, { signal: ctrl.signal });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      return await resp.json();
    } finally {
      clearTimeout(timer);
    }
  }

  async getStatus() {
    try {
      const h = await this.httpGetJson('/api/health', 3000);
      if (h && h.status === 'ok') {
        return { online: true, stats: { skills: h.skills || 0, dicts: h.dicts || 0, payloads: h.payloads || 0, vulns: h.vulns || 0, total: h.total_resources || 0 } };
      }
      return { online: false, stats: null };
    } catch {
      return { online: false, stats: null };
    }
  }

  // 单飞锁：并发多次调用只拉起一次启动器
  async ensureRunning(autoStart = true) {
    if (this.startingPromise) return this.startingPromise;
    this.startingPromise = this._ensureRunningOnce(autoStart).finally(() => { this.startingPromise = null; });
    return this.startingPromise;
  }

  _resolveVbsPath() {
    if (safeExists(this.fsImpl, this.vbsPath)) return this.vbsPath;
    return absecVbsCandidates().find((p) => safeExists(this.fsImpl, p)) || '';
  }

  _resolveAbsecExe() {
    const exeCandidates = [
      this.absecExe,
      process.env.ABSEC_EXE || '',
      absecHomeDir() ? path.join(absecHomeDir(), 'absec.exe') : '',
      'D:\\SecTools\\context1337\\absec.exe',
      path.join(LOCAL_APP_DATA, 'context1337', 'absec.exe'),
      path.join(os.homedir(), '.context1337', 'absec.exe'),
    ].filter(Boolean);
    return exeCandidates.find((p) => safeExists(this.fsImpl, p)) || '';
  }

  async _ensureRunningOnce(autoStart) {
    const first = await this.getStatus();
    if (first.online) { this.lastError = ''; return true; }
    if (!autoStart) return false;
    const vbs = this._resolveVbsPath();
    const exe = vbs ? '' : this._resolveAbsecExe();
    if (!vbs && !exe) {
      this.lastError = '未找到 context1337 启动器（context1337-hidden.vbs 或 absec.exe），已取消拉起以避免系统弹窗。请先部署 context1337 本地服务，或设置 ABSEC_VBS / ABSEC_EXE / ABSEC_HOME 指向安装目录。';
      return false;
    }
    try {
      const child = vbs
        ? this.spawnImpl('wscript.exe', [vbs], { detached: true, stdio: 'ignore', windowsHide: true })
        : this.spawnImpl(exe, ['serve', '--port', String(new URL(this.baseUrl).port || 1337), '--data-dir', this.dataDir], { detached: true, stdio: 'ignore', windowsHide: true });
      if (typeof child.unref === 'function') child.unref();
    } catch (err) {
      this.lastError = `context1337 启动进程调用失败：${String(err?.message || err)}`;
      return false;
    }
    for (let i = 0; i < 20; i++) {
      await this.sleep(500);
      const st = await this.getStatus();
      if (st.online) { this.lastError = ''; return true; }
    }
    this.lastError = '已调用 context1337 启动器，但服务 10 秒内未就绪：请检查端口占用、data 目录下 builtin.db 或服务日志。';
    return false;
  }

  async search({ query = '', type = '', category = '', product = '', severity = '', limit = 16, offset = 0, autoStart = true } = {}) {
    const ok = await this.ensureRunning(autoStart);
    if (!ok) return { ok: false, offline: true, error: this.lastError || 'AboutSecurity 本地服务未运行（可在面板点“启动服务”）', items: [], total: 0 };
    const qs = new URLSearchParams();
    if (String(query || '').trim()) qs.set('q', String(query).trim());
    if (type) qs.set('type', type);
    if (category) qs.set('category', category);
    if (product) qs.set('product', product);
    if (severity) qs.set('severity', severity);
    qs.set('limit', String(Math.min(50, Math.max(1, Math.floor(limit || 16)))));
    qs.set('offset', String(Math.max(0, Math.floor(offset || 0))));
    try {
      const data = await this.httpGetJson(`/api/resources?${qs.toString()}`, 10000);
      return { ok: true, offline: false, total: data.total || 0, items: compactSearchItems(data.items || []) };
    } catch (err) {
      return { ok: false, offline: false, error: `检索失败：${err?.message || err}`, items: [], total: 0 };
    }
  }

  async getSkillIndex(forceRebuild = false) {
    const now = Date.now();
    if (!forceRebuild && this.skillIndex && now - this.skillIndexAt < 300000) return this.skillIndex;
    if (this.skillIndexPromise) return this.skillIndexPromise;
    this.skillIndexPromise = this._buildSkillIndex().then((map) => {
      this.skillIndex = map;
      this.skillIndexAt = Date.now();
      return map;
    }).finally(() => { this.skillIndexPromise = null; });
    return this.skillIndexPromise;
  }

  async _readdir(p, withTypes) {
    if (this.fsPromises?.readdir) return this.fsPromises.readdir(p, withTypes ? { withFileTypes: true } : undefined);
    return this.fsImpl.readdirSync(p, withTypes ? { withFileTypes: true } : undefined);
  }

  async _readText(p) {
    if (this.fsPromises?.readFile) return this.fsPromises.readFile(p, 'utf8');
    return this.fsImpl.readFileSync(p, 'utf8');
  }

  async _buildSkillIndex() {
    const map = new Map();
    const root = path.join(this.dataDir, 'skills');
    const walk = async (dir, depth) => {
      if (depth > 6) return;
      let entries = [];
      try { entries = await this._readdir(dir, true); } catch { return; }
      for (const e of entries) {
        const full = path.join(dir, e.name);
        if (e.isDirectory()) await walk(full, depth + 1);
        else if (e.isFile() && e.name === 'SKILL.md') {
          map.set(path.basename(dir).toLowerCase(), dir);
          try {
            const head = (await this._readText(full)).slice(0, 1500);
            const fmName = extractFrontmatterName(head);
            if (fmName) map.set(fmName.toLowerCase(), dir);
          } catch { /* ignore */ }
        }
      }
    };
    await walk(root, 0);
    return map;
  }

  async findSkillDir(name) {
    if (!name) return null;
    const idx = await this.getSkillIndex();
    return idx.get(String(name).toLowerCase()) || null;
  }

  async getDetail(resourceId, { offset = 0, limit = 200, refName = '' } = {}) {
    const item = await this.httpGetJson(`/api/resources/${encodeURIComponent(String(resourceId))}`, 8000);
    const meta = parseMetaJson(item.metadata);
    const base = {
      ok: true,
      id: item.id,
      stableId: item.stable_id,
      type: item.type,
      name: item.name,
      category: item.category || '',
      description: item.description || '',
      metadata: meta,
    };

    if (item.type === 'skill') {
      const skillDir = await this.findSkillDir(item.name);
      let references = [];
      if (skillDir) {
        try {
          const entries = await this._readdir(path.join(skillDir, 'references'), false);
          references = (Array.isArray(entries) ? entries : []).map((e) => typeof e === 'string' ? e : e?.name).filter((n) => typeof n === 'string' && n.toLowerCase().endsWith('.md')).sort();
        } catch { references = []; }
      }

      if (refName) {
        if (!skillDir) return { ...base, ok: false, error: '未找到该技能在磁盘上的目录' };
        const refRoot = path.join(skillDir, 'references');
        const filePath = safeJoinInside(refRoot, refName, '.md');
        if (!filePath) return { ...base, ok: false, error: '非法参考文件路径' };
        try {
          const raw = await this._readText(filePath);
          const t = truncateText(raw, 120000);
          return { ...base, body: t.text, bodyTruncated: t.truncated, isReference: true, currentRef: path.basename(filePath), references };
        } catch {
          return { ...base, ok: false, error: '参考文件读取失败或不存在' };
        }
      }
        return { ...base, body: item.body || '', references, ...(skillDir ? { localFilePath: path.join(skillDir, 'SKILL.md') } : {}) };
    }

    if (item.type === 'dict' || item.type === 'payload') {
      const subDir = item.type === 'dict' ? 'Dic' : 'Payload';
      const rootDir = path.join(this.dataDir, subDir);
      const filePath = safeJoinInside(rootDir, item.name, null);
      if (!filePath) return { ...base, ok: false, error: '非法文件相对路径' };
      try {
        if (this.fsPromises?.open) {
          const paged = await readLineWindow(filePath, { offset, limit, totalLines: meta.lines, fsPromises: this.fsPromises });
          return { ...base, ...paged, localFilePath: filePath };
        }
        // 测试 mock 兼容路径（生产始终走上面的异步流式分支）
        const raw = await this._readText(filePath);
        const paged = sliceLines(raw, { offset, limit, totalLines: meta.lines });
        return { ...base, ...paged, prevOffset: paged.offset > 0 ? Math.max(0, paged.offset - paged.limit) : null };
      } catch {
        return { ...base, ok: false, error: '字典/载荷文件读取失败（可能不在本地快照中）' };
      }
    }

    return { ...base, body: item.body || '' };
  }
}

// ---------- REA 状态与诊断 ----------

export class ReaService {
  constructor(opts = {}) {
    this.fsImpl = opts.fs || fs;
    this.mcpJsonPath = opts.mcpJsonPath || path.join(os.homedir(), '.config', 'alma', 'mcp.json');
    this.toolchainRoot = opts.toolchainRoot || '';
    this.reaScriptOverride = opts.reaScript || '';
    this.nodeExe = opts.nodeExe || (fs.existsSync(DEFAULT_NODE_EXE) ? DEFAULT_NODE_EXE : process.execPath);
    this.extraEnv = opts.extraEnv || {};
    this.reaScript = opts.reaScript || findReaScript(this._scriptSearchOpts()) || DEFAULT_REA_SCRIPT;
    this.almaBaseUrl = opts.almaBaseUrl || `http://127.0.0.1:${process.env.ALMA_PORT || 23001}`;
    this.fetchImpl = opts.fetchImpl || globalThis.fetch.bind(globalThis);
    this.execImpl = opts.execImpl || execFileAsync;
    this._versionCache = '';
    this.versionPromise = null;
    this.doctorCache = null;
    this.doctorCheckedAt = 0;
    this.doctorPromise = null;
  }

  async httpJson(urlPath, method = 'GET', timeoutMs = 6000) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const resp = await this.fetchImpl(`${this.almaBaseUrl}${urlPath}`, { method, signal: ctrl.signal });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      return await resp.json();
    } finally {
      clearTimeout(timer);
    }
  }

  async getAlmaMcpStatus() {
    try {
      const data = await this.httpJson('/api/mcp-client/status', 'GET', 4000);
      const servers = Array.isArray(data.servers) ? data.servers : [];
      const rea = servers.find((s) => s.name === 'rea');
      const absec = servers.find((s) => s.name === 'aboutsecurity');
      return {
        almaReachable: true,
        rea: { connected: Boolean(rea?.initialized), toolCount: rea?.toolCount || 0 },
        aboutsecurity: { connected: Boolean(absec?.initialized), toolCount: absec?.toolCount || 0 },
      };
    } catch {
      return { almaReachable: false, rea: { connected: false, toolCount: 0 }, aboutsecurity: { connected: false, toolCount: 0 } };
    }
  }

  async getCliVersion(force = false) {
    if (this._versionCache && !force) return this._versionCache;
    if (this.versionPromise) return this.versionPromise;
    this.versionPromise = this._fetchVersion().finally(() => { this.versionPromise = null; });
    return this.versionPromise;
  }

  setExtraEnv(patch) {
    this.extraEnv = { ...this.extraEnv, ...(patch || {}) };
    this.doctorCache = null;
  }

  _readMcpEnv() {
    try {
      const raw = JSON.parse(this.fsImpl.readFileSync(this.mcpJsonPath, 'utf8'));
      const env = raw?.mcpServers?.rea?.env || {};
      const out = {};
      for (const [k, v] of Object.entries(env)) if (typeof v === 'string' && v) out[k] = v;
      return out;
    } catch { return {}; }
  }

  // doctor / version 子进程环境必须与 REA MCP 实际运行环境一致：合并 mcp.json 中持久化的 REA_JADX_MCP_JAR、GHIDRA_INSTALL_DIR 等
  _execEnv() {
    return { ...process.env, ...this._readMcpEnv(), ...this.extraEnv };
  }

  _scriptSearchOpts() {
    const opts = { fsImpl: this.fsImpl, env: this._execEnv(), mcpJsonPath: this.mcpJsonPath };
    if (this.toolchainRoot) opts.toolchainRoot = this.toolchainRoot;
    return opts;
  }

  _resolveScript() {
    const found = findReaScript({ ...this._scriptSearchOpts(), explicit: this.reaScriptOverride || this.reaScript });
    if (found) this.reaScript = found;
    return found || '';
  }

  setReaScript(script) {
    this.reaScript = script || '';
    this.reaScriptOverride = script || '';
    this._versionCache = '';
    this.doctorCache = null;
    this.doctorCheckedAt = 0;
  }

  async _fetchVersion() {
    const script = this._resolveScript();
    if (!script) return '';
    try {
      const { stdout } = await this.execImpl(this.nodeExe, [script, '--version'], { timeout: 15000, windowsHide: true, maxBuffer: 1024 * 1024, env: this._execEnv() });
      this._versionCache = String(stdout || '').trim().split(/\r?\n/)[0] || '';
    } catch { /* keep old cache */ }
    return this._versionCache;
  }

  async runDoctor(force = true) {
    if (this.doctorCache && !force) return this.doctorCache;
    if (this.doctorPromise) return this.doctorPromise; // 单飞锁：面板与工具并发调用共享同一次 doctor
    this.doctorPromise = this._execDoctor().finally(() => { this.doctorPromise = null; });
    return this.doctorPromise;
  }

  async _execDoctor() {
    const script = this._resolveScript();
    if (!script) {
      const e = new Error('未找到 REA CLI 入口 rea.mjs（已检查 mcp.json、托管目录 AsunaToolchain\\rea-cli 等位置）。请到「逆向配置」页点击「REA CLI 一键安装」，或设置环境变量 REA_SCRIPT_PATH 指向 scripts/rea.mjs。');
      e.isDoctorFailure = true;
      throw e;
    }
    this.reaScript = script;
    let stdout = '';
    try {
      const res = await this.execImpl(this.nodeExe, [script, 'doctor', '--json'], { timeout: 60000, windowsHide: true, maxBuffer: 16 * 1024 * 1024, env: this._execEnv() });
      stdout = res?.stdout || '';
    } catch (err) {
      // rea doctor 存在未就绪可选引擎时会退出码 1，但 stdout 仍是完整合法 JSON
      if (err && !err.killed && typeof err.stdout === 'string' && err.stdout.trim()) {
        stdout = err.stdout;
      } else {
        const msg = err?.killed ? 'doctor 执行超时（60s）' : `doctor 运行失败：${String(err?.message || err).slice(0, 200)}`;
        const e = new Error(msg);
        e.isDoctorFailure = true;
        throw e;
      }
    }
    try {
      const parsed = JSON.parse(stdout);
      this.doctorCache = summarizeReaDoctor(parsed);
      this.doctorCheckedAt = Date.now();
      return this.doctorCache;
    } catch {
      const e = new Error('doctor 输出解析失败（非有效 JSON）');
      e.isDoctorFailure = true;
      throw e;
    }
  }

  async repairBrokenReaMcp() {
    let raw = {};
    try { raw = JSON.parse(this.fsImpl.readFileSync(this.mcpJsonPath, 'utf8')); } catch { return { ok: true, changed: false, reason: 'no-mcp-json' }; }
    const existing = raw?.mcpServers?.rea;
    if (!existing) return { ok: true, changed: false, reason: 'not-configured' }; // 不擅自新增用户未配置的 MCP
    const args = Array.isArray(existing.args) ? existing.args : [];
    const listed = args.find((a) => typeof a === 'string' && a.endsWith('rea.mjs'));
    if (listed && safeExists(this.fsImpl, listed)) return { ok: true, changed: false, reason: 'healthy' };
    const script = this._resolveScript();
    if (!script) return { ok: false, changed: false, reason: 'no-local-rea-script' };
    const nextCfg = { ...existing, command: this.nodeExe, args: [script, 'mcp'], env: existing.env || {} };
    try {
      const resp = await this.fetchImpl(`${this.almaBaseUrl}/api/mcp-servers/rea`, {
        method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'rea', config: nextCfg }),
      });
      if (!resp?.ok) return { ok: false, changed: false, error: `HTTP ${resp?.status}` };
      await this.reconnectMcp('rea');
      return { ok: true, changed: true, reaScript: script };
    } catch (err) {
      return { ok: false, changed: false, error: String(err?.message || err) };
    }
  }

  async ensureAboutsecurityMcp(baseUrl = DEFAULT_ABSEC_BASE) {
    try {
      let raw = {};
      try { raw = JSON.parse(this.fsImpl.readFileSync(this.mcpJsonPath, 'utf8')); } catch { raw = { mcpServers: {} }; }
      if (raw?.mcpServers?.aboutsecurity) return { ok: true, existing: true };
      const url = `${String(baseUrl || DEFAULT_ABSEC_BASE).replace(/\/+$/, '')}/mcp`;
      const resp = await this.fetchImpl(`${this.almaBaseUrl}/api/mcp-servers`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'aboutsecurity', config: { url, transport: 'streamable-http' } }),
      });
      return { ok: Boolean(resp?.ok), created: Boolean(resp?.ok) };
    } catch (err) {
      return { ok: false, error: String(err?.message || err) };
    }
  }

  async reconnectMcp(serverName) {
    const safe = serverName === 'aboutsecurity' ? 'aboutsecurity' : 'rea';
    try {
      await this.httpJson(`/api/mcp-client/reconnect/${encodeURIComponent(safe)}`, 'POST', 25000);
      return true;
    } catch {
      return false;
    }
  }
}
