// node --test scripts/naru-profile.test.ts
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { REPO_VALUES, applyProfile, renderNotifyConfig, renderWorkflow, validateProfile } from './naru/profile.ts';

const REPO = path.resolve(import.meta.dirname, '..');
const wfDir = path.join(REPO, 'n8n/workflows');

test('REPO_VALUES 가 저장소 파일 값과 같다 (바꾸면 둘 다 바꿀 것)', async () => {
  const all = (await Promise.all((await readdir(wfDir)).filter((f) => f.endsWith('.json')).map((f) => readFile(path.join(wfDir, f), 'utf8')))).join('\n');
  assert.ok(all.includes(REPO_VALUES.calendarId));
  assert.ok(all.includes(encodeURIComponent(REPO_VALUES.calendarId)));
  assert.ok((await readFile(path.join(wfDir, 'notify-slack.json'), 'utf8')).includes(REPO_VALUES.slackOwnerId));
  const notify = JSON.parse(await readFile(path.join(REPO, 'config/naru-notify.json'), 'utf8'));
  assert.equal(notify.platformId, REPO_VALUES.slackDmPlatformId);
  assert.equal(notify.senderId, REPO_VALUES.slackOwnerId);
});

test('renderWorkflow: profile 이 없으면 그대로, 있으면 캘린더(두 가지 표기)·Slack id 를 모두 바꿈', async () => {
  const cal = 'abc123def456@group.calendar.google.com';
  let total = 0;
  for (const f of (await readdir(wfDir)).filter((x) => x.endsWith('.json'))) {
    const text = await readFile(path.join(wfDir, f), 'utf8');
    assert.deepEqual(renderWorkflow(text, {}), { text, replaced: 0 });
    const r = renderWorkflow(text, { calendarId: cal, slackOwnerId: 'U99999999' });
    assert.ok(!r.text.includes(REPO_VALUES.calendarId), f);
    assert.ok(!r.text.includes(encodeURIComponent(REPO_VALUES.calendarId)), f);
    assert.ok(!r.text.includes(REPO_VALUES.slackOwnerId), f);
    JSON.parse(r.text); // JSON 이 깨지지 않음
    total += r.replaced;
  }
  assert.ok(total >= 15, `바꾼 곳 ${total}`);
});

test('validateProfile', () => {
  assert.deepEqual(validateProfile({}), {});
  assert.deepEqual(validateProfile({ name: 'company-mac', calendarId: '' }), { name: 'company-mac' });
  assert.throws(() => validateProfile({ calendarId: 'primary' }), /calendarId/);
  assert.throws(() => validateProfile({ agentGroupId: 'xx' }), /agentGroupId/);
  assert.throws(() => validateProfile({ token: 'x' }), /모르는 키/);
  assert.throws(() => validateProfile([]), /객체/);
  assert.throws(() => validateProfile({ slackDmPlatformId: 'D0123' }), /slack:D/);
});

test('applyProfile: 나노클로 위치가 바뀌면 그룹 폴더도 따라감', () => {
  const cfg = { nanoclawDir: '~/nanoclaw', groupDir: '~/nanoclaw/groups/naru', agentGroupId: 'ag-1111111111', destination: 'slack-mg-1', other: 1 };
  assert.deepEqual(applyProfile(cfg, {}), cfg);
  assert.deepEqual(applyProfile(cfg, { nanoclawDir: '~/work/nanoclaw', agentGroupId: 'ag-2222222222', destination: 'slack-mg-2' }), {
    nanoclawDir: '~/work/nanoclaw', groupDir: '~/work/nanoclaw/groups/naru', agentGroupId: 'ag-2222222222', destination: 'slack-mg-2', other: 1,
  });
});

test('renderNotifyConfig', () => {
  const repo = { ncl: '~/nanoclaw/bin/ncl', channelType: 'slack', platformId: 'slack:D0CGZL9TWLS', senderId: 'U0CG6C8LUD7', timeoutSec: 30 };
  assert.deepEqual(renderNotifyConfig(repo, {}), repo);
  assert.deepEqual(renderNotifyConfig(repo, { nanoclawDir: '/opt/nc', slackDmPlatformId: 'slack:D1234567' }), { ...repo, ncl: '/opt/nc/bin/ncl', platformId: 'slack:D1234567' });
});

test('briefing.ts loadBriefingConfig 가 ~/.naru/profile.json 을 덮음', async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'naru-prof-'));
  const old = process.env.HOME;
  process.env.HOME = home;
  try {
    const { loadBriefingConfig } = await import('./briefing.ts');
    const base = await loadBriefingConfig(REPO);
    assert.equal(base.agentGroupId, 'ag-e2079e96-05e3-4a53-86af-6eafe9138622');
    await mkdir(path.join(home, '.naru'));
    await writeFile(path.join(home, '.naru/profile.json'), JSON.stringify({ agentGroupId: 'ag-12345678-aaaa', destination: 'slack-mg-9' }));
    const c = await loadBriefingConfig(REPO);
    assert.equal(c.agentGroupId, 'ag-12345678-aaaa');
    assert.equal(c.destination, 'slack-mg-9');
    assert.equal(c.groupDir, base.groupDir);
    await writeFile(path.join(home, '.naru/profile.json'), JSON.stringify({ agentGroupId: 'bad' }));
    await assert.rejects(loadBriefingConfig(REPO), /agentGroupId/);
  } finally {
    process.env.HOME = old;
  }
});

test('agentGroupId: 예전 UUID 형식과 새 마법사 형식(ag-<숫자>-<글자>) 둘 다', async () => {
  const { validateProfile } = await import('./naru/profile.ts');
  assert.equal(validateProfile({ agentGroupId: 'ag-e2079e96-05e3-4a53-86af-6eafe9138622' }).agentGroupId, 'ag-e2079e96-05e3-4a53-86af-6eafe9138622');
  assert.equal(validateProfile({ agentGroupId: 'ag-1795417007455-8tafku' }).agentGroupId, 'ag-1795417007455-8tafku');
  assert.throws(() => validateProfile({ agentGroupId: 'ag-1; rm -rf' }));
});
