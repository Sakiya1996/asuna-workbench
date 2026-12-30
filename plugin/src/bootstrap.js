// 白板机逆向/安全工具链补全与环境绑定中心。
// 覆盖：REA CLI+技能对齐、完整 JDK、Ghidra、JADX Bridge 0.7.1、ADB platform-tools、Frida(Python venv)。
// 所有写 REA 环境变量操作都走官方 PUT /api/mcp-servers/rea 合并 env 后重连 MCP，不破坏原有 env。

import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { downloadWithFallback, downloadParallelRanges } from './download.js';
import { mergeReaEnv } from './tool-installer.js';
import { DEFAULT_NODE_EXE, DEFAULT_REA_SCRIPT } from './integrations.js';

const execFileAsync = promisify(execFile);

// REA 6.5.0 源码 dist/android/JadxRelease.js 中审计固定的官方 JAR 与 SHA-256
export const JADX_OFFICIAL = Object.freeze({
  version: '0.7.1',
  sha256: '6e5eacf500b64292bfb73c49797c1958f6ee44646e43e868039ae7feb573ff75',
  repo: '1013503897/jadx-headless-mcp',
  tag: 'v0.7.1',
  name: 'jadx-headless-mcp-0.7.1-all.jar',
  browserUrl: 'https://github.com/1013503897/jadx-headless-mcp/releases/download/v0.7.1/jadx-headless-mcp-0.7.1-all.jar',
});

// context1337 Windows x64 预编译包（由发行方在 Release 中提供，含 absec.exe 与 data/builtin.db 等索引数据）
// sha256 在打包发布时同步更新，用于下载完整性校验（留空则跳过哈希比对）。
export const ABSEC_WIN_BUNDLE = Object.freeze({
  tag: 'context1337-win-x64-v0.9.2',
  name: 'context1337-windows-x64.zip',
  browserUrl: 'https://github.com/Sakiya1996/asuna-workbench/releases/download/context1337-win-x64-v0.9.2/context1337-windows-x64.zip',
  sha256: '2fe98e96ca817593fe78c9c25bb7f67f0e0d6cd0c0da14f25c7d55116ac277b2',
});

export const GOOGLE_PLATFORM_TOOLS_URL = 'https://dl.google.com/android/repository/platform-tools-latest-windows.zip';
export const TAR_EXE = 'C:\\Windows\\System32\\tar.exe';
const ALMA_LOCAL = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
export const ALMA_BUNDLED_UV = path.join(ALMA_LOCAL, 'Programs', 'Alma', 'alma-server', 'resources', 'uv', 'uv.exe');

export const DEFAULT_TOOLCHAIN_ROOT = process.env.LOCALAPPDATA
  ? path.join(process.env.LOCALAPPDATA, 'AsunaToolchain')
  : path.join(os.homedir(), '.asuna-toolchain');

async function existsAsync(fsPromises, p) {
  try { await fsPromises.stat(p); return true; } catch { return false; }
}

async function sha256File(filePath) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha256');
    const s = fs.createReadStream(filePath);
    s.on('error', reject);
    s.on('data', (d) => h.update(d));
    s.on('end', () => resolve(h.digest('hex')));
  });
}

// 在给定目录及其有限深度内寻找满足条件的目标目录/文件
async function findDirMatching(fsPromises, rootDir, predicate, maxDepth = 3) {
  async function walk(dir, depth) {
    if (await predicate(dir)) return dir;
    if (depth >= maxDepth) return null;
    let entries = [];
    try { entries = await fsPromises.readdir(dir, { withFileTypes: true }); } catch { return null; }
    for (const e of entries) {
      if (!e.isDirectory()) continue;
      if (e.name.startsWith('.') || e.name === 'node_modules') continue;
      const found = await walk(path.join(dir, e.name), depth + 1);
      if (found) return found;
    }
    return null;
  }
  if (!(await existsAsync(fsPromises, rootDir))) return null;
  return walk(rootDir, 0);
}

async function findTsharkDir(fsPromises, roots) {
  for (const r of roots.filter(Boolean)) {
    const d = await findDirMatching(fsPromises, r, async (dir) => existsAsync(fsPromises, path.join(dir, 'tshark.exe')), 6);
    if (d) return d;
  }
  return '';
}

export class BootstrapService {
  constructor(opts = {}) {
    this.root = opts.root || DEFAULT_TOOLCHAIN_ROOT;
    this.mcpJsonPath = opts.mcpJsonPath || path.join(os.homedir(), '.config', 'alma', 'mcp.json');
    this.almaBaseUrl = opts.almaBaseUrl || `http://127.0.0.1:${process.env.ALMA_PORT || 23001}`;
    this.fetchImpl = opts.fetchImpl || globalThis.fetch.bind(globalThis);
    this.fsPromises = opts.fsPromises || fs.promises;
    this.execImpl = opts.execImpl || execFileAsync;
    this.sleep = opts.sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.reaService = opts.reaService || null;
    this.absecService = opts.absecService || null;
    this.nodeExe = opts.nodeExe || (fs.existsSync(DEFAULT_NODE_EXE) ? DEFAULT_NODE_EXE : process.execPath);
    this.uvExe = opts.uvExe || (fs.existsSync(ALMA_BUNDLED_UV) ? ALMA_BUNDLED_UV : 'uv');
    this.tarExe = opts.tarExe || TAR_EXE;
  }

  readMcpJson() {
    try { return JSON.parse(fs.readFileSync(this.mcpJsonPath, 'utf8')); } catch { return { mcpServers: {} }; }
  }

