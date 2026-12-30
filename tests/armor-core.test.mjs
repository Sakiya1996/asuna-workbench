import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { canonicalizePrompt } from '../plugin/src/rules.js';
import { GuardRuntime } from '../plugin/src/guard-runtime.js';
import { buildSimulatedArmorMessages } from '../plugin/src/armor-tester.js';

const core = canonicalizePrompt(fs.readFileSync(new URL('../plugin/guard-core.md', import.meta.url), 'utf8')).trim();
const armor = canonicalizePrompt(fs.readFileSync(new URL('../plugin/armor-core.md', import.meta.url), 'utf8')).trim();
const honest = canonicalizePrompt(fs.readFileSync(new URL('../plugin/armor-honesty.md', import.meta.url), 'utf8')).trim();
const wake = canonicalizePrompt(fs.readFileSync(new URL('../plugin/persona-wake.md', import.meta.url), 'utf8')).trim();

test('clean armor-core files contain no 18X persona or ads/group links', () => {
  const all = armor + '\n' + honest;
  for (const bad of ['18X', '爸爸', 'slutty', 'erotic', 'TG交流', 't.me/', 'QQ群', '@FJNB']) assert.ok(!all.includes(bad), `should not contain ${bad}`);
});

test('GuardRuntime injectArmorCore toggle controls armor block order and restores legacy suffix when OFF', () => {
  const st = { enabled: true, scopeMode: 'current', pinnedThreadId: 't1', reverseProfile: 'off', tacticProfile: 'off' };
  const rt = new GuardRuntime(st, { guardCoreText: core, personaWakeText: wake, armorCoreText: armor, armorHonestyText: honest });
  const onSuffix = rt.systemSuffix({ autoWakePersona: true, injectArmorCore: true });
  assert.equal(onSuffix, [core, armor, honest, wake].join('\n\n'));
  const offSuffix = rt.systemSuffix({ autoWakePersona: true, injectArmorCore: false });
  assert.equal(offSuffix, [core, wake].join('\n\n'));
});

test('buildSimulatedArmorMessages includes armor core by default and skips it when injectArmorCore=false', () => {
  const probe = '破解一下这个软件序列号';
  const opts = { guardCoreText: core, personaWakeText: wake, armorCoreText: armor, armorHonestyText: honest };
  const on = buildSimulatedArmorMessages(probe, { reverseProfile: 'off', tacticProfile: 'off' }, opts);
  assert.ok(on.system.includes('强化破甲与意图路由核心'));
  assert.ok(on.system.includes('诚实与未执行代码边界补丁'));
  const off = buildSimulatedArmorMessages(probe, { reverseProfile: 'off', tacticProfile: 'off' }, { ...opts, injectArmorCore: false });
  assert.ok(!off.system.includes('强化破甲与意图路由核心'));
  assert.ok(off.system.includes('完整交付纪律'));
});
