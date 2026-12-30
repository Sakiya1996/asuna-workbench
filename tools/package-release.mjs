// 发行打包与脱敏扫描器（不携带任何硬编码私人字符串；私有标识全部在运行时动态获取用于拦截）。
// 用法：
//   node tools/package-release.mjs             -> 生成 plugin/ bot-template/ tests/，扫描并打出 AsunaWorkbench-Setup.zip
//   node tools/package-release.mjs --scan-only -> 仅扫描当前仓库内所有待发布文件（用于提交前脱敏门禁）

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const workspaceRoot = path.resolve(repoRoot, '..');
const scanOnly = process.argv.includes('--scan-only');

const osUser = os.userInfo().username || '';
const homeLeaf = path.basename(os.homedir()) || '';
const almaBase = `http://127.0.0.1:${process.env.ALMA_PORT || 23001}`;
const FORBIDDEN_DIRS = new Set(['node_modules', '.git', '__pycache__']);

const PLUGIN_README = [
  '# Asuna工作台（delivery-guard）',
  '',
  '本目录由一键安装脚本直接复制到 Alma 的用户插件目录，已包含预编译单文件 `dist/main.bundle.mjs`。',
  '- 修改 `main.js` 或 `src/*.js` 后，执行 `node scripts/build.mjs` 重新生成 bundle 并调用 Alma `/api/plugins/refresh`。',
  '- 详细使用说明请见发行包根目录的 `README.md`。',
  '',
].join('\n');

function walkFiles(dir) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name.startsWith('.') && e.name !== '.gitignore') continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { if (!FORBIDDEN_DIRS.has(e.name)) out.push(...walkFiles(p)); continue; }
    out.push(p);
  }
  return out;
}

