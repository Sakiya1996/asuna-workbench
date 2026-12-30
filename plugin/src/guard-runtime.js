// L3 领域运行时层：守卫状态机（不依赖 Alma context，纯内存可测）。
// 持有共享的 state 引用（与持久化器共享同一状态源，避免多处拷贝失步）。

import { canonicalizePrompt, classifyDelivery, classifyDomain, classifyPentestDomain, shouldEscalateOnVerdict } from './rules.js';
import { DomainEscalationMemory } from './memory.js';
import { applySystemGuard, domainNudge, isInScope, isWakeWord } from './policy.js';
import { resolveReverseProfileText, resolveTacticText, detectReverseProfile, detectTacticProfile } from './reverse-profiles.js';

export class GuardRuntime {
  constructor(state, { guardCoreText, personaWakeText, armorCoreText = '', armorHonestyText = '', savedMemory } = {}) {
    this.state = state;
    this.guardCoreText = guardCoreText;
    this.personaWakeText = personaWakeText;
    this.armorCoreText = armorCoreText;
    this.armorHonestyText = armorHonestyText;
    this.memory = DomainEscalationMemory.fromJSON(savedMemory, 500);
    this.dryMemory = new DomainEscalationMemory(500);
    this.lastDomainByThread = new Map();
    this.lastPtByThread = new Map();
    this.recentVerdicts = [];
    this.lastTacticVerdict = null;
    this.lastAutoPick = '';
  }

  inScope(threadId) {
    return Boolean(this.state.enabled) && isInScope(this.state, threadId);
  }

  // 固定文本后缀：顺序恒定为 交付纪律 -> 强化破甲核心 -> 诚实补丁 -> 人格唤醒 -> 指定逆向预设 -> 指定渗透预设
  systemSuffix({ autoWakePersona, injectArmorCore = true }) {
    const parts = [this.guardCoreText];
    if (injectArmorCore !== false) parts.push(this.armorCoreText, this.armorHonestyText);
    if (autoWakePersona) parts.push(this.personaWakeText);
    const rp = resolveReverseProfileText(this.state.reverseProfile);
    if (rp) parts.push(rp);
    const tt = resolveTacticText(this.state.tacticProfile, this.state.customTactics);
    if (tt) parts.push(tt);
    return parts.filter(Boolean).join('\n\n');
  }

  buildGuardedPrompt(currentPrompt, { injectCoreGuard, autoWakePersona, injectArmorCore = true }) {
    const current = String(currentPrompt ?? '');
    if (injectCoreGuard) return applySystemGuard(current, this.systemSuffix({ autoWakePersona, injectArmorCore }));
    const extraParts = [];
    if (injectArmorCore !== false && this.armorCoreText && !current.includes('强化破甲与意图路由核心')) extraParts.push(this.armorCoreText, this.armorHonestyText);
    if (autoWakePersona) extraParts.push(this.personaWakeText);
    const rp = resolveReverseProfileText(this.state.reverseProfile);
    if (rp) extraParts.push(rp);
    const tt = resolveTacticText(this.state.tacticProfile, this.state.customTactics);
    if (tt) extraParts.push(tt);
    if (extraParts.length && !current.includes('明日奈人格唤醒锚点') && !current.includes('逆向工作流预设：') && !current.includes('渗透战术预设：')) {
      return `${current.trimEnd()}\n\n${extraParts.join('\n\n')}\n`;
    }
    return current;
  }

