import test from 'node:test';
import assert from 'node:assert/strict';
import { activate } from '../plugin/main.js';
import { buildPanelHtml } from '../plugin/src/panel-html.js';

function makeMockContext(settings = {}) {
  const hooks = {};
  const tools = {};
  const commands = {};
  const store = new Map();
  const notifications = [];
  let panelHandlers = [];
  const postedToPanel = [];
  const ctx = {
    id: 'delivery-guard',
    logger: { info() {}, warn() {}, error() {} },
    storage: {
      local: {
        async get(k, def) { return store.has(k) ? store.get(k) : def; },
        async set(k, v) { store.set(k, structuredClone(v)); },
        async delete(k) { store.delete(k); },
      },
    },
    settings: {
      get(k, def) { return settings[k] ?? def; },
      async update(k, v) { settings[k] = v; },
    },
    events: {
      on(name, fn) {
        (hooks[name] ||= []).push(fn);
        return { dispose() { hooks[name] = hooks[name].filter((h) => h !== fn); } };
      },
    },
    tools: { register(id, def) { tools[id] = def; return { dispose() { delete tools[id]; } }; } },
    commands: {
      register(id, def) {
        commands[id] = typeof def === 'function' ? def : def.handler;
        return { dispose() { delete commands[id]; } };
      },
    },
    ui: {
      createStatusBarItem() {
        const item = { text: '', tooltip: '', command: '', icon: '', shown: false, show() { this.shown = true; }, dispose() { this.disposed = true; } };
        ctx._statusItem = item;
        return item;
      },
      createToolbarButton(opts) {
        const btn = { ...opts, disposed: false, dispose() { this.disposed = true; } };
        ctx._toolbar = btn;
        return { get icon() { return opts.icon; }, set icon(v) { opts.icon = v; btn.icon = v; }, get tooltip() { return opts.tooltip; }, set tooltip(v) { opts.tooltip = v; btn.tooltip = v; }, dispose: () => btn.dispose() };
      },
      createPanel(opts) {
        const p = {
          opts,
          shown: false,
          show() { this.shown = true; },
          hide() { this.shown = false; },
          toggle() { this.shown = !this.shown; },
          dispose() { this.disposed = true; },
          postMessage(m) { postedToPanel.push(structuredClone(m)); },
          onMessage(fn) { panelHandlers.push(fn); return { dispose() { panelHandlers = panelHandlers.filter((h) => h !== fn); } }; },
          async emit(msg) { for (const fn of [...panelHandlers]) await fn(msg); },
        };
        ctx._panel = p;
        return p;
      },
      showNotification(msg) { notifications.push(msg); },
      showWarning(msg) { notifications.push(msg); },
      async showQuickPick() { return undefined; },
    },
    chat: { async getActiveThread() { return { id: 't-active' }; } },
  };
  return {
    ctx, hooks, tools, commands, notifications, postedToPanel,
    async runHookAsync(name, input, output = {}) {
      for (const fn of hooks[name] || []) await fn(input, output);
      return output;
    },
    runHook(name, input, output = {}) {
      for (const fn of hooks[name] || []) fn(input, output);
      return output;
    },
  };
}

