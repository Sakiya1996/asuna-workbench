// L0 纯数据/纯函数层：预设文案映射与静态面板常量（无 IO）。
// 静态部分只生成一次并嵌入面板 HTML，避免每次状态推送都重复广播 6KB+ 固定文案。

import { defaultNudgeTable } from './policy.js';
import { REVERSE_PROFILES, TACTIC_PROFILES } from './reverse-profiles.js';

export const AUTO_REV_HINT = [
  '【逆向自动预判模式】根据你每轮发送的目标自动判断类型并选用对应工作流：',
  '• Android / APK / dex / smali → Android（JADX + ADB + Frida）预设',
  '• 提及 IDA / ida64 / .i64 / .idb → IDA GUI 联动预设',
  '• Frida / hook 脚本 / 动态插桩 → Frida 动态插桩预设',
  '• 其它 PE/ELF/SO/脱壳/反编译/序列号等二进制目标 → Windows Native / Ghidra 预设',
  '• 普通非逆向问题（如 SQL 注入渗透或日常问答）不注入。',
  '选中的预设文本附在当轮用户消息尾部，systemPrompt 保持恒定，不影响 prompt cache。',
].join('\n');

export const TACTIC_AUTO_HINT = [
  '【渗透自动预判模式】按每轮输入识别渗透方向并选用战术预设：',
  '• 通用 Web 漏洞 / SQLi / XSS / SSRF / WAF → Web 渗透全流程预设',
  '• 内网 / 域渗透 / Kerberos / 横向 → 内网与 AD 域预设',
  '• 云元数据 / IAM / 容器逃逸 / K8s → 云与容器预设',
  '• 移动 App / 小程序 / wxapkg → 移动与小程序预设',
  '• Prompt 注入 / 越狱 / LLM 安全 → AI/LLM 安全预设',
  '• 卡密 / 授权校验 / 注册机 → 软件授权与破解逻辑预设',
  '非渗透类输入不注入，选中的预设附在当轮用户消息尾部。',
].join('\n');

export function buildDefaultNudges() {
  const out = {};
  const table = defaultNudgeTable();
  for (const lv of [1, 2]) for (const [dom, txt] of Object.entries(table[lv])) out[`${dom}:${lv}`] = txt;
  return out;
}

export function buildReverseTexts() {
  const out = { off: '已关闭逆向工作流预设注入。', auto: AUTO_REV_HINT };
  for (const [k, v] of Object.entries(REVERSE_PROFILES)) out[k] = v.text;
  return out;
}

export function buildTacticStaticTexts() {
  const out = { off: '已关闭渗透战术预设注入。', auto: TACTIC_AUTO_HINT };
  for (const [k, v] of Object.entries(TACTIC_PROFILES)) out[k] = v.text;
  return out;
}

// 注入到面板 HTML 一次加载的静态数据（前端用 window.__DG_STATIC__ 读取）
export const STATIC_PANEL_DATA = Object.freeze({
  nudgeDefaults: Object.freeze(buildDefaultNudges()),
  reverseTexts: Object.freeze(buildReverseTexts()),
  tacticTexts: Object.freeze(buildTacticStaticTexts()),
});
