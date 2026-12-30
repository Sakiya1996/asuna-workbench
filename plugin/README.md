# Asuna工作台（delivery-guard）

本目录由一键安装脚本直接复制到 Alma 的用户插件目录，已包含预编译单文件 `dist/main.bundle.mjs`。
- 修改 `main.js` 或 `src/*.js` 后，执行 `node scripts/build.mjs` 重新生成 bundle 并调用 Alma `/api/plugins/refresh`。
- 详细使用说明请见发行包根目录的 `README.md`。
