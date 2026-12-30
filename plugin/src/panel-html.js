// L5 视图组装层：把样式、结构、交互脚本与一次性静态预设数据组合为完整 HTML。
import { PANEL_CSS } from './panel-css.js';
import { PANEL_BODY } from './panel-body.js';
import { PANEL_SCRIPT } from './panel-script.js';
import { STATIC_PANEL_DATA } from './presets-meta.js';

export function buildPanelHtml() {
  const staticJson = JSON.stringify(STATIC_PANEL_DATA).replace(/</g, '\\u003c');
  return [
    '<!DOCTYPE html>',
    '<html lang="zh-CN">',
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<style>\n${PANEL_CSS}\n</style>`,
    '</head>',
    '<body>',
    PANEL_BODY,
    `<script>window.__DG_STATIC__ = ${staticJson};\n${PANEL_SCRIPT}\n</script>`,
    '</body>',
    '</html>',
  ].join('\n');
}
