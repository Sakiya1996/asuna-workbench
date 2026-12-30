// 新用户工具/Provider 安装器：当前实现完整的 IDA native MCP 桥一键安装，并提供通用 IDA 目录扫描。
// 全部外部依赖可注入，便于离线 mock 测试；下载 DLL 带本地缓存与 PE(MZ) 头校验。

import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';

export const IDA_MCP_REPO = '0xshlomil/ida-free-mcp';
export const IDA_ASSET_NAME = 'ida_mcp-windows-x64.dll';
export const DEFAULT_IDA_MCP_URL = 'http://127.0.0.1:13337/mcp';
export const OFFICIAL_IDA_FREE_PAGE = 'https://hex-rays.com/ida-free';

export function isPeBinary(buf) {
  return Buffer.isBuffer(buf) && buf.length > 2 && buf[0] === 0x4d && buf[1] === 0x5a;
}

export function mergeReaEnv(existingEnv, patch) {
  return { ...(existingEnv && typeof existingEnv === 'object' ? existingEnv : {}), ...patch };
}

export function buildIdaNativeConfig(url = DEFAULT_IDA_MCP_URL) {
  // 与 REA ida-provider.md 对齐的 attached native 协议配置
  return { mode: 'attached', protocol: 'native', url };
}

export async function findIdaInstallations({ fsPromises = fs.promises, roots: customRoots } = {}) {
  const roots = customRoots || [
    process.env.ProgramFiles, process.env['ProgramFiles(x86)'],
    'C:/Program Files', 'C:/Program Files (x86)',
    'D:/', 'E:/', 'C:/', 'D:/SecTools', 'D:/Tools', 'C:/Tools',
    path.join(os.homedir(), 'Tools'),
  ].filter(Boolean);

  const candidates = new Set();
  for (const root of roots) {
    let entries = [];
    try { entries = await fsPromises.readdir(root); } catch { continue; }
    for (const name of entries) {
      const lower = String(name).toLowerCase();
      if (!lower.includes('ida')) continue;
      const dir = path.join(root, String(name));
      candidates.add(dir);
      // 再往下探一层（如 D:/Tools/IDA Pro 9.3 这种结构）
      try {
        const sub = await fsPromises.readdir(dir);
        for (const s of sub) {
          if (String(s).toLowerCase().includes('ida')) candidates.add(path.join(dir, String(s)));
        }
      } catch { /* ignore */ }
    }
  }

  const results = [];
  for (const dir of [...candidates].slice(0, 120)) {
    for (const exe of ['ida64.exe', 'ida.exe']) {
      const exePath = path.join(dir, exe);
      try {
        const st = await fsPromises.stat(exePath);
        if (st.isFile()) { results.push({ dir, exe: exePath }); break; }
      } catch { /* try next */ }
    }
    if (results.length >= 20) break;
  }
  return results;
}

