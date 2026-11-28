// 나루 → n8n MCP 연결을 자동으로 (setup mcp 단계, 11/13 집 맥에서 손으로 한 순서와 같다)
//
//   1. OneCLI 비밀값 n8n-mcp: host host.docker.internal, path /mcp/naru, Authorization: Bearer {value}
//      값은 naru-ai/.env 의 N8N_MCP_TOKEN — 600 임시 파일로만 넘기고 바로 지운다 (명령줄·화면에 안 나옴)
//      같은 이름이 이미 있으면 지우고 새로 만든다 (다시 설치한 PC 의 남은 볼트 값은 지금 토큰과 다름, 11/28)
//   2. OneCLI 에이전트(identifier = 나루 그룹 id). 나노클로는 첫 실행 때 만들지만, 없으면 미리 만든다 (agents create)
//   3. 에이전트에 비밀값 붙이기 (grants attach-secret)
//   4. ncl groups config add-mcp-server --name n8n --url http://host.docker.internal:5678/mcp/naru  (--headers 없음)
//   5. 그룹 재시작
//
// OneCLI CLI 는 결과를 JSON 으로 낸다 (onecli/onecli-cli pkg/output: 배열은 hint 가 붙으면 {hint, data} 로 감쌈).
// agents list 에는 accessToken 이 있으므로 --fields id,identifier,name 으로만 읽는다.

import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { type Runner } from './doctor.ts';
import { UsageError } from './service.ts';

export const MCP_URL = 'http://host.docker.internal:5678/mcp/naru';
export const MCP_SECRET = 'n8n-mcp';

// ---------- 순수 함수 (시험 대상) ----------

/** OneCLI JSON 출력 → 배열 (그대로 배열이거나 {data:[…]}) */
export function jsonRows(stdout: string): Record<string, unknown>[] {
  let j: unknown;
  try { j = JSON.parse(stdout); } catch { return []; }
  if (Array.isArray(j)) return j as Record<string, unknown>[];
  const d = (j as { data?: unknown })?.data;
  return Array.isArray(d) ? (d as Record<string, unknown>[]) : [];
}

export function jsonObject(stdout: string): Record<string, unknown> | undefined {
  try {
    const j = JSON.parse(stdout) as Record<string, unknown>;
    if (j && typeof j === 'object' && !Array.isArray(j)) return (j.data && typeof j.data === 'object' && !Array.isArray(j.data) ? j.data : j) as Record<string, unknown>;
  } catch { /* 아래 */ }
  return undefined;
}

export function agentIdFor(rows: Record<string, unknown>[], groupId: string): string | undefined {
  const a = rows.find((r) => r.identifier === groupId);
  return typeof a?.id === 'string' ? a.id : undefined;
}

export function secretIdNamed(rows: Record<string, unknown>[], name: string): string | undefined {
  const s = rows.find((r) => r.name === name);
  return typeof s?.id === 'string' ? s.id : undefined;
}

export function groupHasMcp(configJson: unknown): boolean {
  return JSON.stringify(configJson ?? {}).includes(MCP_URL.replace('http://', ''));
}

// ---------- 실행 ----------

async function must(run: Runner, cmd: string, args: string[], what: string): Promise<string> {
  const r = await run(cmd, args, { timeoutMs: 60_000 });
  if (r.code !== 0) throw new UsageError(`${what} 실패: ${(r.stderr || r.stdout).trim().split('\n').pop()?.slice(0, 200) ?? ''}`);
  return r.stdout;
}