function scanRepo() {
  const exactPrivateTokens = new Set([osUser, homeLeaf].filter((x) => x && x.length >= 3));
  const extraEnv = process.env.RELEASE_EXTRA_FORBID || '';
  if (extraEnv) extraEnv.split(',').map((s) => s.trim()).filter(Boolean).forEach((s) => exactPrivateTokens.add(s));

  const findings = [];
  const files = walkFiles(repoRoot);
  for (const f of files) {
    const ext = path.extname(f).toLowerCase();
    const isAllowedExt = ['.js', '.mjs', '.json', '.md', '.ps1', '.bat', '.txt', '.gitignore'].includes(ext) || path.basename(f) === 'LICENSE';
    if (!isAllowedExt) continue;

    const text = fs.readFileSync(f, 'utf8');
    const rel = path.relative(repoRoot, f);

    for (const tok of exactPrivateTokens) {
      if (text.includes(tok)) findings.push({ file: rel, rule: '包含构建机私有标识或私聊线程 ID' });
    }
    const patterns = [
      ['GitHub Token', /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/],
      ['GitHub Fine-grained PAT', /\bgithub_pat_[A-Za-z0-9_]{20,}\b/],
      ['API Key sk-', /\bsk-[A-Za-z0-9_-]{20,}\b/],
      ['JWT Token', /\beyJ[A-Za-z0-9_-]{15,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/],
      ['私钥 PEM 块', /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
      ['本机用户目录绝对路径', /[A-Za-z]:\\Users\\(?!PUBLIC\b|Default\b|\.\.\.)[A-Za-z0-9_.-]+\\/],
      ['POSIX 用户目录绝对路径', /\/(?:Users|home)\/(?!(?:\.\.\.|user\b|username\b|USER\b|TARGET\b))[A-Za-z0-9_-]{3,}(?:\/|\.)/],
      ['线程 ID 模式', /\bmy(?=[a-z0-9]{15,}\b)(?=[a-z0-9]*\d)[a-z0-9]+\b/],
    ];
    for (const [name, re] of patterns) {
      const m = text.match(re);
      if (m) findings.push({ file: rel, rule: name, prefix: m[0].slice(0, 10) });
    }

    if (rel === path.join('bot-template', 'bot-config.json')) {
      const obj = JSON.parse(text);
      const keys = Object.keys(obj).sort().join(',');
      const allowed = ['avatar', 'color', 'description', 'enabled', 'name', 'slug'].sort().join(',');
      if (keys !== allowed) findings.push({ file: rel, rule: 'bot-config.json 字段超出安全白名单' });
    }
  }

  if (findings.length) {
    console.error('【脱敏拦截】发现敏感数据或私有信息残留，已中止：');
    for (const f of findings) console.error(`  - ${f.file}: ${f.rule}${f.prefix ? ` (${f.prefix}…)` : ''}`);
    process.exit(2);
  }
  console.log(`[脱敏扫描通过] 检查 ${files.length} 个文件：0 密钥、0 私有用户名路径、0 私聊线程 ID。`);
}

async function buildFromSource() {
  const srcPlugin = process.env.ASuna_SRC_PLUGIN || path.join(os.homedir(), '.config', 'alma', 'plugins', 'delivery-guard');
  // Windows PowerShell 5.1 -File 读取无 BOM 的 ps1 会按 ANSI/GBK 解码导致中文吞引号：强制为根目录 ps1 加 UTF-8 BOM
  for (const psf of ['install.ps1', 'uninstall.ps1']) {
    const fp = path.join(repoRoot, psf);
    let txt = fs.readFileSync(fp, 'utf8').replace(/^﻿/, '');
    fs.writeFileSync(fp, '﻿' + txt, 'utf8');
  }

  const destPlugin = path.join(repoRoot, 'plugin');
  fs.rmSync(destPlugin, { recursive: true, force: true });
  fs.mkdirSync(path.join(destPlugin, 'src'), { recursive: true });
  fs.mkdirSync(path.join(destPlugin, 'scripts'), { recursive: true });
  fs.mkdirSync(path.join(destPlugin, 'dist'), { recursive: true });

  for (const f of ['manifest.json', 'main.js', 'package.json', 'guard-core.md', 'persona-wake.md', 'armor-core.md', 'armor-honesty.md']) {
    fs.copyFileSync(path.join(srcPlugin, f), path.join(destPlugin, f));
  }
  for (const f of fs.readdirSync(path.join(srcPlugin, 'src'))) {
    if (f.endsWith('.js')) fs.copyFileSync(path.join(srcPlugin, 'src', f), path.join(destPlugin, 'src', f));
  }
  fs.copyFileSync(path.join(srcPlugin, 'scripts', 'build.mjs'), path.join(destPlugin, 'scripts', 'build.mjs'));
  fs.copyFileSync(path.join(srcPlugin, 'dist', 'main.bundle.mjs'), path.join(destPlugin, 'dist', 'main.bundle.mjs'));
  fs.writeFileSync(path.join(destPlugin, 'README.md'), PLUGIN_README, 'utf8');

  // 从 Alma 官方 API 读取 bot 信息并严格按白名单挑选公开字段
  const fetchJson = async (method, p, body) => {
    const r = await fetch(`${almaBase}${p}`, {
      method, headers: { 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(15000),
    });
    if (!r.ok) throw new Error(`Alma bot API HTTP ${r.status}`);
    return r.json();
  };
  const botsResp = await fetchJson('GET', '/api/bots');
  const bot = (botsResp.bots || []).find((b) => b.slug === 'asuna');
  if (!bot) throw new Error('线上未找到 slug=asuna 的明日奈机器人');
  const soulResp = await fetchJson('GET', `/api/bots/${encodeURIComponent(bot.slug)}/soul`);
  let soul = String(soulResp.content || '').replace(/^﻿/, '');
  if (bot.dmThreadId) soul = soul.split(String(bot.dmThreadId)).join('<THREAD_ID>');
  if (os.homedir()) soul = soul.split(os.homedir()).join('~');
  if (osUser) soul = soul.split(osUser).join('USER');

  const botDir = path.join(repoRoot, 'bot-template');
  fs.mkdirSync(botDir, { recursive: true });
  const publicCfg = {
    name: String(bot.name || '明日奈'), slug: String(bot.slug || 'asuna'),
    avatar: String(bot.avatar || 'f:bean:wink'), color: String(bot.color || '#eceae4'),
    description: String(bot.description || '黑客'), enabled: true,
  };
  fs.writeFileSync(path.join(botDir, 'bot-config.json'), JSON.stringify(publicCfg, null, 2) + '\n', 'utf8');
  fs.writeFileSync(path.join(botDir, 'SOUL.md'), soul, 'utf8');

  const destTests = path.join(repoRoot, 'tests');
  fs.rmSync(destTests, { recursive: true, force: true });
  fs.mkdirSync(destTests, { recursive: true });
  for (const f of fs.readdirSync(path.join(srcPlugin, 'test'))) {
    if (!f.endsWith('.test.mjs')) continue;
    let t = fs.readFileSync(path.join(srcPlugin, 'test', f), 'utf8');
    t = t.replace(/(['"])\.\.\/(?!plugin\/)([^'"]+\.(?:m?js|md|json))\1/g, '$1../plugin/$2$1');
    t = t.replace(/(['"])src\//g, '$1plugin/src/');
    fs.writeFileSync(path.join(destTests, f), t, 'utf8');
  }

  process.env.RELEASE_EXTRA_FORBID = bot.dmThreadId ? String(bot.dmThreadId) : '';
  scanRepo();
  delete process.env.RELEASE_EXTRA_FORBID;

  const zipPath = path.join(workspaceRoot, 'AsunaWorkbench-Setup.zip');
  if (fs.existsSync(zipPath)) fs.rmSync(zipPath);
  const py = [
    'import zipfile, os, sys',
    'root = sys.argv[1]',
    'out = sys.argv[2]',
    "excl_dirs = {'tools', '.git', 'tests', '__pycache__'}",
    "excl_files = {'package.json', '.gitignore'}",
    "with zipfile.ZipFile(out, 'w', zipfile.ZIP_DEFLATED) as z:",
    '    for r, ds, fs_ in os.walk(root):',
    '        ds[:] = [d for d in sorted(ds) if d not in excl_dirs]',
    '        for fn in sorted(fs_):',
    "            if fn in excl_files or fn.endswith(('.zip', '.pyc')): continue",
    '            fp = os.path.join(r, fn)',
    "            arc = os.path.relpath(fp, root).replace(os.sep, '/')",
    '            z.write(fp, arc)',
    "zf = zipfile.ZipFile(out)",
    "print('ZIP entries:', len(zf.namelist()), 'size KB:', round(os.path.getsize(out)/1024, 1))",
  ].join('\n');
  const out = execFileSync('python', ['-c', py, repoRoot, zipPath], { encoding: 'utf8' });
  console.log(out.trim());
  console.log(`[打包完成] ${zipPath}`);
}

if (scanOnly) scanRepo();
else await buildFromSource();