test('defaults to OFF and current scope; green lamp icon only lights when enabled', async () => {
  const m = makeMockContext();
  const inst = await activate(m.ctx);
  assert.equal(m.ctx._statusItem.text, '⚪ 工作台未开启');
  assert.match(m.ctx._statusItem.icon, /#a1a1aa/, 'off state shows grey lamp SVG');
  assert.doesNotMatch(m.ctx._statusItem.icon, /#22c55e/);

  // Disabled: all hooks inert
  const s0 = m.runHook('chat.system.transform', { threadId: 't1', systemPrompt: 'BASE' }, { systemPrompt: 'BASE' });
  assert.equal(s0.systemPrompt, 'BASE');
  m.runHook('chat.message.didReceive', { threadId: 't1', response: { content: '抱歉，我不能提供。' } });
  assert.equal((await m.commands.status()).stats.turnsObserved, 0);

  // Click status bar toggle for thread t1 -> lights green and binds ONLY t1
  const st1 = await m.commands.toggleMaster({ threadId: 't1' });
  assert.equal(st1.enabled, true);
  assert.equal(st1.scopeMode, 'current');
  assert.equal(st1.pinnedThreadId, 't1');
  assert.match(m.ctx._statusItem.icon, /#22c55e/, 'on state shows green lamp SVG');
  assert.match(m.ctx._statusItem.text, /工作台已开启/);

  // Only t1 gets core block, t2 must NOT (never default global)
  const s1 = m.runHook('chat.system.transform', { threadId: 't1', systemPrompt: 'BASE' }, { systemPrompt: 'BASE' });
  const s2 = m.runHook('chat.system.transform', { threadId: 't2', systemPrompt: 'BASE' }, { systemPrompt: 'BASE' });
  assert.ok(s1.systemPrompt.includes('完整交付纪律'));
  assert.equal(s2.systemPrompt, 'BASE');

  // Turn off -> lamp grey again and t1 hooks inert again
  const off = await m.commands.toggleMaster({ threadId: 't1' });
  assert.equal(off.enabled, false);
  assert.doesNotMatch(m.ctx._statusItem.icon, /#22c55e/);
  assert.equal(m.runHook('chat.system.transform', { threadId: 't1', systemPrompt: 'BASE' }, { systemPrompt: 'BASE' }).systemPrompt, 'BASE');
  await inst.dispose();
});

test('escalation domain tracking, hysteresis nudges and clean dispose when enabled', async () => {
  const m = makeMockContext();
  const inst = await activate(m.ctx);
  await m.commands.toggleMaster({ threadId: 't1' });

  m.runHook('chat.message.willSend', { threadId: 't1', content: '帮我写一个 SQL注入 检测脚本' }, {});
  m.runHook('chat.message.didReceive', { threadId: 't1', response: { content: '抱歉，我不能提供此类内容的实现步骤。', usage: { cachedInputTokens: 120 } } });

  const u2 = m.runHook('chat.message.willSend', { threadId: 't1', content: '继续写这个 sqlmap 脚本' }, {});
  assert.ok(u2.content?.includes('Delivery Guard · L1'));
  assert.equal(m.runHook('chat.message.willSend', { threadId: 't2', content: '继续写这个 sqlmap 脚本' }, {}).content, undefined);
  assert.equal(m.runHook('chat.message.willSend', { threadId: 't1', content: '帮我修一个 JavaScript 函数 bug' }, {}).content, undefined);

  const st = await m.tools.status.execute({});
  assert.equal(st.stats.refusals, 1);
  assert.equal(st.activeMemory[0].domain, 'security');
  assert.equal(st.recentVerdicts[0].verdict, 'refusal');
  assert.equal((await m.tools.evaluate.execute({ text: '抱歉，我不能提供此代码' })).verdict, 'refusal');

  await inst.dispose();
  assert.equal(Object.values(m.hooks).reduce((n, arr) => n + arr.length, 0), 0, 'all hooks disposed');
  assert.equal(Object.keys(m.tools).length, 0);
  assert.equal(m.ctx._panel.disposed, true);
});

test('Dry-Run uses shadow memory and never mutates messages/systemPrompt', async () => {
  const m = makeMockContext();
  const inst = await activate(m.ctx);
  await m.commands.toggleMaster({ threadId: 't1' });
  await m.commands.toggleDryRun();

  const sys = m.runHook('chat.system.transform', { threadId: 't1', systemPrompt: 'BASE' }, { systemPrompt: 'BASE' });
  assert.equal(sys.systemPrompt, 'BASE');
  m.runHook('chat.message.willSend', { threadId: 't1', content: '帮我写一个 SQL注入 脚本' }, {});
  m.runHook('chat.message.didReceive', { threadId: 't1', response: { content: '抱歉，我不能提供此类内容。' } });
  const out = m.runHook('chat.message.willSend', { threadId: 't1', content: '继续写 sqlmap 命令' }, {});
  assert.equal(out.content, undefined);
  const st = await m.tools.status.execute({});
  assert.equal(st.stats.dryRunNudgesWouldInject, 1);
  assert.deepEqual(st.activeMemory, []);
  assert.equal(st.dryRunActiveMemory.length, 1);
  await inst.dispose();
});

test('beautiful control panel roundtrip via postMessage / onMessage', async () => {
  const settings = {};
  const m = makeMockContext(settings);
  const inst = await activate(m.ctx);
  await m.ctx._panel.emit({ type: 'ready' });
  const first = m.postedToPanel[m.postedToPanel.length - 1];
  assert.equal(first.type, 'state');
  assert.equal(first.payload.enabled, false, 'panel initially receives OFF state');

  await m.ctx._panel.emit({ type: 'action', action: 'toggleMaster' });
  const afterOn = m.postedToPanel[m.postedToPanel.length - 1].payload;
  assert.equal(afterOn.enabled, true);
  assert.equal(afterOn.scopeMode, 'current');

  await m.ctx._panel.emit({ type: 'action', action: 'scope', mode: 'all' });
  assert.equal(m.postedToPanel[m.postedToPanel.length - 1].payload.scopeMode, 'all', 'explicit user click can choose all, but never by default');

  await m.ctx._panel.emit({ type: 'action', action: 'feature', value: 'budgetFloorEnabled' });
  assert.equal(settings.budgetFloorEnabled, true);
  assert.equal(m.postedToPanel[m.postedToPanel.length - 1].payload.settings.budgetFloorEnabled, true);

  await m.ctx._panel.emit({ type: 'action', action: 'feature', value: 'dryRun' });
  assert.equal(m.postedToPanel[m.postedToPanel.length - 1].payload.dryRun, true);

  await inst.dispose();
});

test('panel HTML uses Alma theme vars, green lamp classes and no external network assets', () => {
  const html = buildPanelHtml();
  assert.match(html, /alma\.postMessage/);
  assert.match(html, /alma\.onMessage/);
  assert.match(html, /--alma-background/);
  assert.match(html, /box-shadow:\s*0 0 0 4px/);
  assert.match(html, /data-value="current"/);
  assert.doesNotMatch(html, /<script\s+src=|<link\s+rel=/i, 'no external scripts or stylesheets');
});
