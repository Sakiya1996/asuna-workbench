import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ReaService } from '../plugin/src/integrations.js';
import { BootstrapService } from '../plugin/src/bootstrap.js';
import { PanelBridge } from '../plugin/src/panel-bridge.js';

function makeMemFs(files) {
  const map = new Map(Object.entries(files).map(([k, v]) => [path.resolve(k), String(v)]));
  return {
    existsSync: (p) => map.has(path.resolve(p)),
    readFileSync: (p) => {
      const k = path.resolve(p);
      if (!map.has(k)) throw new Error('ENOENT ' + k);
      return map.get(k);
    },
  };
}

test('ReaService doctor merges mcp.json REA env so installed JADX/Ghidra are seen as configured', async () => {
  const script = path.resolve('fake-rea', 'scripts', 'rea.mjs');
  const mcpJsonPath = path.resolve('fake-cfg', 'mcp.json');
  const jarPath = path.resolve('fake-jadx', 'jadx-headless-mcp-0.7.1-all.jar');
  const fsImpl = makeMemFs({
    [script]: '',
    [mcpJsonPath]: JSON.stringify({ mcpServers: { rea: { args: [script, 'mcp'], env: { REA_JADX_MCP_JAR: jarPath, GHIDRA_INSTALL_DIR: 'D:\\ghidra-12' } } } }),
  });
  let seenEnv = null;
  const execImpl = async (cmd, args, opts) => {
    seenEnv = opts.env;
    return { stdout: JSON.stringify({
      identity: { cli_package_version: '7.1.0' },
      checks: [{ name: 'node', ok: true, detail: '24.24.0' }],
      providers: [{ id: 'jadx', configured: true, available: true }],
    }) };
  };
  const svc = new ReaService({ fs: fsImpl, mcpJsonPath, execImpl });
  const d = await svc.runDoctor(true);
  assert.equal(seenEnv.REA_JADX_MCP_JAR, jarPath);
  assert.equal(seenEnv.GHIDRA_INSTALL_DIR, 'D:\\ghidra-12');
  assert.equal(d.jadx.available, true);
});

test('ReaService.repairBrokenReaMcp fixes only stale existing rea entry and preserves env', async () => {
  const stalePath = path.resolve('old-machine', 'rea.mjs');
  const goodScript = path.resolve('managed', 'rea.mjs');
  const mcpJsonPath = path.resolve('cfg', 'mcp.json');
  const fsImpl = makeMemFs({
    [goodScript]: '',
    [mcpJsonPath]: JSON.stringify({ mcpServers: { rea: { command: 'old-node', args: [stalePath, 'mcp'], env: { FOO: '1' } } } }),
  });
  const calls = [];
  const fetchImpl = async (url, init) => { calls.push({ url: String(url), method: init?.method, body: init?.body ? JSON.parse(init.body) : null }); return { ok: true }; };
  const svc = new ReaService({ fs: fsImpl, mcpJsonPath, toolchainRoot: path.dirname(path.dirname(path.dirname(path.dirname(goodScript)))), nodeExe: 'new-node', fetchImpl });
  // 直接把 reaScriptOverride 指向本机真实存在的脚本（等价于 findReaScript 已解析到）
  svc.reaScriptOverride = goodScript;
  const r = await svc.repairBrokenReaMcp();
  assert.equal(r.ok, true);
  assert.equal(r.changed, true);
  const put = calls.find((c) => c.method === 'PUT');
  assert.ok(put, 'expected PUT to /api/mcp-servers/rea');
  assert.deepEqual(put.body.config.args, [goodScript, 'mcp']);
  assert.equal(put.body.config.command, 'new-node');
  assert.deepEqual(put.body.config.env, { FOO: '1' });

  // 未配置过 rea 的 mcp.json 不应被擅自新增
  const calls2 = [];
  const svcAbsent = new ReaService({
    fs: makeMemFs({ [mcpJsonPath]: JSON.stringify({ mcpServers: {} }) }), mcpJsonPath, fetchImpl: async (u, i) => { calls2.push(u); return { ok: true }; },
  });
  assert.equal((await svcAbsent.repairBrokenReaMcp()).changed, false);
  assert.equal(calls2.length, 0);
});

test('PanelBridge installTool / installLocalTool resolve tool param (never 未知安装目标：undefined)', async () => {
  const ran = [];
  const errors = [];
  const b = {
    installGhidra: async (opts) => { ran.push(['ghidra', opts.mode]); return { ok: true }; },
    installJadxBridge: async (opts) => { ran.push(['jadx', opts.mode]); return { ok: true }; },
    installAdb: async () => { ran.push(['adb']); return { ok: true }; },
  };
  const pb = new PanelBridge({
    state: { enabled: true }, mcpJsonPath: path.join(os.tmpdir(), 'nonexistent-dg-mcp.json'),
    bootstrapService: b,
    jobs: { run: async (label, fn) => { try { await fn(() => {}); } catch (e) { errors.push(e.message); } } },
    view: { setError: (k, msg) => errors.push(msg) },
  });
  await pb.actions.installTool({ tool: 'ghidra' });
  await pb.actions.installTool({ value: 'jadxBridge' }); // 兼容 value 传参
  await pb.actions.installTool({ tool: 'adb' });
  await pb.actions.installLocalTool({ tool: 'ghidra', path: 'D:\\gh.zip' });
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(errors, []);
  assert.deepEqual(ran, [['ghidra', 'online'], ['jadx', 'online'], ['adb'], ['ghidra', 'local']]);
});