export class IdaToolInstaller {
  constructor(opts = {}) {
    this.storageDir = opts.storageDir;
    this.mcpJsonPath = opts.mcpJsonPath || path.join(os.homedir(), '.config', 'alma', 'mcp.json');
    this.almaBaseUrl = opts.almaBaseUrl || `http://127.0.0.1:${process.env.ALMA_PORT || 23001}`;
    this.userPluginsDir = opts.userPluginsDir || path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'Hex-Rays', 'IDA Pro', 'plugins');
    this.fetchImpl = opts.fetchImpl || globalThis.fetch.bind(globalThis);
    this.fsPromises = opts.fsPromises || fs.promises;
    this.sleep = opts.sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));
  }

  async apiFetchJson(url, method = 'GET', body, timeoutMs = 30000) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const headers = { 'User-Agent': 'Asuna-Workbench-Installer' };
      if (body !== undefined) headers['Content-Type'] = 'application/json';
      const resp = await this.fetchImpl(url, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined, signal: ctrl.signal, redirect: 'follow' });
      if (!resp.ok) throw new Error(`HTTP ${resp.status} from ${url}`);
      return await resp.json();
    } finally {
      clearTimeout(timer);
    }
  }

  async downloadBridgeDll(onProgress) {
    const cachePath = path.join(this.storageDir, IDA_ASSET_NAME);
    try {
      const cached = await this.fsPromises.readFile(cachePath);
      if (isPeBinary(cached) && cached.length > 100000) {
        onProgress?.('命中本地缓存的预编译插件 DLL（无需重新下载）', 55);
        return cachePath;
      }
    } catch { /* not cached */ }

    onProgress?.('查询 ida-free-mcp 最新 GitHub Release…', 8);
    const release = await this.apiFetchJson(`https://api.github.com/repos/${IDA_MCP_REPO}/releases/latest`, 'GET', undefined, 30000);
    const asset = (release.assets || []).find((a) => a.name === IDA_ASSET_NAME);
    if (!asset) throw new Error(`最新 Release (${release.tag_name || '?'}) 中找不到 ${IDA_ASSET_NAME} 资产`);

    onProgress?.(`开始下载 ${asset.name}（约 ${(asset.size / 1048576).toFixed(2)}MB，走 API 通道）…`, 12);
    const tmpPath = cachePath + '.part';
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 150000); // API 通道本机实测 ~25s，留足余量
    try {
      const resp = await this.fetchImpl(asset.url, {
        headers: { 'User-Agent': 'Asuna-Workbench-Installer', Accept: 'application/octet-stream' },
        redirect: 'follow',
        signal: ctrl.signal,
      });
      if (!resp.ok) throw new Error(`下载插件失败：HTTP ${resp.status}`);
      const total = Number(resp.headers?.get?.('content-length')) || asset.size || 0;
      let received = 0;
      const handle = await this.fsPromises.open(tmpPath, 'w');
      try {
        if (resp.body && typeof resp.body[Symbol.asyncIterator] === 'function') {
          for await (const chunk of resp.body) {
            const buf = Buffer.from(chunk);
            await handle.write(buf);
            received += buf.length;
            const pct = total ? Math.min(52, 12 + Math.round((received / total) * 40)) : 30;
            onProgress?.(`下载插件中 ${(received / 1048576).toFixed(2)} / ${(total / 1048576).toFixed(2)} MB`, pct);
          }
        } else {
          const arr = new Uint8Array(await resp.arrayBuffer());
          await handle.write(Buffer.from(arr));
          received = arr.byteLength;
        }
      } finally {
        await handle.close();
      }
      const checkBuf = await this.fsPromises.readFile(tmpPath);
      if (!isPeBinary(checkBuf)) throw new Error('下载的文件不是有效的 Windows PE(DLL) 文件（缺少 MZ 头）');
      await this.fsPromises.rename(tmpPath, cachePath);
      onProgress?.('插件 DLL 下载完成并通过 PE 头校验', 55);
      return cachePath;
    } finally {
      clearTimeout(timer);
      try { await this.fsPromises.unlink(tmpPath); } catch { /* cleanup part file if present */ }
    }
  }

  async installBridge({ onProgress, reconnectMcpFn, doctorAfterFn } = {}) {
    const steps = [];
    await this.fsPromises.mkdir(this.storageDir, { recursive: true });

    const cachedDll = await this.downloadBridgeDll(onProgress);

    onProgress?.('安装插件到当前用户 IDA 插件目录（免管理员）…', 62);
    await this.fsPromises.mkdir(this.userPluginsDir, { recursive: true });
    const targetDll = path.join(this.userPluginsDir, 'ida_mcp.dll');
    try {
      const existing = await this.fsPromises.readFile(targetDll);
      // 已有旧文件先备份一次，不覆盖已有 .bak
      const bakPath = targetDll + '.bak';
      const hasBak = await this.fsPromises.stat(bakPath).then(() => true, () => false);
      if (!hasBak) await this.fsPromises.writeFile(bakPath, existing);
    } catch { /* target not present yet */ }
    await this.fsPromises.copyFile(cachedDll, targetDll);
    steps.push(`已安装插件 DLL → ${targetDll}`);

    onProgress?.('生成 REA attached(native) 注册 JSON…', 72);
    const cfgPath = path.join(this.storageDir, 'ida-mcp-config.json');
    const cfgContent = JSON.stringify(buildIdaNativeConfig(DEFAULT_IDA_MCP_URL)); // 紧凑 UTF-8 无 BOM
    await this.fsPromises.writeFile(cfgPath, cfgContent, 'utf8');
    steps.push(`已写入注册文件 → ${cfgPath}`);

    onProgress?.('合并写入 Alma REA MCP 环境变量（保留原有 env）…', 82);
    const rawMcp = JSON.parse(await this.fsPromises.readFile(this.mcpJsonPath, 'utf8'));
    const reaEntry = rawMcp?.mcpServers?.rea;
    if (!reaEntry || !reaEntry.command) {
      throw new Error('Alma 的 mcp.json 中未找到 stdio 类型的 rea MCP 配置，请先确认 REA MCP 已注册');
    }
    const mergedEnv = mergeReaEnv(reaEntry.env, { REA_IDA_MCP_CONFIG: cfgPath });
    await this.apiFetchJson(`${this.almaBaseUrl}/api/mcp-servers/rea`, 'PUT', {
      name: 'rea',
      config: { command: reaEntry.command, args: reaEntry.args, env: mergedEnv },
    }, 20000);
    steps.push('已通过官方接口更新 mcp.json 的 REA_IDA_MCP_CONFIG');

    onProgress?.('重连 REA MCP 使新环境变量生效…', 90);
    if (typeof reconnectMcpFn === 'function') await reconnectMcpFn();
    else await this.apiFetchJson(`${this.almaBaseUrl}/api/mcp-client/reconnect/rea`, 'POST', undefined, 30000).catch(() => {});

    if (typeof doctorAfterFn === 'function') {
      try { await doctorAfterFn(mergedEnv); } catch { /* 状态刷新失败不影响已完成的安装 */ }
    }

    steps.push('提示：请重启 IDA（若已打开）以加载新插件；打开目标二进制后按 Ctrl+Alt+M（Edit > Plugins > MCP）启动本地服务。');
    onProgress?.('安装流程执行完毕', 100);
    return {
      ok: true,
      steps,
      dllPath: targetDll,
      configPath: cfgPath,
      envKey: 'REA_IDA_MCP_CONFIG',
    };
  }
}
