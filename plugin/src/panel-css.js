// L5 视图样式层（纯 CSS 文本，由 panel-html.js 组装）。
export const PANEL_CSS = `:root {
  --bg: var(--alma-background, #f7f7f8);
  --surface: var(--alma-card, #ffffff);
  --surface-2: var(--alma-muted, #f4f4f5);
  --fg: var(--alma-foreground, #18181b);
  --muted: var(--alma-muted-foreground, #71717a);
  --border: var(--alma-border, rgba(120, 120, 135, 0.18));
  --ok: #16a34a;
  --ok-bright: #22c55e;
  --ok-tint: rgba(34, 197, 94, 0.10);
  --ok-line: rgba(34, 197, 94, 0.35);
  --warn: #d97706;
  --warn-tint: rgba(245, 158, 11, 0.12);
  --warn-line: rgba(245, 158, 11, 0.32);
  --danger: #dc2626;
  --danger-tint: rgba(239, 68, 68, 0.10);
  --shadow: 0 1px 2px rgba(0,0,0,0.03), 0 8px 22px rgba(0,0,0,0.04);
  --ease: cubic-bezier(0.32, 0.72, 0, 1);
}
* { box-sizing: border-box; scrollbar-width: thin; scrollbar-color: rgba(120, 120, 135, 0.28) transparent; }
html, body { margin: 0; padding: 0; background: var(--bg); color: var(--fg); overflow-x: hidden; }
::-webkit-scrollbar { width: 6px; height: 6px; }
::-webkit-scrollbar-track { background: transparent; border: 0; }
::-webkit-scrollbar-thumb { background: rgba(120, 120, 135, 0.28); border-radius: 999px; background-clip: padding-box; }
::-webkit-scrollbar-thumb:hover { background: rgba(120, 120, 135, 0.52); background-clip: padding-box; }
::-webkit-scrollbar-button { display: none; width: 0; height: 0; }
::-webkit-scrollbar-corner { display: none; }
body { font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", "Segoe UI", "Microsoft YaHei", sans-serif; font-size: 13px; line-height: 1.5; -webkit-font-smoothing: antialiased; }
code, .mono { font-family: ui-monospace, "Cascadia Mono", Consolas, monospace; font-variant-numeric: tabular-nums; }

.topbar { display: flex; align-items: center; gap: 10px; padding: 16px 18px 0; }
.brand-dot { width: 12px; height: 12px; border-radius: 50%; background: #a1a1aa; transition: all 200ms var(--ease); flex: none; }
.brand-dot.on { background: var(--ok-bright); box-shadow: 0 0 0 4px var(--ok-tint), 0 0 12px rgba(34,197,94,0.45); }
.sdot { width: 9px; height: 9px; border-radius: 50%; background: #a1a1aa; display: inline-block; flex: none; }
.sdot.ok { background: var(--ok-bright); box-shadow: 0 0 0 3px var(--ok-tint); }
.sdot.warn { background: #f59e0b; box-shadow: 0 0 0 3px var(--warn-tint); }
.brand-title { font-size: 16px; font-weight: 700; letter-spacing: -0.01em; }
.brand-sub { font-size: 11px; color: var(--muted); margin-top: 1px; }

.tabs { display: flex; gap: 12px; padding: 12px 16px 0; border-bottom: 1px solid var(--border); margin-bottom: 14px; overflow-x: auto; scrollbar-width: none; }
.tabs::-webkit-scrollbar { display: none; width: 0; height: 0; }
.tab { appearance: none; background: none; border: 0; padding: 8px 2px 10px; cursor: pointer; white-space: nowrap; color: var(--muted); font: 600 12px/1 inherit; position: relative; }
.tab.active { color: var(--ok); }
.tab.active::after { content: ""; position: absolute; left: 0; right: 0; bottom: -1px; height: 2px; border-radius: 2px; background: var(--ok-bright); }

.page { display: none; padding: 0 14px 20px; }
.page.active { display: block; animation: fadeIn 160ms var(--ease); }
@keyframes fadeIn { from { opacity: 0.45; transform: translateY(2px); } to { opacity: 1; transform: none; } }

.card { background: var(--surface); border: 1px solid var(--border); border-radius: 14px; padding: 13px 14px; margin-bottom: 11px; box-shadow: var(--shadow); }
.hero { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 15px; transition: border-color 200ms ease; }
.hero.on { border-color: var(--ok-line); background: linear-gradient(135deg, rgba(34,197,94,0.08), var(--surface) 65%); }
.hero-left { display: flex; align-items: center; gap: 12px; min-width: 0; }
.lamp { width: 12px; height: 12px; border-radius: 50%; background: #a1a1aa; flex: none; transition: all 220ms var(--ease); }
.lamp.on { background: var(--ok-bright); box-shadow: 0 0 0 4px rgba(34,197,94,0.16); }
.hero-title { font-size: 14px; font-weight: 700; margin-bottom: 5px; }
.hero-title.on { color: var(--ok); }
.pills { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
.pill { display: inline-flex; align-items: center; gap: 4px; min-height: 21px; padding: 1px 8px; border-radius: 99px; font-size: 11px; font-weight: 600; border: 1px solid var(--border); background: var(--surface-2); color: var(--muted); }
.pill.ok { color: var(--ok); border-color: var(--ok-line); background: var(--ok-tint); }
.pill.warn { color: var(--warn); border-color: var(--warn-line); background: var(--warn-tint); }
.pill.danger { color: var(--danger); border-color: rgba(239,68,68,0.28); background: var(--danger-tint); }

.gate-card { text-align: center; padding: 26px 18px; }
.gate-lamp { width: 18px; height: 18px; border-radius: 50%; background: #a1a1aa; margin: 0 auto 10px; box-shadow: 0 0 0 5px rgba(161,161,170,0.12); }

.switch { position: relative; width: 40px; height: 23px; border-radius: 999px; flex: none; background: #d4d4d8; border: none; cursor: pointer; padding: 0; transition: background 180ms var(--ease); }
.switch::after { content: ""; position: absolute; top: 3px; left: 3px; width: 17px; height: 17px; border-radius: 50%; background: #fff; box-shadow: 0 1px 3px rgba(0,0,0,0.2); transition: transform 200ms var(--ease); }
.switch.on { background: var(--ok-bright); }
.switch.on::after { transform: translateX(17px); }

.sec-head { display: flex; align-items: center; justify-content: space-between; margin-bottom: 10px; gap: 8px; flex-wrap: wrap; }
.sec-title { font-size: 12.5px; font-weight: 700; display: flex; align-items: center; gap: 7px; }
.sec-hint { color: var(--muted); font-size: 11px; margin-bottom: 10px; }

.seg { display: flex; flex-wrap: wrap; gap: 7px; margin-bottom: 10px; }
.seg-btn, .btn { appearance: none; border: 1px solid var(--border); background: var(--surface); color: var(--fg); border-radius: 9px; padding: 6px 11px; font: 600 12px/1.2 inherit; cursor: pointer; transition: all 150ms ease; }
.seg-btn:hover, .btn:hover { border-color: var(--ok-line); }
.seg-btn.active { color: var(--ok); background: var(--ok-tint); border-color: var(--ok-line); }
.btn.sm { padding: 5px 9px; font-size: 11px; }
.btn.primary { color: #fff; background: var(--ok); border-color: var(--ok); }
.btn.ghost { background: var(--surface-2); color: var(--muted); }
.btn.danger-ghost { color: var(--danger); border-color: rgba(239,68,68,0.25); background: transparent; }
.btn:disabled { opacity: 0.55; cursor: progress; }

.kv { display: flex; align-items: center; justify-content: space-between; gap: 8px; font-size: 11.5px; color: var(--muted); padding: 7px 0; border-top: 1px solid var(--border); }
.kv code { color: var(--fg); font-size: 11px; overflow-wrap: anywhere; text-align: right; }
.btn-row { display: flex; flex-wrap: wrap; gap: 7px; margin-top: 10px; }

.control-row { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 10px 0; border-top: 1px solid var(--border); }
.control-row.first { border-top: 0; padding-top: 2px; }
.control-label { font-weight: 600; font-size: 12.5px; }
.control-desc { color: var(--muted); font-size: 11px; margin-top: 2px; }

.metrics { display: grid; grid-template-columns: repeat(auto-fit, minmax(118px, 1fr)); gap: 8px; }
.metric { display: flex; flex-direction: column; gap: 3px; padding: 10px 11px; border-radius: 11px; background: var(--surface-2); font-variant-numeric: tabular-nums; }
.metric-val { font-size: 18px; font-weight: 700; line-height: 1.15; }
.metric-val.ok { color: var(--ok); }
.metric-val.warn { color: var(--warn); }
.metric-key { font-size: 11px; color: var(--muted); }

.list-item { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 8px 0; border-top: 1px solid var(--border); font-size: 12px; }
.empty { color: var(--muted); font-size: 11.5px; padding: 8px 0 2px; }
.tag { display: inline-block; padding: 1px 7px; border-radius: 6px; background: var(--surface-2); font-size: 10.5px; font-weight: 600; flex: none; }
.tag.skill { color: var(--ok); background: var(--ok-tint); }
.tag.vuln { color: var(--danger); background: var(--danger-tint); }
.tag.payload { color: var(--warn); background: var(--warn-tint); }
.dot-sm { display: inline-block; width: 7px; height: 7px; border-radius: 50%; margin-right: 6px; flex: none; }
.note { padding: 10px 12px; border-radius: 10px; background: var(--surface-2); color: var(--muted); font-size: 11px; line-height: 1.55; }

.search-row, .input-row { display: flex; gap: 7px; align-items: center; flex-wrap: wrap; margin-top: 6px; }
.search-row { flex-wrap: nowrap; margin-top: 0; }
.input, .select, .textarea { appearance: none; border: 1px solid var(--border); background: var(--surface-2); color: var(--fg); border-radius: 9px; padding: 7px 10px; font: 500 12px/1.3 inherit; outline: none; }
.input { flex: 1; min-width: 110px; }
.select { background: var(--surface-2); }
.textarea { width: 100%; min-height: 84px; resize: vertical; font-family: inherit; line-height: 1.5; margin-top: 7px; }
.input:focus, .textarea:focus, .select:focus { border-color: var(--ok-line); background: var(--surface); }
.hot-chips { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 9px; }
.hot-chip { border: 1px solid var(--border); background: var(--surface-2); color: var(--muted); border-radius: 99px; padding: 3px 9px; font-size: 11px; cursor: pointer; }
.hot-chip:hover { color: var(--ok); border-color: var(--ok-line); }
.hot-chip.active { color: var(--ok); border-color: var(--ok-line); background: var(--ok-tint); font-weight: 600; }

.res-item { padding: 9px 10px; border: 1px solid var(--border); border-radius: 10px; margin-bottom: 7px; cursor: pointer; background: var(--surface); transition: all 140ms ease; }
.res-item:hover { border-color: var(--ok-line); transform: translateY(-1px); }
.res-item.selected { border-color: var(--ok); background: var(--ok-tint); }
.res-head { display: flex; align-items: center; justify-content: space-between; gap: 6px; margin-bottom: 4px; }
.res-name { font-weight: 700; font-size: 12px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.res-desc { color: var(--muted); font-size: 11px; line-height: 1.45; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }

.detail-pre { white-space: pre-wrap; word-break: break-word; margin: 0; padding: 11px 12px; border-radius: 10px; background: var(--surface-2); font-family: -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif; font-size: 12px; line-height: 1.6; color: var(--fg); max-height: 48vh; overflow: auto; user-select: text; }
.ref-chips { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 9px; }
.alert { white-space: pre-wrap; padding: 9px 11px; border-radius: 10px; font-size: 11.5px; margin-bottom: 10px; background: var(--warn-tint); color: var(--warn); border: 1px solid var(--warn-line); }
.alert.err { background: var(--danger-tint); color: var(--danger); border-color: rgba(239,68,68,0.28); }
.alert.ok { background: var(--ok-tint); color: var(--ok); border-color: var(--ok-line); }
.mono-sm { font-family: ui-monospace, Consolas, monospace; font-size: 10.5px; color: var(--muted); overflow-wrap: anywhere; }

.progress-track { width: 100%; height: 6px; border-radius: 99px; background: var(--surface-2); overflow: hidden; margin: 8px 0 6px; }
.progress-fill { height: 100%; background: var(--ok-bright); transition: width 200ms ease; border-radius: 99px; }
.provider-box { border: 1px solid var(--border); border-radius: 11px; padding: 10px 11px; margin-bottom: 9px; background: var(--surface); }
.tool-row { padding: 10px 0; border-top: 1px solid var(--border); }
.tool-row.first { border-top: 0; padding-top: 2px; }
.tool-top { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 3px; }
.tool-detail { font-size: 11px; color: var(--muted); overflow-wrap: anywhere; margin-bottom: 6px; }
.field-label { font-size: 11px; color: var(--muted); margin-top: 7px; }
.result-row { display: flex; align-items: flex-start; gap: 6px; padding: 5px 0; border-top: 1px dashed var(--border); font-size: 11px; }`;