test('BootstrapService.installAbsec deploys local zip, writes VBS, registers MCP and starts service', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dg-absec-'));
  try {
    const zip = path.join(tmp, 'bundle.zip');
    fs.writeFileSync(zip, 'fake-zip-bytes');
    const destDir = path.join(tmp, 'context1337');
    const apiCalls = [];
    const fetchImpl = async (url, init) => { apiCalls.push({ url: String(url), body: init?.body ? JSON.parse(init.body) : null }); return { ok: true }; };
    let ensured = false;
    const absecService = { baseUrl: 'http://127.0.0.1:1337', ensureRunning: async () => { ensured = true; return true; } };
    const b = new BootstrapService({ root: path.join(tmp, 'toolchain'), mcpJsonPath: path.join(tmp, 'mcp.json'), almaBaseUrl: 'http://alma-fake', fetchImpl, absecService });
    b.extractArchive = async (archive, target) => {
      fs.mkdirSync(path.join(target, 'data'), { recursive: true });
      fs.writeFileSync(path.join(target, 'absec.exe'), 'MZ');
      fs.writeFileSync(path.join(target, 'data', 'builtin.db'), 'sqlite');
    };
    const r = await b.installAbsec({ localZipPath: zip, destDir }, () => {});
    assert.equal(r.ok, true);
    assert.equal(ensured, true);
    const vbs = fs.readFileSync(path.join(destDir, 'context1337-hidden.vbs'), 'utf8');
    assert.ok(vbs.includes('absec.exe') && vbs.includes('serve --port 1337'));
    assert.equal(absecService.dataDir, path.join(destDir, 'data'));
    const post = apiCalls.find((c) => c.url === 'http://alma-fake/api/mcp-servers');
    assert.ok(post, 'aboutsecurity MCP registration POST expected');
    assert.equal(post.body.name, 'aboutsecurity');
    assert.equal(post.body.config.transport, 'streamable-http');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('downloadParallelRanges downloads chunks concurrently in correct order and verifies byte integrity', async () => {
  const { downloadParallelRanges } = await import('../plugin/src/download.js');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dg-par-'));
  try {
    const payload = Buffer.alloc(10 * 1024 * 1024 + 12345);
    for (let i = 0; i < payload.length; i++) payload[i] = (i * 31 + 7) & 0xff;
    let concurrent = 0, peak = 0;
    const fetchImpl = async (url, init) => {
      const range = init.headers.Range;
      const m = /bytes=(\d+)-(\d+)/.exec(range);
      const s = Number(m[1]), e = Number(m[2]);
      concurrent += 1; peak = Math.max(peak, concurrent);
      await new Promise((r) => setTimeout(r, 15));
      concurrent -= 1;
      return { status: 206, headers: { get: (k) => k === 'content-range' ? `bytes ${s}-${e}/${payload.length}` : null }, async arrayBuffer() { return payload.subarray(s, e + 1); }, body: { async cancel() {} } };
    };
    const dest = path.join(tmp, 'out.bin');
    const r = await downloadParallelRanges({ url: 'https://fake/file.zip', destPath: dest, connections: 6, chunkSize: 1024 * 1024, fetchImpl, fsPromises: fs.promises });
    assert.equal(r.bytes, payload.length);
    assert.ok(peak >= 3, 'chunks must be fetched concurrently');
    const out = fs.readFileSync(dest);
    assert.ok(out.equals(payload), 'assembled file must equal original bytes');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('JobRunner.dispose aborts in-flight worker signal and downloadParallelRanges stops on signal', async () => {
  const { JobRunner } = await import('../plugin/src/jobs.js');
  const { downloadParallelRanges } = await import('../plugin/src/download.js');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dg-abort-'));
  try {
    const jr = new JobRunner();
    let seenAborted = false;
    const p = jr.run('t', (onProg, signal) => new Promise((resolve) => {
      signal.addEventListener('abort', () => { seenAborted = true; resolve({}); }, { once: true });
    }));
    jr.dispose();
    await p;
    assert.equal(seenAborted, true, 'dispose() must abort worker AbortSignal');

    const ac = new AbortController();
    const fetchImpl = async (url, init) => {
      const m = /bytes=(\d+)-(\d+)/.exec(init.headers.Range);
      const s = Number(m[1]), e = Number(m[2]);
      return {
        status: 206,
        headers: { get: () => `bytes ${s}-${e}/104857600` },
        body: (async function* () { setTimeout(() => ac.abort(), 50); for (let i = 0; i < 50; i++) { await new Promise((r) => setTimeout(r, 10)); yield Buffer.alloc(e - s + 1); } })(),
        async arrayBuffer() { return Buffer.alloc(e - s + 1); },
      };
    };
    await assert.rejects(() => downloadParallelRanges({
      url: 'https://x/f', destPath: path.join(tmp, 'x.bin'), connections: 2, chunkSize: 1024,
      fetchImpl, fsPromises: fs.promises, signal: ac.signal,
    }), /任务已取消|下载失败/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