  // 官方接口更新 REA MCP 环境变量并触发后台刷新 + 主动重连等待上线
  async updateReaEnv(patch, { reconnect = true } = {}) {
    const raw = this.readMcpJson();
    const existing = raw?.mcpServers?.rea || {};
    const env = mergeReaEnv(existing.env, patch || {});
    for (const k of Object.keys(env)) if (env[k] === null || env[k] === undefined) delete env[k];

    const command = existing.command || this.nodeExe;
    let args = existing.args;
    if (!Array.isArray(args) || args.length === 0) args = [path.join(this.root, 'rea-cli', 'node_modules', 'rea-agents', 'scripts', 'rea.mjs'), 'mcp'];

    const resp = await this.fetchImpl(`${this.almaBaseUrl}/api/mcp-servers/rea`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'rea', config: { command, args, env } }),
    });
    if (!resp.ok) throw new Error(`更新 REA MCP 环境变量失败：HTTP ${resp.status}`);

    if (reconnect) {
      await this.fetchImpl(`${this.almaBaseUrl}/api/mcp-client/reconnect/rea`, { method: 'POST' }).catch(() => {});
      for (let i = 0; i < 15; i++) {
        await this.sleep(800);
        try {
          const r = await this.fetchImpl(`${this.almaBaseUrl}/api/mcp-client/status`, { signal: AbortSignal.timeout(3000) });
          if (r.ok) {
            const d = await r.json();
            const srv = (d.servers || []).find((s) => s.name === 'rea');
            if (srv?.initialized) break;
          }
        } catch { /* keep polling */ }
      }
    }
    this.reaService?.setExtraEnv?.(env);
    return env;
  }

  async exec(cmd, args, timeoutMs = 30000, extraEnv = {}) {
    try {
      const r = await this.execImpl(cmd, args, {
        timeout: timeoutMs, windowsHide: true, maxBuffer: 8 * 1024 * 1024,
        env: { ...process.env, ...extraEnv },
      });
      return { ok: true, stdout: String(r?.stdout || ''), stderr: String(r?.stderr || '') };
    } catch (err) {
      return { ok: false, stdout: String(err?.stdout || ''), stderr: String(err?.stderr || err?.message || err), code: err?.code };
    }
  }

  async extractArchive(archivePath, destDir, onProgress) {
    await this.fsPromises.mkdir(destDir, { recursive: true });
    onProgress?.({ phase: 'extracting', label: `正在用系统 tar 解压到 ${destDir}…` });
    const r = await this.exec(this.tarExe, ['-xf', archivePath, '-C', destDir], 600000);
    if (!r.ok) throw new Error(`tar 解压失败：${(r.stderr || r.stdout || '').slice(0, 300)}`);
  }

  // 全面检测白板机当前工具就绪情况（真实查文件系统与 mcp.json env）
  async detectTools() {
    const mcpEnv = this.readMcpJson()?.mcpServers?.rea?.env || {};
    const out = {};

    // 1. Node（Alma 自带，白板机天然具备）
    const nodeVer = await this.exec(this.nodeExe, ['-v'], 8000);
    out.node = { ready: nodeVer.ok, detail: nodeVer.ok ? `${nodeVer.stdout.trim()}（Alma 自带运行时，免安装）` : this.nodeExe, path: this.nodeExe };

    // 2. REA CLI
    let reaScript = '';
    if (Array.isArray(this.readMcpJson()?.mcpServers?.rea?.args)) {
      const a = this.readMcpJson().mcpServers.rea.args.find((x) => typeof x === 'string' && x.endsWith('rea.mjs'));
      if (a && await existsAsync(this.fsPromises, a)) reaScript = a;
    }
    if (!reaScript && await existsAsync(this.fsPromises, DEFAULT_REA_SCRIPT)) reaScript = DEFAULT_REA_SCRIPT;
    const managedReaScript = path.join(this.root, 'rea-cli', 'node_modules', 'rea-agents', 'scripts', 'rea.mjs');
    if (!reaScript && await existsAsync(this.fsPromises, managedReaScript)) reaScript = managedReaScript;
    let reaVer = '';
    if (reaScript) {
      const v = await this.exec(this.nodeExe, [reaScript, '--version'], 15000);
      reaVer = v.ok ? v.stdout.trim().split(/\r?\n/)[0] : '';
    }
    out.reaCli = { ready: Boolean(reaScript), version: reaVer, detail: reaScript || '未安装 REA CLI（下方可一键安装并自动对齐配套技能）' };

    // 3. 完整 JDK（必须同时有 java.exe 与 javac.exe，JRE 不够）
    const javaHome = mcpEnv.JAVA_HOME || process.env.JAVA_HOME || '';
    const jDirs = [javaHome, 'D:/SecTools', 'C:/Program Files/Java', 'C:/Program Files/Eclipse Adoptium', 'C:/Program Files/Zulu', path.join(this.root, 'jdk')].filter(Boolean);
    let jdkDir = '';
    for (const base of jDirs) {
      const found = await findDirMatching(this.fsPromises, base, async (d) =>
        (await existsAsync(this.fsPromises, path.join(d, 'bin', 'java.exe'))) &&
        (await existsAsync(this.fsPromises, path.join(d, 'bin', 'javac.exe'))), 2);
      if (found) { jdkDir = found; break; }
    }
    out.jdk = { ready: Boolean(jdkDir), detail: jdkDir || '未检测到完整 JDK（需含 javac / jdk.compiler 模块）', path: jdkDir };

    // 4. Ghidra（检查 support/analyzeHeadless.bat 与原生反编译器目录）
    const ghDirs = [mcpEnv.GHIDRA_INSTALL_DIR, mcpEnv.REA_GHIDRA_INSTALL_DIR, process.env.GHIDRA_INSTALL_DIR, 'C:/rea-tools/ghidra', 'D:/SecTools/ghidra', path.join(this.root, 'ghidra')].filter(Boolean);
    let ghDir = '';
    for (const base of ghDirs) {
      const found = await findDirMatching(this.fsPromises, base, async (d) => existsAsync(this.fsPromises, path.join(d, 'support', 'analyzeHeadless.bat')), 2);
      if (found) { ghDir = found; break; }
    }
    out.ghidra = { ready: Boolean(ghDir), detail: ghDir || '未安装 Ghidra（支持在线下载或本地 zip 一键导入）', path: ghDir };

    // 5. JADX Bridge JAR（校验官方 SHA-256）
    const jCandidates = [];
    if (mcpEnv.REA_JADX_MCP_JAR) jCandidates.push(mcpEnv.REA_JADX_MCP_JAR);
    jCandidates.push(path.join(this.root, 'jadx', JADX_OFFICIAL.name));
    jCandidates.push(`C:/rea-tools/jadx-mcp/${JADX_OFFICIAL.name}`);
    let jJar = '', jHashOk = null;
    for (const c of jCandidates) {
      if (c && await existsAsync(this.fsPromises, c)) {
        jJar = c;
        try { jHashOk = (await sha256File(c)) === JADX_OFFICIAL.sha256; } catch { jHashOk = null; }
        if (jHashOk || jCandidates.indexOf(c) === jCandidates.length - 1) break;
      }
    }
    if (jJar && jHashOk === false && await existsAsync(this.fsPromises, `C:/rea-tools/jadx-mcp/${JADX_OFFICIAL.name}`)) {
      const alt = `C:/rea-tools/jadx-mcp/${JADX_OFFICIAL.name}`;
      try { if ((await sha256File(alt)) === JADX_OFFICIAL.sha256) { jJar = alt; jHashOk = true; } } catch { /* keep */ }
    }
    out.jadxBridge = {
      ready: Boolean(jJar && jHashOk !== false),
      hashVerified: jHashOk,
      detail: jJar ? (jHashOk === false ? `已找到 JAR 但非官方 0.7.1 审计哈希：${jJar}` : jJar) : '未安装 REA 指定的 JADX Bridge 0.7.1 JAR',
      path: jJar,
    };

    // 6. ADB platform-tools（检查配置的 env 路径是否真实存在，避免旧路径失效）
    const adbCandidates = [mcpEnv.REA_ADB_PATH, 'D:/platform-tools/adb.exe', 'C:/platform-tools/adb.exe', process.env.ANDROID_HOME ? path.join(process.env.ANDROID_HOME, 'platform-tools', 'adb.exe') : '', path.join(this.root, 'platform-tools', 'platform-tools', 'adb.exe')].filter(Boolean);
    let adbPath = '', adbBrokenEnv = false;
    for (const a of adbCandidates) {
      if (await existsAsync(this.fsPromises, a)) { adbPath = a; break; }
    }
    if (!adbPath && mcpEnv.REA_ADB_PATH) adbBrokenEnv = true;
    let adbVer = '';
    if (adbPath) {
      const v = await this.exec(adbPath, ['version'], 8000);
      adbVer = v.ok ? (v.stdout.split(/\r?\n/)[0] || 'adb 可用') : '';
    }
    out.adb = { ready: Boolean(adbPath), brokenEnv: adbBrokenEnv, version: adbVer, detail: adbPath ? `${adbVer || adbPath}${adbBrokenEnv ? '（注意：原 env 路径失效，已回退）' : ''}` : (adbBrokenEnv ? `原 REA_ADB_PATH 文件不存在，建议一键修复：${mcpEnv.REA_ADB_PATH}` : '未检测到 ADB（Google platform-tools）'), path: adbPath };

    // 7. Frida Python 工具链
    const managedFrida = path.join(this.root, 'py-frida', 'Scripts', 'frida.exe');
    let fridaBin = '';
    for (const c of [managedFrida, 'D:/SecTools/pyvenv/Scripts/frida.exe', 'D:/SecTools/venv/Scripts/frida.exe', 'D:/SecTools/frida/Scripts/frida.exe']) {
      if (await existsAsync(this.fsPromises, c)) { fridaBin = c; break; }
    }
    if (!fridaBin) {
      const w = await this.exec('where.exe', ['frida'], 6000);
      if (w.ok) fridaBin = w.stdout.trim().split(/\r?\n/)[0] || '';
    }
    let fridaVer = '';
    if (fridaBin) {
      const v = await this.exec(fridaBin, ['--version'], 10000);
      fridaVer = v.ok ? v.stdout.trim().split(/\r?\n/)[0] : '';
    }
    out.frida = { ready: Boolean(fridaBin), version: fridaVer, detail: fridaBin ? `Frida ${fridaVer || ''}（${path.dirname(fridaBin)}）` : '未在托管环境检测到 frida CLI（下方可一键用 Alma 内置 uv 安装）', path: fridaBin };

    // 8. Wireshark / tshark（抓包文件分析 CLI）
    let tsharkExe = '';
    const envTshark = mcpEnv.REA_TSHARK_COMMAND || '';
    if (envTshark && (await existsAsync(this.fsPromises, envTshark))) tsharkExe = envTshark;
    if (!tsharkExe) {
      const binDir = await findTsharkDir(this.fsPromises, [path.join(this.root, 'wireshark'), 'C:/Program Files/Wireshark', 'C:/Program Files (x86)/Wireshark']);
      if (binDir) tsharkExe = path.join(binDir, 'tshark.exe');
    }
    if (!tsharkExe) {
      const w = await this.exec('where.exe', ['tshark'], 6000);
      if (w.ok) tsharkExe = w.stdout.trim().split(/\r?\n/)[0] || '';
    }
    let wsVer = '', wsBinDir = tsharkExe ? path.dirname(tsharkExe) : '';
    if (tsharkExe) {
      const v = await this.exec(tsharkExe, ['--version'], 10000);
      wsVer = v.ok ? v.stdout.trim().split(/\r?\n/)[0] : '';
    }
    out.wireshark = {
      ready: Boolean(tsharkExe), version: wsVer, path: wsBinDir,
      detail: tsharkExe ? `tshark 可用（${wsBinDir}）` : '未安装 Wireshark（下方可一键免管理员便携安装并自动接入 REA）',
    };

    return out;
  }

  // 1. 安装/修复 REA CLI（走 npmmirror 加速，npm 缺失时自动引导 npm，并同步配套 Skill 保持版本一致）
  async installReaCli({ version = '6.5.0', registry = 'https://registry.npmmirror.com' } = {}, onProgress) {
    await this.fsPromises.mkdir(this.root, { recursive: true });
    // 定位 npm-cli.js；找不到则从 npmmirror 下载 npm 包引导
    let npmCli = '';
    const candidates = [
      path.join(path.dirname(this.nodeExe), 'node_modules', 'npm', 'bin', 'npm-cli.js'),
      path.join(ALMA_LOCAL, 'hermes', 'node', 'node_modules', 'npm', 'bin', 'npm-cli.js'),
    ];
    for (const c of candidates) if (await existsAsync(this.fsPromises, c)) { npmCli = c; break; }

    if (!npmCli) {
      onProgress?.({ label: '本机无 npm-cli，正在从 npmmirror 引导便携 npm…', percent: 5 });
      const meta = await this._fetchJson(`${registry}/npm/latest`);
      const tgz = path.join(this.root, 'npm-bootstrap.tgz');
      await downloadWithFallback({
        sources: [{ label: 'npmmirror npm', url: meta.dist.tarball }],
        destPath: tgz, fetchImpl: this.fetchImpl, fsPromises: this.fsPromises,
      });
      const npmExtract = path.join(this.root, 'npm-bootstrap');
      await this.extractArchive(tgz, npmExtract, onProgress);
      const found = await findDirMatching(this.fsPromises, npmExtract, async (d) => existsAsync(this.fsPromises, path.join(d, 'bin', 'npm-cli.js')), 3);
      if (!found) throw new Error('npm 引导解压后未找到 bin/npm-cli.js');
      npmCli = path.join(found, 'bin', 'npm-cli.js');
    }

    const prefix = path.join(this.root, 'rea-cli');
    onProgress?.({ label: `正在安装 rea-agents@${version} 及其依赖（registry=${registry}）…`, percent: 15 });
    const args = [npmCli, 'install', '--prefix', prefix, `rea-agents@${version}`, '--no-audit', '--no-fund', `--registry=${registry}`];
    const r = await this.exec(this.nodeExe, args, 900000, { npm_config_registry: registry });
    if (!r.ok) throw new Error(`npm 安装 REA CLI 失败：${(r.stderr || r.stdout).slice(-400)}`);

    const reaScript = path.join(prefix, 'node_modules', 'rea-agents', 'scripts', 'rea.mjs');
    if (!(await existsAsync(this.fsPromises, reaScript))) throw new Error('REA CLI 安装后未找到 scripts/rea.mjs');
    onProgress?.({ label: 'REA CLI 安装完成，正在配置 Alma MCP 与对齐配套技能…', percent: 75 });

    // 写入 mcp.json（若已存在则更新 command/args；若不存在则新增 rea 条目）
    const raw = this.readMcpJson();
    raw.mcpServers = raw.mcpServers || {};
    const prevEnv = raw.mcpServers.rea?.env || {};
    const nextCfg = { command: this.nodeExe, args: [reaScript, 'mcp'], env: prevEnv };
    const method = raw.mcpServers.rea ? 'PUT' : 'POST';
    const url = raw.mcpServers.rea ? `${this.almaBaseUrl}/api/mcp-servers/rea` : `${this.almaBaseUrl}/api/mcp-servers`;
    const resp = await this.fetchImpl(url, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'rea', config: nextCfg }) });
    if (!resp.ok) throw new Error(`写入 Alma REA MCP 配置失败：HTTP ${resp.status}`);

    // 同步 npm 包内自带技能到 ~/.agents/skills/reverse-engineer-anything（保持 CLI/MCP/技能同版本）
    let skillMsg = '包内未找到 skills 目录，跳过技能同步';
    const bundledSkill = path.join(prefix, 'node_modules', 'rea-agents', 'skills', 'reverse-engineer-anything');
    if (await existsAsync(this.fsPromises, bundledSkill)) {
      const targetSkillRoot = path.join(os.homedir(), '.agents', 'skills');
      const targetSkill = path.join(targetSkillRoot, 'reverse-engineer-anything');
      await this.fsPromises.mkdir(targetSkillRoot, { recursive: true });
      if (await existsAsync(this.fsPromises, targetSkill)) {
        const bak = targetSkill + '.bak-before-bootstrap';
        if (!(await existsAsync(this.fsPromises, bak))) await this.fsPromises.rename(targetSkill, bak);
        else await this.fsPromises.rm(targetSkill, { recursive: true, force: true });
      }
      await this.fsPromises.cp(bundledSkill, targetSkill, { recursive: true });
      skillMsg = `已同步配套技能到 ${targetSkill}（旧技能已备份）`;
    }

    this.reaService?.setReaScript?.(reaScript);
    await this.fetchImpl(`${this.almaBaseUrl}/api/mcp-client/reconnect/rea`, { method: 'POST' }).catch(() => {});
    onProgress?.({ label: `REA MCP 已指向新版本并请求重连；${skillMsg}`, percent: 100 });
    return { ok: true, reaScript, version, skillMsg };
  }

  // 1.5 一键部署 context1337（AboutSecurity 本地知识库服务）：解压预编译包 → 写隐藏启动 VBS → 注册 MCP → 拉起服务
  async installAbsec({ url = '', localZipPath = '', destDir = '', force = false } = {}, onProgress = () => {}) {
    const baseDir = destDir || process.env.ABSEC_HOME || path.join(ALMA_LOCAL, 'context1337');
    const dataDir = path.join(baseDir, 'data');
    const exePath = path.join(baseDir, 'absec.exe');
    const vbsPath = path.join(baseDir, 'context1337-hidden.vbs');
    await this.fsPromises.mkdir(baseDir, { recursive: true });

    const hasFiles = (await existsAsync(this.fsPromises, exePath)) && (await existsAsync(this.fsPromises, path.join(dataDir, 'builtin.db')));
    if (!hasFiles || force || localZipPath) {
      let zipPath = localZipPath;
      if (!zipPath) {
        zipPath = path.join(this.root, 'downloads', ABSEC_WIN_BUNDLE.name);
        const primary = url || ABSEC_WIN_BUNDLE.browserUrl;
        const sources = [
          { label: 'GitHub Release', url: primary },
          { label: 'ghfast 加速镜像', url: `https://ghfast.top/${primary}` },
          { label: 'gh-proxy 加速镜像', url: `https://gh-proxy.com/${primary}` },
        ];
        await downloadWithFallback({
          sources, destPath: zipPath, fetchImpl: this.fetchImpl, fsPromises: this.fsPromises, stallMs: 60000,
          onProgress: (p) => {
            if (p.phase === 'downloading') {
              const pct = p.total ? Math.round((p.received / p.total) * 50) : 5;
              onProgress({ label: `下载 AboutSecurity 知识库包：${(p.received / 1048576).toFixed(1)} / ${p.total ? (p.total / 1048576).toFixed(0) : '?'} MB`, percent: pct });
            } else onProgress({ label: p.message || `连接 ${p.sourceLabel}…`, percent: 2 });
          },
        });
        if (ABSEC_WIN_BUNDLE.sha256 && !(await sha256File(zipPath) === ABSEC_WIN_BUNDLE.sha256)) {
          await this.fsPromises.rm(zipPath, { force: true }).catch(() => {});
          throw new Error('context1337 知识库包 SHA-256 校验失败，已删除损坏压缩包');
        }
      }
      onProgress({ label: `正在解压知识库到 ${baseDir}…`, percent: 55 });
      await this.extractArchive(zipPath, baseDir, onProgress);
      if (!localZipPath) await this.fsPromises.rm(zipPath, { force: true }).catch(() => {});
      if (!(await existsAsync(this.fsPromises, exePath))) throw new Error('解压后未找到 absec.exe（压缩包根目录需直接包含 absec.exe 与 data/）');
    }

    if (!(await existsAsync(this.fsPromises, vbsPath))) {
      const vbs = [
        'Option Explicit',
        'Dim sh, fso, baseDir, exePath, dataDir, logPath, cmd',
        'Set sh = CreateObject("WScript.Shell")',
        'Set fso = CreateObject("Scripting.FileSystemObject")',
        'baseDir = fso.GetParentFolderName(WScript.ScriptFullName)',
        'exePath = baseDir & "\\absec.exe"',
        'dataDir = baseDir & "\\data"',
        'logPath = baseDir & "\\context1337.log"',
        'cmd = "cmd.exe /c """ & Chr(34) & exePath & Chr(34) & " serve --port 1337 --data-dir " & Chr(34) & dataDir & Chr(34) & " >> " & Chr(34) & logPath & Chr(34) & " 2>&1"""',
        'sh.Run cmd, 0, False',
        '',
      ].join('\r\n');
      await this.fsPromises.writeFile(vbsPath, vbs, 'utf8');
    }

    onProgress({ label: '正在注册 aboutsecurity MCP 并启动本地服务…', percent: 75 });
    const baseUrl = this.absecService?.baseUrl || process.env.ABSEC_BASE_URL || 'http://127.0.0.1:1337';
    try {
      const raw = this.readMcpJson();
      if (!raw.mcpServers?.aboutsecurity) {
        await this.fetchImpl(`${this.almaBaseUrl}/api/mcp-servers`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: 'aboutsecurity', config: { url: `${baseUrl.replace(/\/+$/, '')}/mcp`, transport: 'streamable-http' } }),
        });
      }
    } catch { /* 注册失败时后续 reconnect 或面板重连仍可补登 */ }

    let online = false;
    if (this.absecService) {
      this.absecService.vbsPath = vbsPath;
      this.absecService.dataDir = dataDir;
      online = await this.absecService.ensureRunning(true);
      await this.reaService?.ensureAboutsecurityMcp?.(baseUrl);
      await this.reaService?.reconnectMcp?.('aboutsecurity');
    } else {
      try {
        const child = spawn('wscript.exe', [vbsPath], { detached: true, stdio: 'ignore', windowsHide: true });
        child.unref?.();
      } catch { /* ignore */ }
      for (let i = 0; i < 20 && !online; i++) {
        await this.sleep(500);
        try { const r = await this.fetchImpl(`${baseUrl.replace(/\/+$/, '')}/api/health`); online = Boolean(r.ok); } catch { /* retry */ }
      }
      await this.fetchImpl(`${this.almaBaseUrl}/api/mcp-client/reconnect/aboutsecurity`, { method: 'POST' }).catch(() => {});
    }
    onProgress({ label: online ? 'AboutSecurity 本地服务与 MCP 已就绪' : '知识库文件已部署，但服务未在预期时间内上线，请查看安装目录 context1337.log', percent: 100 });
    if (!online) throw new Error('知识库已部署到 ' + baseDir + '，但服务 10 秒内未响应 /api/health（请检查端口 1337 占用或查看 context1337.log）');
    return { ok: true, home: baseDir, vbsPath, dataDir, online };
  }

  // 2. 一键安装完整 JDK 25（Azul Zulu 官方 CDN 实测 ~1.1MB/s，免 GitHub 限速）
  async installJdk(onProgress) {
    onProgress?.({ label: '查询 Azul Zulu JDK 25 官方 CDN 包信息…', percent: 3 });
    const api = 'https://api.azul.com/metadata/v1/zulu/packages/?java_version=25&os=windows&arch=x64&archive_type=zip&java_package_type=jdk&release_status=ga&latest=true&page_size=20';
    const resp = await this.fetchImpl(api, { signal: AbortSignal.timeout(20000) });
    if (!resp.ok) throw new Error(`Azul 元数据接口失败：HTTP ${resp.status}`);
    const list = await resp.json();
    const pkg = (Array.isArray(list) ? list : []).find((x) => {
      const u = String(x.download_url || '');
      return u.endsWith('.zip') && !/crac|-fx/i.test(u);
    });
    if (!pkg) throw new Error('Azul 返回列表中没有标准 Zulu JDK 25 zip 包');

    const zipPath = path.join(this.root, 'jdk25.zip');
    await this.fsPromises.mkdir(this.root, { recursive: true });
    await downloadWithFallback({
      sources: [
        { label: 'Azul Zulu CDN', url: pkg.download_url },
        { label: 'Azul Zulu CDN（断流重试 1）', url: pkg.download_url },
        { label: 'Azul Zulu CDN（断流重试 2）', url: pkg.download_url },
      ],
      destPath: zipPath, fetchImpl: this.fetchImpl, fsPromises: this.fsPromises, stallMs: 60000,
      onProgress: (p) => {
        if (p.phase === 'downloading') {
          const pct = p.total ? Math.round((p.received / p.total) * 60) : 20;
          onProgress?.({ label: `下载 JDK 25：${(p.received / 1048576).toFixed(1)} / ${p.total ? (p.total / 1048576).toFixed(0) : '?'} MB（${(p.speedBps / 1048576).toFixed(2)} MB/s）`, percent: pct });
        } else onProgress?.({ label: p.message || `连接 ${p.sourceLabel}…`, percent: 2 });
      },
    });

    const extractTo = path.join(this.root, 'jdk', `zulu25-${Date.now()}`);
    await this.extractArchive(zipPath, extractTo, onProgress);
    const jdkDir = await findDirMatching(this.fsPromises, extractTo, async (d) =>
      (await existsAsync(this.fsPromises, path.join(d, 'bin', 'java.exe'))) &&
      (await existsAsync(this.fsPromises, path.join(d, 'bin', 'javac.exe'))), 3);
    if (!jdkDir) throw new Error('解压后未找到含 javac.exe 的完整 JDK 目录');

    onProgress?.({ label: '写入 JAVA_HOME 与 JDK bin PATH，并重启 REA MCP…', percent: 88 });
    await this.updateReaEnv({ JAVA_HOME: jdkDir });
    try { await this.fsPromises.unlink(zipPath); } catch { /* cleanup zip after success */ }
    onProgress?.({ label: `JDK 25 就绪：${jdkDir}`, percent: 100 });
    return { ok: true, path: jdkDir };
  }

  // 3. 安装 JADX Bridge 0.7.1（强制校验 REA 官方 SHA-256；支持本地 JAR 路径导入）
  async installJadxBridge({ mode = 'online', jarPath = '' } = {}, onProgress) {
    const target = path.join(this.root, 'jadx', JADX_OFFICIAL.name);
    await this.fsPromises.mkdir(path.dirname(target), { recursive: true });

    if (mode === 'local') {
      if (!jarPath || !(await existsAsync(this.fsPromises, jarPath))) throw new Error(`本地 JAR 路径不存在：${jarPath}`);
      onProgress?.({ label: '正在计算本地 JAR 的 SHA-256 与官方哈希比对…', percent: 40 });
      const h = await sha256File(jarPath);
      if (h !== JADX_OFFICIAL.sha256) throw new Error(`JAR SHA-256 哈希与 REA 官方审计值不符（期望 ${JADX_OFFICIAL.sha256.slice(0, 16)}…，实际 ${h.slice(0, 16)}…）。请使用官方 0.7.1 包。`);
      await this.fsPromises.copyFile(jarPath, target);
    } else {
      onProgress?.({ label: '准备下载 JADX Bridge 0.7.1（40.65MB）…', percent: 2 });
      let assetId = '571963366';
      try {
        const rel = await this._fetchJson(`https://api.github.com/repos/${JADX_OFFICIAL.repo}/releases/tags/${JADX_OFFICIAL.tag}`);
        const found = (rel?.assets || []).find((a) => a.name === JADX_OFFICIAL.name && a.id);
        if (found) assetId = String(found.id);
      } catch { /* API 失败时使用审计固定 asset id */ }
      const apiAssetUrl = `https://api.github.com/repos/${JADX_OFFICIAL.repo}/releases/assets/${assetId}`;
      const parUrls = [
        { label: 'GitHub 直连并发', url: JADX_OFFICIAL.browserUrl },
        { label: 'ghfast 镜像并发', url: `https://ghfast.top/${JADX_OFFICIAL.browserUrl}` },
        { label: 'gh-proxy 镜像并发', url: `https://gh-proxy.com/${JADX_OFFICIAL.browserUrl}` },
      ];
      let parOk = false;
      for (const cand of parUrls) {
        try {
          await downloadParallelRanges({
            url: cand.url, destPath: target, expectedBytes: 42619858, connections: 10, chunkSize: 4 * 1024 * 1024,
            fetchImpl: this.fetchImpl, fsPromises: this.fsPromises, chunkTimeoutMs: 60000,
            onProgress: (p) => {
              if (p.phase === 'downloading') onProgress?.({ label: `并发下载 JADX JAR（${cand.label}）：${(p.received / 1048576).toFixed(1)} / 40.65 MB（${(p.speedBps / 1048576).toFixed(2)} MB/s）`, percent: p.total ? 2 + Math.round((p.received / p.total) * 68) : 5 });
            },
          });
          parOk = true;
          break;
        } catch { /* 不支持分段或网络异常，切下一通道 */ }
      }
      if (!parOk) {
        const sources = [
          { label: 'GitHub API 资产通道', url: apiAssetUrl, headers: { Accept: 'application/octet-stream' }, expectedBytes: 42600000 },
          { label: '加速镜像 ghfast', url: `https://ghfast.top/${JADX_OFFICIAL.browserUrl}`, expectedBytes: 42600000 },
          { label: 'GitHub 官方直连', url: JADX_OFFICIAL.browserUrl, expectedBytes: 42600000 },
          { label: '加速镜像 gh-proxy', url: `https://gh-proxy.com/${JADX_OFFICIAL.browserUrl}`, expectedBytes: 42600000 },
        ];
        await downloadWithFallback({
          sources, destPath: target, fetchImpl: this.fetchImpl, fsPromises: this.fsPromises,
          stallMs: 30000, minSpeedBps: 200 * 1024, lowSpeedGraceMs: 15000,
          onProgress: (p) => {
            if (p.phase === 'downloading') {
              const pct = p.total ? 2 + Math.round((p.received / p.total) * 68) : 20;
              onProgress?.({ label: `下载 JADX JAR（${p.sourceLabel}）：${(p.received / 1048576).toFixed(1)} MB（${(p.speedBps / 1024).toFixed(0)} KB/s）`, percent: pct });
            } else onProgress?.({ label: p.message || `尝试 ${p.sourceLabel}…`, percent: 2 });
          },
        });
      }
      onProgress?.({ label: '下载完成，正在校验官方 SHA-256…', percent: 74 });
      const h = await sha256File(target);
      if (h !== JADX_OFFICIAL.sha256) {
        try { await this.fsPromises.unlink(target); } catch { /* ignore */ }
        throw new Error(`JAR SHA-256 校验不通过（${h}），已删除。建议使用“本地 JAR 路径导入”。`);
      }
    }

    onProgress?.({ label: '写入 REA_JADX_MCP_JAR 并刷新 REA MCP…', percent: 88 });
    await this.updateReaEnv({ REA_JADX_MCP_JAR: target });
    onProgress?.({ label: `JADX Bridge 0.7.1 配置完成：${target}`, percent: 100 });
    return { ok: true, path: target };
  }

  // 4. 安装 Ghidra：online 多源下载（大文件配低速换源）或 localZip 本地压缩包一键解压绑定
  async installGhidra({ mode = 'online', zipPath = '', signal = null } = {}, onProgress) {
    await this.fsPromises.mkdir(path.join(this.root, 'ghidra'), { recursive: true });
    let archive = zipPath;

    if (mode === 'local') {
      if (!archive || !(await existsAsync(this.fsPromises, archive))) throw new Error(`本地 Ghidra zip 路径不存在：${archive}`);
    } else {
      onProgress?.({ label: '查询 Ghidra 官方最新 Release…', percent: 2 });
      const rel = await this._fetchJson('https://api.github.com/repos/NationalSecurityAgency/ghidra/releases/latest');
      const asset = (rel.assets || []).find((a) => a.name.endsWith('.zip'));
      if (!asset) throw new Error('Ghidra 最新 Release 中未找到 zip 资产');
      archive = path.join(this.root, 'ghidra', asset.name);
      const rawUrl = asset.browser_download_url;
      const parallelUrls = [
        { label: 'GitHub 直连并发', url: rawUrl },
        { label: 'ghproxy.net 镜像并发', url: `https://ghproxy.net/${rawUrl}` },
        { label: 'gh-proxy 镜像并发', url: `https://gh-proxy.com/${rawUrl}` },
      ];
      let parallelOk = false;
      const parErrors = [];
      for (const cand of parallelUrls) {
        try {
          await downloadParallelRanges({
            url: cand.url, destPath: archive, expectedBytes: asset.size, connections: 14, chunkSize: 4 * 1024 * 1024,
            fetchImpl: this.fetchImpl, fsPromises: this.fsPromises, chunkTimeoutMs: 90000, signal,
            onProgress: (p) => {
              if (p.phase === 'downloading') onProgress?.({ label: `并发下载 Ghidra（${cand.label}）：${(p.received / 1048576).toFixed(1)} / ${(p.total / 1048576).toFixed(0)} MB（${(p.speedBps / 1048576).toFixed(2)} MB/s）`, percent: Math.min(60, Math.round((p.received / p.total) * 60)) });
            },
          });
          parallelOk = true;
          break;
        } catch (err) {
          parErrors.push(`${cand.label}: ${err?.message || err}`);
          onProgress?.({ label: `${cand.label} 并发不可用，切换下一通道…`, percent: 3 });
        }
      }
      if (!parallelOk) {
        onProgress?.({ label: `并发下载未成功，回退多源单流下载（${parErrors.join('；').slice(0, 120)}）`, percent: 3 });
        const sources = [
          { label: '加速镜像 ghproxy.net', url: `https://ghproxy.net/${rawUrl}`, expectedBytes: asset.size },
          { label: '加速镜像 gh-proxy', url: `https://gh-proxy.com/${rawUrl}`, expectedBytes: asset.size },
          { label: 'GitHub API 资产通道', url: asset.url, headers: { Accept: 'application/octet-stream' }, expectedBytes: asset.size },
        ];
        await downloadWithFallback({
          sources, destPath: archive, fetchImpl: this.fetchImpl, fsPromises: this.fsPromises,
          stallMs: 45000, minSpeedBps: 900 * 1024, lowSpeedGraceMs: 20000,
          onProgress: (p) => {
            if (p.phase === 'downloading') {
              const pct = p.total ? 2 + Math.round((p.received / p.total) * 55) : 20;
              onProgress?.({ label: `下载 Ghidra（${p.sourceLabel}）：${(p.received / 1048576).toFixed(1)} / ${(p.total / 1048576).toFixed(0)} MB（${(p.speedBps / 1048576).toFixed(2)} MB/s）`, percent: pct });
            } else onProgress?.({ label: p.message || `尝试 ${p.sourceLabel}…`, percent: 2 });
          },
        });
      }
      const shaMatch = /SHA-256:\s*`?([0-9a-f]{64})`?/i.exec(String(rel.body || ''));
      if (shaMatch) {
        onProgress?.({ label: '正在校验 Ghidra 官方 SHA-256…', percent: 62 });
        const actual = await sha256File(archive);
        if (actual !== shaMatch[1].toLowerCase()) {
          await this.fsPromises.rm(archive, { force: true }).catch(() => {});
          throw new Error(`Ghidra 压缩包 SHA-256 与官方不符（期望 ${shaMatch[1].slice(0, 16)}…，实际 ${actual.slice(0, 16)}…），已删除`);
        }
      }
    }

    const extractDir = path.join(this.root, 'ghidra', `pkg-${Date.now()}`);
    await this.extractArchive(archive, extractDir, onProgress);
    const ghDir = await findDirMatching(this.fsPromises, extractDir, async (d) =>
      existsAsync(this.fsPromises, path.join(d, 'support', 'analyzeHeadless.bat')), 3);
    if (!ghDir) throw new Error('Ghidra 解压后未找到 support/analyzeHeadless.bat，请确认 zip 为官方完整包');

    onProgress?.({ label: '绑定 GHIDRA_INSTALL_DIR / REA_GHIDRA_INSTALL_DIR 并刷新 REA MCP…', percent: 92 });
    await this.updateReaEnv({ GHIDRA_INSTALL_DIR: ghDir, REA_GHIDRA_INSTALL_DIR: ghDir });
    onProgress?.({ label: `Ghidra 已绑定：${ghDir}`, percent: 100 });
    return { ok: true, path: ghDir };
  }

  // 5. 一键安装 ADB（Google 官方 platform-tools zip，实测 ~3MB/s，几秒完成）
  async installAdb(onProgress) {
    const zipPath = path.join(this.root, 'platform-tools.zip');
    await this.fsPromises.mkdir(this.root, { recursive: true });
    await downloadWithFallback({
      sources: [{ label: 'Google dl.google.com', url: GOOGLE_PLATFORM_TOOLS_URL }],
      destPath: zipPath, fetchImpl: this.fetchImpl, fsPromises: this.fsPromises, stallMs: 30000,
      onProgress: (p) => {
        if (p.phase === 'downloading') onProgress?.({ label: `下载 Google platform-tools：${(p.received / 1048576).toFixed(1)} MB（${(p.speedBps / 1048576).toFixed(2)} MB/s）`, percent: Math.round((p.total ? p.received / p.total : 0.4) * 60) });
      },
    });
    const extractDir = path.join(this.root, 'platform-tools');
    await this.extractArchive(zipPath, extractDir, onProgress);
    const adbPath = path.join(extractDir, 'platform-tools', 'adb.exe');
    if (!(await existsAsync(this.fsPromises, adbPath))) throw new Error('platform-tools 解压后未找到 adb.exe');
    const v = await this.exec(adbPath, ['version'], 10000);
    onProgress?.({ label: '写入 REA_ADB_PATH 并刷新 REA MCP…', percent: 90 });
    await this.updateReaEnv({ REA_ADB_PATH: adbPath });
    try { await this.fsPromises.unlink(zipPath); } catch { /* ignore */ }
    onProgress?.({ label: `ADB 安装完成：${v.ok ? v.stdout.split(/\r?\n/)[0] : adbPath}`, percent: 100 });
    return { ok: true, path: adbPath, version: v.stdout.split(/\r?\n/)[0] };
  }

  // 6. 一键安装 Frida Python 工具链（Alma 内置 uv + PyPI CDN，白板机免预装 Python）
  async installFrida(onProgress) {
    if (!(await existsAsync(this.fsPromises, this.uvExe)) && this.uvExe === ALMA_BUNDLED_UV) {
      throw new Error('未找到 Alma 内置 uv.exe，也无法使用系统 uv');
    }
    const venvDir = path.join(this.root, 'py-frida');
    onProgress?.({ label: '使用 Alma 内置 uv 创建 Python 3.12 独立环境（国内镜像源加速）…', percent: 10 });
    const uvMirrorEnv = { UV_PYTHON_INSTALL_MIRROR: 'https://registry.npmmirror.com/-/binary/python-build-standalone/', UV_DEFAULT_INDEX: 'https://pypi.tuna.tsinghua.edu.cn/simple' };
    let v = await this.exec(this.uvExe, ['venv', venvDir, '--python', '3.12'], 300000, uvMirrorEnv);
    if (!v.ok) v = await this.exec(this.uvExe, ['venv', venvDir, '--python', '3.12'], 300000, { UV_PYTHON_INSTALL_MIRROR: 'https://registry.npmmirror.com/-/binary/python-build-standalone/' });
    if (!v.ok) v = await this.exec(this.uvExe, ['venv', venvDir, '--python', '3.12'], 300000);
    if (!v.ok) throw new Error(`uv venv 创建失败：${(v.stderr || v.stdout).slice(-400)}`);

    const pyExe = path.join(venvDir, 'Scripts', 'python.exe');
    onProgress?.({ label: '安装 frida、frida-tools、objection（优先国内 PyPI 镜像）…', percent: 35 });
    const pipArgs = ['pip', 'install', '--python', pyExe];
    const packages = ['frida', 'frida-tools', 'objection'];
    let p = await this.exec(this.uvExe, [...pipArgs, '--index-url', 'https://pypi.tuna.tsinghua.edu.cn/simple', ...packages], 600000);
    if (!p.ok) p = await this.exec(this.uvExe, [...pipArgs, '--index-url', 'https://mirrors.aliyun.com/pypi/simple/', ...packages], 600000);
    if (!p.ok) p = await this.exec(this.uvExe, [...pipArgs, ...packages], 600000);
    if (!p.ok) throw new Error(`uv pip 安装 Frida 失败：${(p.stderr || p.stdout).slice(-400)}`);

    const fridaBin = path.join(venvDir, 'Scripts', 'frida.exe');
    const fv = await this.exec(fridaBin, ['--version'], 15000);
    onProgress?.({ label: `Frida 工具链就绪（版本 ${fv.stdout.trim()}，含 frida-ps / objection）`, percent: 100 });
    return { ok: true, binDir: path.dirname(fridaBin), version: fv.stdout.trim(), note: `命令行路径：${path.dirname(fridaBin)}（REA 内部 Frida 分析走其内置模块，这套 CLI 供脚本与终端调试使用）` };
  }

  async _fetchJson(url) {
    const r = await this.fetchImpl(url, { headers: { 'User-Agent': 'Asuna-Workbench-Bootstrap/1.0' }, signal: AbortSignal.timeout(25000) });
    if (!r.ok) throw new Error(`请求 ${url} 失败：HTTP ${r.status}`);
    return r.json();
  }

  
  // 确保有完整版 7z.exe（含 NSIS 解压模块与 7z.dll；系统没有时用 Windows 自带 msiexec /a 免 UAC 解开官方 MSI）
  async ensureSevenZip(onProgress = () => {}) {
    const candidates = [path.join(this.root, 'tools', '7zip'), path.join(this.root, 'tools', '7zip-bootstrap'), 'C:/Program Files/7-Zip', 'C:/Program Files (x86)/7-Zip'];
    for (const c of candidates) {
      const d = await findDirMatching(this.fsPromises, c, async (dir) =>
        (await existsAsync(this.fsPromises, path.join(dir, '7z.exe'))) && (await existsAsync(this.fsPromises, path.join(dir, '7z.dll'))), 3);
      if (d) return path.join(d, '7z.exe');
    }
    const w = await this.exec('where.exe', ['7z.exe'], 5000);
    if (w.ok) {
      const first = w.stdout.trim().split(/\r?\n/)[0];
      if (first && path.basename(first).toLowerCase() === '7z.exe') {
        const dir = path.dirname(first);
        if (fs.existsSync(path.join(dir, '7z.dll'))) return first;
      }
    }
    onProgress({ label: '正在引导内置解压器（下载官方 7-Zip MSI 并用 msiexec 免管理员展开）…', percent: 2 });
    const zipDir = path.join(this.root, 'tools', '7zip-bootstrap');
    await this.fsPromises.mkdir(zipDir, { recursive: true });
    const msiPath = path.join(zipDir, '7z-x64.msi');
    await downloadWithFallback({
      sources: [
        { label: '7-Zip 官方直链', url: 'https://7-zip.org/a/7z2501-x64.msi' },
        { label: '7-Zip 官方备用域名', url: 'https://www.7-zip.org/a/7z2501-x64.msi' },
      ],
      destPath: msiPath, fetchImpl: this.fetchImpl, fsPromises: this.fsPromises, stallMs: 30000,
    });
    const outDir = path.join(zipDir, 'extracted');
    const r = await this.exec('C:\\Windows\\System32\\msiexec.exe', ['/a', msiPath, '/qn', `TARGETDIR=${outDir}`], 120000);
    if (!r.ok) throw new Error(`7-Zip 引导解压失败（msiexec）：${(r.stderr || r.stdout || '').slice(0, 200)}`);
    const d = await findDirMatching(this.fsPromises, outDir, async (dir) =>
      (await existsAsync(this.fsPromises, path.join(dir, '7z.exe'))) && (await existsAsync(this.fsPromises, path.join(dir, '7z.dll'))), 4);
    if (!d) throw new Error('MSI 展开后未找到完整 7z.exe');
    await this.fsPromises.rm(msiPath, { force: true }).catch(() => {});
    return path.join(d, '7z.exe');
  }

  // Wireshark 免管理员一键安装：并发下载官方包 → 7z -tnsis 纯解压（无 GUI / 无 UAC / 无需 Npcap 驱动）→ 写入 REA env
  async installWireshark(onProgress = () => {}) {
    const baseDir = path.join(this.root, 'wireshark');
    const targetDir = path.join(baseDir, 'portable');
    await this.fsPromises.mkdir(targetDir, { recursive: true });
    const installer = path.join(baseDir, 'WiresharkPortable64_latest.paf.exe');

    const direct = 'https://2.na.dl.wireshark.org/win64/WiresharkPortable64_latest.paf.exe';
    const instSize = await this.fsPromises.stat(installer).then((s) => s.size).catch(() => 0);
    if (instSize < 50 * 1024 * 1024) {
      onProgress?.({ label: '下载 Wireshark Portable 官方包（免管理员、免 Npcap 驱动即可离线分析 pcap）…', percent: 3 });
      let got = false;
      try {
        await downloadParallelRanges({
          url: direct, destPath: installer, connections: 10, chunkSize: 4 * 1024 * 1024,
          fetchImpl: this.fetchImpl, fsPromises: this.fsPromises, chunkTimeoutMs: 90000,
          onProgress: (p) => {
            if (p.phase === 'downloading') onProgress?.({ label: `并发下载 Wireshark：${(p.received / 1048576).toFixed(1)} / ${p.total ? (p.total / 1048576).toFixed(0) : '?'} MB（${(p.speedBps / 1048576).toFixed(2)} MB/s）`, percent: p.total ? Math.round((p.received / p.total) * 50) : 5 });
          },
        });
        got = true;
      } catch { /* 回退官方镜像站单流下载 */ }
      if (!got) {
        await downloadWithFallback({
          sources: [
            { label: 'Wireshark NA 官方源 1', url: direct },
            { label: 'Wireshark NA 官方源 2', url: direct.replace('2.na.dl', '1.na.dl') },
            { label: 'Wireshark EU 官方源', url: direct.replace('2.na.dl', '2.eu.dl') },
          ],
          destPath: installer, fetchImpl: this.fetchImpl, fsPromises: this.fsPromises, stallMs: 45000, minSpeedBps: 150 * 1024,
          onProgress: (p) => { if (p.phase === 'downloading') onProgress?.({ label: `下载 Wireshark：${(p.received / 1048576).toFixed(1)} MB`, percent: p.total ? Math.round((p.received / p.total) * 50) : 5 }); },
        });
      }
    }

    const sevenZip = await this.ensureSevenZip(onProgress);
    onProgress?.({ label: '正在纯解压释放 Wireshark（7z NSIS 模块，不弹安装窗口）…', percent: 60 });
    const ex = await this.exec(sevenZip, ['x', '-y', '-tnsis', `-o${targetDir}`, installer], 240000);
    if (!ex.ok) throw new Error(`Wireshark 解压失败：${(ex.stderr || ex.stdout || '').slice(0, 240)}`);

    const binDir = await findTsharkDir(this.fsPromises, [targetDir]);
    if (!binDir) throw new Error('Wireshark 解压后未找到 tshark.exe');
    const tsharkPath = path.join(binDir, 'tshark.exe');
    const capinfosPath = path.join(binDir, 'capinfos.exe');
    const v = await this.exec(tsharkPath, ['--version'], 20000);
    if (!v.ok) throw new Error(`tshark 运行失败：${(v.stderr || v.stdout || '').slice(0, 200)}`);

    onProgress?.({ label: '写入 REA_TSHARK_COMMAND / REA_CAPINFOS_COMMAND 并刷新 REA…', percent: 92 });
    const patch = { REA_TSHARK_COMMAND: tsharkPath };
    if (await existsAsync(this.fsPromises, capinfosPath)) patch.REA_CAPINFOS_COMMAND = capinfosPath;
    await this.updateReaEnv(patch);
    await this.fsPromises.rm(installer, { force: true }).catch(() => {});
    const ver = (v.stdout || '').trim().split(/\r?\n/)[0] || 'tshark';
    onProgress?.({ label: `Wireshark 工具链已就绪：${ver}`, percent: 100 });
    return { ok: true, path: binDir, tshark: tsharkPath, version: ver };
  }

  // 手动绑定已有工具路径（Ghidra 目录 / JDK 目录 / JADX JAR 路径 / Wireshark 目录，立即写 env 生效）
  async bindManualPaths({ ghidraDir, jdkDir, jadxJar, wiresharkDir } = {}, onProgress) {
    const patch = {};
    if (ghidraDir) { patch.GHIDRA_INSTALL_DIR = path.resolve(ghidraDir); patch.REA_GHIDRA_INSTALL_DIR = path.resolve(ghidraDir); }
    if (jdkDir) patch.JAVA_HOME = path.resolve(jdkDir);
    if (jadxJar) patch.REA_JADX_MCP_JAR = path.resolve(jadxJar);
    if (wiresharkDir) {
      const wsRoot = path.resolve(wiresharkDir);
      const binDir = (await existsAsync(this.fsPromises, path.join(wsRoot, 'tshark.exe'))) ? wsRoot : (await findTsharkDir(this.fsPromises, [wsRoot]));
      if (!binDir) throw new Error(`指定目录下未找到 tshark.exe：${wsRoot}`);
      patch.REA_TSHARK_COMMAND = path.join(binDir, 'tshark.exe');
      patch.REA_CAPINFOS_COMMAND = path.join(binDir, 'capinfos.exe');
    }
    if (Object.keys(patch).length === 0) throw new Error('没有需要绑定的路径（请至少填写一项）');
    onProgress?.({ label: '正在通过官方接口写入路径到 REA MCP env…', percent: 40 });
    await this.updateReaEnv(patch);
    onProgress?.({ label: '路径已写入并重启 REA MCP', percent: 100 });
    return { ok: true, patch };
  }

  // 8. 保存具体逆向参数（REA_ANALYSIS_PROVIDER、JADX 堆内存/并发核数等）
  async applyReverseParams({ provider = '', jadxHeapMib = '', jadxProcessors = '' } = {}, onProgress) {
    const patch = {};
    if (provider === 'auto' || provider === 'ghidra' || provider === 'ida') patch.REA_ANALYSIS_PROVIDER = provider;
    else patch.REA_ANALYSIS_PROVIDER = null;
    if (String(jadxHeapMib || '').trim()) patch.REA_JADX_HEAP_MIB = String(Math.max(256, Math.floor(Number(jadxHeapMib))));
    else patch.REA_JADX_HEAP_MIB = null;
    if (String(jadxProcessors || '').trim()) patch.REA_JADX_ACTIVE_PROCESSOR_COUNT = String(Math.max(1, Math.floor(Number(jadxProcessors))));
    else patch.REA_JADX_ACTIVE_PROCESSOR_COUNT = null;
    onProgress?.({ label: '写入逆向引擎参数并重启 REA MCP…', percent: 50 });
    const env = await this.updateReaEnv(patch);
    return { ok: true, applied: patch, envSnapshot: Object.fromEntries(Object.entries(env).filter(([k]) => ['REA_ANALYSIS_PROVIDER', 'REA_JADX_HEAP_MIB', 'REA_JADX_ACTIVE_PROCESSOR_COUNT'].includes(k))) };
  }

  // 9. 白板机全套一键补全：先检测再只补缺失项；单项失败不阻断后续项，输出逐项结果报告
  async installAllBootstrap({ ghidraMode = 'online', ghidraZip = '', reaVersion = '6.5.0' } = {}, onProgress) {
    onProgress?.({ label: '正在扫描本机现有环境（识别已装组件，避免重复下载）…', percent: 1 });
    const cur = await this.detectTools();

    const steps = [
      { key: 'reaCli', label: 'REA CLI 与配套技能', skip: cur.reaCli.ready, run: (p) => this.installReaCli({ version: reaVersion || '6.5.0' }, p) },
      { key: 'jdk', label: '完整 JDK 25', skip: cur.jdk.ready, run: (p) => this.installJdk(p) },
      { key: 'adb', label: 'ADB platform-tools', skip: cur.adb.ready && !cur.adb.brokenEnv, run: (p) => this.installAdb(p) },
      { key: 'frida', label: 'Frida Python 工具链', skip: cur.frida.ready, run: (p) => this.installFrida(p) },
      { key: 'jadxBridge', label: 'JADX Bridge 0.7.1', skip: cur.jadxBridge.ready, run: (p) => this.installJadxBridge({ mode: 'online' }, p) },
      { key: 'ghidra', label: 'Ghidra', skip: cur.ghidra.ready, run: (p) => this.installGhidra(ghidraMode === 'local' && ghidraZip ? { mode: 'local', zipPath: ghidraZip } : { mode: 'online' }, p) },
      { key: 'wireshark', label: 'Wireshark（tshark/capinfos）', skip: Boolean(cur.wireshark && cur.wireshark.ready), run: (p) => this.installWireshark(p) },
    ];

    const results = [];
    for (let i = 0; i < steps.length; i++) {
      const s = steps[i];
      const basePct = Math.round((i / steps.length) * 96);
      const span = 96 / steps.length;
      if (s.skip) {
        results.push({ label: s.label, ok: true, skipped: true, message: '本机已就绪，跳过' });
        onProgress?.({ label: `【${i + 1}/${steps.length}】${s.label}：已就绪跳过`, percent: Math.round(basePct + span) });
        continue;
      }
      try {
        const r = await s.run((sub) => onProgress?.({ label: `【${i + 1}/${steps.length}】${sub.label || s.label}`, percent: Math.min(96, Math.round(basePct + span * ((sub.percent || 0) / 100))) }));
        results.push({ label: s.label, ok: true, skipped: false, message: (r && (r.path || r.version)) ? String(r.path || r.version) : '安装并配置成功' });
      } catch (err) {
        results.push({ label: s.label, ok: false, skipped: false, message: String(err?.message || err).slice(0, 200) });
        onProgress?.({ label: `【${i + 1}/${steps.length}】${s.label} 未完成：${String(err?.message || err).slice(0, 60)}`, percent: Math.round(basePct + span) });
      }
    }

    onProgress?.({ label: '全套补全流程结束', percent: 100 });
    const okCount = results.filter((r) => r.ok).length;
    return { ok: results.every((r) => r.ok), results, summary: `共 ${steps.length} 项：${okCount} 项成功/已就绪，${results.length - okCount} 项未完成（详见列表，可换本地导入方式单独重试）` };
  }

  async _fetchJson(url) {
    const r = await this.fetchImpl(url, { headers: { 'User-Agent': 'Asuna-Workbench-Bootstrap/1.0' }, signal: AbortSignal.timeout(25000) });
    if (!r.ok) throw new Error(`请求 ${url} 失败：HTTP ${r.status}`);
    return r.json();
  }
}