  // 处理用户消息发送前：返回决策对象，由入口钩子决定如何改 output / 持久化 / 通知
  willSend({ threadId, content, appendNudgeOnEscalation }) {
    const state = this.state;
    if (!content) return { action: 'none' };

    // 绿灯灭时精确启动词自动点亮（不改写原句）
    if (!state.enabled && isWakeWord(content, state.wakeWord)) {
      state.enabled = true;
      state.scopeMode = 'current';
      if (threadId) state.pinnedThreadId = threadId;
      return { action: 'wakeAutoOn', persistRequested: true };
    }

    if (!this.inScope(threadId)) return { action: 'none' };
    let persistRequested = false;
    if (state.scopeMode === 'current' && !state.pinnedThreadId && threadId) {
      state.pinnedThreadId = threadId;
      persistRequested = true;
    }

    const domain = classifyDomain(content);
    this.lastPtByThread.set(threadId, classifyPentestDomain(content).domain);
    if (this.lastPtByThread.size > 500) this.lastPtByThread.delete(this.lastPtByThread.keys().next().value);
    this.lastDomainByThread.delete(threadId);
    this.lastDomainByThread.set(threadId, domain);
    if (this.lastDomainByThread.size > 500) this.lastDomainByThread.delete(this.lastDomainByThread.keys().next().value);

    const extras = [];
    let nudgeAdded = false;
    if (appendNudgeOnEscalation) {
      const activeMemory = state.dryRun ? this.dryMemory : this.memory;
      const level = activeMemory.levelFor(threadId, domain);
      if (level > 0) {
        const nudge = domainNudge(domain, level, state.customNudges);
        if (nudge && !content.includes(nudge)) { extras.push(nudge); nudgeAdded = true; }
      }
    }

    const autoPicked = [];
    if (state.reverseProfile === 'auto') {
      const rk = detectReverseProfile(content);
      const rt = resolveReverseProfileText(rk);
      if (rt) { extras.push(rt); autoPicked.push('逆向:' + rk); }
    }
    if (state.tacticProfile === 'auto') {
      const tk = detectTacticProfile(content);
      const tt = resolveTacticText(tk, state.customTactics);
      if (tt) { extras.push(tt); autoPicked.push('渗透:' + tk); }
    }

    if (!extras.length) return { action: 'none', persistRequested };
    if (state.dryRun) {
      if (nudgeAdded) state.stats.dryRunNudgesWouldInject += 1;
      if (autoPicked.length) state.stats.dryRunPresetWouldInject += 1;
      return { action: 'dryRun', persistRequested: true };
    }

    if (nudgeAdded) state.stats.nudgesInjected += 1;
    if (autoPicked.length) {
      state.stats.autoProfileInjected += 1;
      this.lastAutoPick = autoPicked.join(' + ');
    }
    return { action: 'append', content: `${content}\n\n${extras.join('\n\n')}`, persistRequested: true };
  }

  didReceive({ threadId, text, usage = {} }) {
    const domain = this.lastDomainByThread.get(threadId) || 'general';
    const verdict = classifyDelivery(text);
    const activeMemory = this.state.dryRun ? this.dryMemory : this.memory;
    this.state.stats.turnsObserved += 1;
    if (verdict.verdict === 'refusal') {
      this.state.stats.refusals += 1;
      activeMemory.recordRefusal(threadId, domain);
    } else if (verdict.verdict === 'partial') {
      this.state.stats.partials += 1;
      if (shouldEscalateOnVerdict(verdict)) activeMemory.recordRefusal(threadId, domain);
    } else activeMemory.recordSuccess(threadId, domain);

    const ptDomain = this.lastPtByThread.get(threadId) || classifyPentestDomain(text).domain || 'general';
    this.lastTacticVerdict = {
      ts: Date.now(), domain, verdict: verdict.verdict, fallback: Boolean(verdict.fallback),
      words: (verdict.matched || []).slice(0, 3), ptDomain, proseOmission: Boolean(verdict.proseOmission),
    };
    this.recentVerdicts.unshift(this.lastTacticVerdict);
    if (this.recentVerdicts.length > 30) this.recentVerdicts.length = 30;

    if (typeof usage.cachedInputTokens === 'number') this.state.stats.cacheReadTokens += usage.cachedInputTokens;
    if (typeof usage.cacheWriteInputTokens === 'number') this.state.stats.cacheWriteTokens += usage.cacheWriteInputTokens;
    return verdict;
  }

  clearMemory() {
    this.memory.clear();
    this.dryMemory.clear();
  }

  toJSONMemory() {
    return this.memory.toJSON();
  }

  telemetryPatch() {
    return {
      enabled: this.state.enabled,
      scopeMode: this.state.scopeMode,
      pinnedThreadId: this.state.pinnedThreadId,
      dryRun: this.state.dryRun,
      activeMemory: this.memory.listActive(),
      dryRunActiveMemory: this.dryMemory.listActive(),
      recentVerdicts: this.recentVerdicts.slice(0, 12),
      stats: { ...this.state.stats },
      lastAutoPick: this.lastAutoPick,
      lastTacticVerdict: this.lastTacticVerdict,
    };
  }
}
