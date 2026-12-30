// 使用 Alma 内置 Bun 将模块化 main.js 打包成单文件 dist/main.bundle.mjs。
// 原因：Alma 热刷新仅对入口模块 URL 加 ?t= 时间戳；若入口还静态 import ./src/*.js，
// Node 的 ESM 缓存会一直复用旧子模块。打包成单文件自包含 bundle 后，每次 refresh 都 100% 加载最新代码。

import { execFileSync } from 'node:child_process';
import { readFileSync, statSync, existsSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import os from 'node:os';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const entry = path.join(root, 'main.js');
const outDir = path.join(root, 'dist');
const outfile = path.join(outDir, 'main.bundle.mjs');
const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');

const candidates = [
  process.env.ALMA_BUN_PATH,
  path.join(localAppData, 'Programs', 'Alma', 'alma-server', 'resources', 'bun', 'bun.exe'),
  'bun',
].filter(Boolean);

const bunBin = candidates.find((b) => b === 'bun' || existsSync(b));
if (!bunBin) {
  console.error('找不到 bun.exe，可通过环境变量 ALMA_BUN_PATH 指定');
  process.exit(1);
}

mkdirSync(outDir, { recursive: true });
execFileSync(bunBin, ['build', entry, '--bundle', '--target=node', '--format=esm', '--external=electron', '--external=zod', '--outfile', outfile], {
  cwd: root,
  stdio: 'inherit',
  windowsHide: true,
});

const code = readFileSync(outfile, 'utf8');
if (/\bfrom\s*["']\.\.?\/src\//.test(code) || /\bimport\s*\(\s*["']\.\.?\/src\//.test(code)) {
  console.error('构建校验失败：bundle 中仍包含相对 src 引用，可能导致 ESM 子模块缓存');
  process.exit(1);
}

const manifest = JSON.parse(readFileSync(path.join(root, 'manifest.json'), 'utf8'));
console.log(`Built ${outfile} (${(statSync(outfile).size / 1024).toFixed(1)} KB) for ${manifest.name} v${manifest.version}`);