/** 이미 된 것은 건너뛴다. 한 일을 돌려준다 */
export async function connectMcp(run: Runner, opts: { ncl: string; groupId: string; groupName: string; mcpToken: string; onecli?: string }): Promise<string[]> {
  const onecli = opts.onecli ?? 'onecli';
  const done: string[] = [];

  // 1. 비밀값 — 이미 있으면 지우고 새로 만든다. 다시 설치한 PC 에는 예전 설치의 볼트가 남아 있을 수 있고(11/28 회사 맥),
  //    그 값은 지금 .env 의 N8N_MCP_TOKEN 과 달라 n8n 이 거절한다 → 나루가 n8n 도구를 못 보고 OneCLI 앱 연결을 권함.
  //    secrets update 는 값을 명령줄(--value)로만 받으므로 쓰지 않는다.
  const old = secretIdNamed(jsonRows(await must(run, onecli, ['secrets', 'list', '--fields', 'id,name', '--max', '200'], 'onecli secrets list')), MCP_SECRET);
  if (old) {
    await must(run, onecli, ['secrets', 'delete', '--id', old], 'onecli secrets delete');
    done.push(`예전 OneCLI 비밀값 ${MCP_SECRET} 지움 (값이 이 PC .env 와 다를 수 있음)`);
  }
  let secretId: string | undefined;
  {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'naru-mcp-'));
    const file = path.join(dir, 'token');
    try {
      await writeFile(file, opts.mcpToken, { mode: 0o600 });
      const out = await must(run, onecli, ['secrets', 'create', '--type', 'generic', '--name', MCP_SECRET, '--host-pattern', 'host.docker.internal',
        '--path-pattern', '/mcp/naru', '--header-name', 'Authorization', '--value-format', 'Bearer {value}', '--file', file], 'onecli secrets create');
      secretId = typeof jsonObject(out)?.id === 'string' ? (jsonObject(out)!.id as string) : undefined;
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
    if (!secretId) throw new UsageError('onecli secrets create 결과에서 id 를 못 읽음 — onecli secrets list 로 n8n-mcp 확인');
    done.push(`OneCLI 비밀값 ${MCP_SECRET} (/mcp/naru 만, 값은 이 PC .env 의 N8N_MCP_TOKEN, 출력 안 함)`);
  }

  // 2. 에이전트
  const list = () => must(run, onecli, ['agents', 'list', '--fields', 'id,identifier,name', '--max', '200'], 'onecli agents list');
  let agentId = agentIdFor(jsonRows(await list()), opts.groupId);
  if (!agentId) {
    await must(run, onecli, ['agents', 'create', '--name', opts.groupName, '--identifier', opts.groupId], 'onecli agents create');
    agentId = agentIdFor(jsonRows(await list()), opts.groupId);
    if (!agentId) throw new UsageError(`OneCLI 에이전트(identifier ${opts.groupId})를 만들었는데 목록에 없음`);
    done.push(`OneCLI 에이전트 만듦 (identifier ${opts.groupId})`);
  }

  // 3. 붙이기 (이미 붙어 있으면 OneCLI 가 그대로 둔다)
  const g = await run(onecli, ['agents', 'grants', 'attach-secret', '--id', agentId, '--secret-id', secretId], { timeoutMs: 60_000 });
  if (g.code !== 0 && !/already|exists/i.test(g.stderr + g.stdout)) throw new UsageError(`onecli agents grants attach-secret 실패: ${(g.stderr || g.stdout).trim().split('\n').pop()?.slice(0, 200) ?? ''}`);
  done.push('에이전트에 비밀값 붙임');

  // 4. MCP 서버
  const cfg = await run(opts.ncl, ['groups', 'config', 'get', '--id', opts.groupId, '--json'], { timeoutMs: 30_000 });
  let has = false;
  try { has = groupHasMcp(JSON.parse(cfg.stdout)); } catch { has = false; }
  if (!has) {
    await must(run, opts.ncl, ['groups', 'config', 'add-mcp-server', '--id', opts.groupId, '--name', 'n8n', '--url', MCP_URL], 'ncl groups config add-mcp-server');
    done.push(`나루 그룹 MCP 서버 n8n → ${MCP_URL} (토큰 머리말 없음, OneCLI 가 넣음)`);
  }
  await must(run, opts.ncl, ['groups', 'restart', '--id', opts.groupId], 'ncl groups restart');
  done.push('나루 그룹 재시작');
  return done;
}
