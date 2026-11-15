// node --test scripts/briefing.test.ts
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFile } from 'node:fs/promises';
import { renderTemplate, resolveInside, taskSlug, upsertBlock, validateConfig } from './briefing.ts';

test('resolveInside: 안쪽 경로만 허용', () => {
  assert.equal(resolveInside('/g', 'briefing/a.png', 'x'), '/g/briefing/a.png');
  assert.throws(() => resolveInside('/g', '../a', 'x'));
  assert.throws(() => resolveInside('/g', 'b/../../a', 'x'));
  assert.throws(() => resolveInside('/g', '/etc/passwd', 'x'));
  assert.throws(() => resolveInside('/g', '.', 'x'));
  assert.throws(() => resolveInside('/g', '', 'x'));
});

test('taskSlug: 나노클로 규칙과 같음', () => {
  assert.equal(taskSlug('morning briefing'), 'morning-briefing');
  assert.equal(taskSlug('  Morning  Briefing!! '), 'morning-briefing');
  assert.equal(taskSlug('아침'), '');
});

test('renderTemplate: 값 치환, 남은 자리표시는 오류', () => {
  assert.equal(renderTemplate('to {{DESTINATION}}', { DESTINATION: 'slack-x' }), 'to slack-x');
  assert.throws(() => renderTemplate('{{NOPE}}', {}));
});

test('upsertBlock: 표시 구간만 바꾸고 나머지는 보존', () => {
  const first = upsertBlock('', 'A');
  assert.match(first, /naru-ai:begin[\s\S]*\nA\n<!-- naru-ai:end -->\n$/);
  const withOwn = upsertBlock('나루가 쓴 줄\n', 'A');
  assert.ok(withOwn.startsWith('나루가 쓴 줄\n\n<!-- naru-ai:begin'));
  const replaced = upsertBlock(withOwn + '\n뒤에 쓴 줄\n', 'B');
  assert.ok(replaced.includes('나루가 쓴 줄') && replaced.includes('뒤에 쓴 줄'));
  assert.ok(replaced.includes('\nB\n') && !replaced.includes('\nA\n'));
  assert.equal(upsertBlock(replaced, 'B'), replaced);
});

test('validateConfig: 저장소 설정은 통과, 틀린 값은 거부', async () => {
  const cfg = JSON.parse(await readFile(new URL('../config/briefing.json', import.meta.url), 'utf8'));
  assert.doesNotThrow(() => validateConfig(cfg));
  assert.throws(() => validateConfig({ ...cfg, agentGroupId: 'nope' }));
  assert.throws(() => validateConfig({ ...cfg, destination: 'a b' }));
  assert.throws(() => validateConfig({ ...cfg, task: { ...cfg.task, recurrence: '30 7 * *' } }));
  assert.throws(() => validateConfig({ ...cfg, files: [] }));
});
