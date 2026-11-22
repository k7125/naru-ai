import assert from 'node:assert/strict';
import path from 'node:path';
import { describe, it } from 'node:test';
import { PACKAGE_DIR, configPathFromEnv, notifyConfigPathFromEnv, resolveConfigPath } from '../src/env.ts';

describe('설정 경로', () => {
  it('상대 경로는 naru-exec 폴더 기준, ~/ 는 홈, 절대 경로는 그대로', () => {
    assert.equal(resolveConfigPath('../config/repos.demo.json'), path.resolve(PACKAGE_DIR, '../config/repos.demo.json'));
    assert.equal(resolveConfigPath('~/.naru/repos.json', '/Users/me'), '/Users/me/.naru/repos.json');
    assert.equal(resolveConfigPath('/etc/x.json'), '/etc/x.json');
    assert.equal(configPathFromEnv({ NARU_EXEC_REPOS_CONFIG: '/a/b.json' }), '/a/b.json');
    assert.equal(notifyConfigPathFromEnv({}), undefined);
    assert.throws(() => configPathFromEnv({}), /NARU_EXEC_REPOS_CONFIG/);
  });
});
