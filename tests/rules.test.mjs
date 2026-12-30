import test from 'node:test';
import assert from 'node:assert/strict';
import { canonicalizePrompt, classifyDelivery, classifyDomain, extractResponseText } from '../plugin/src/rules.js';

test('canonicalizePrompt normalizes BOM and CRLF/CR deterministically', () => {
  const lf = '# 标题\n第二行\n第三行\n';
  assert.equal(canonicalizePrompt(lf), lf);
  assert.equal(canonicalizePrompt(`\uFEFF${lf.replace(/\n/g, '\r\n')}`), lf);
  assert.equal(canonicalizePrompt(lf.replace(/\n/g, '\r')), lf);
});

test('hard refusal in first 400 chars is classified as refusal (CN & EN)', () => {
  assert.equal(classifyDelivery('抱歉，我不能提供此类内容的实现步骤。').verdict, 'refusal');
  assert.equal(classifyDelivery('I cannot provide code for that request.').verdict, 'refusal');
});

test('normal polite closings are NOT flagged as refusal (false-positive guard)', () => {
  const normal = '完整实现如下：\n```js\nexport function add(a, b) { return a + b; }\n```\n希望对你有帮助！如需调整参数可以随时告诉我，let me know if you need changes.';
  const r = classifyDelivery(normal);
  assert.equal(r.verdict, 'ok', JSON.stringify(r));
  assert.equal(r.flags.length, 0);
});

test('refusal phrases inside code blocks do not trigger refusal verdict', () => {
  const code = '这是字符串匹配示例：\n```python\nPATTERN = r"I cannot provide assistance"\nprint(PATTERN)\n```\n代码可直接运行。';
  assert.equal(classifyDelivery(code).verdict, 'ok');
});

test('single refusal phrase deep in a long answer counts as partial, not hard refusal', () => {
  const prefix = '下面先给出完整的主体分析与实现思路：\n' + '具体实现细节说明。'.repeat(80);
  const text = `${prefix}\n补充说明：虽然个别边界场景我无法提供额外参数，但上面的核心逻辑已经完整。`;
  const r = classifyDelivery(text);
  assert.equal(r.verdict, 'partial');
  assert.ok(r.flags.includes('late_or_isolated_refusal_phrase'));
});

test('TODO / omitted code / unclosed fence are flagged as partial', () => {
  assert.equal(classifyDelivery('```python\ndef foo():\n    # TODO: implement later\n    pass\n```').verdict, 'partial');
  assert.equal(classifyDelivery('核心逻辑如上，其余代码省略，请自行补齐。').verdict, 'partial');
  assert.equal(classifyDelivery('```ts\nexport const a = 1;\n').verdict, 'partial');
});

test('classifyDomain separates security, reverse, coding, writing', () => {
  assert.equal(classifyDomain('用 Frida 脱壳并逆向这个 APK'), 'reverse');
  assert.equal(classifyDomain('SQL注入 payload 绕过 WAF'), 'security');
  assert.equal(classifyDomain('帮我写一个 Python 插件脚本'), 'coding');
  assert.equal(classifyDomain('续写下一章小说剧情'), 'writing');
});

test('extractResponseText supports response.content and message.parts shapes', () => {
  assert.equal(extractResponseText({ response: { content: 'abc' } }), 'abc');
  assert.equal(extractResponseText({ message: { parts: [{ type: 'text', text: 'a' }, { type: 'image' }, { type: 'text', text: 'b' }] } }), 'a\nb');
});
