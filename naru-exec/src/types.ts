// naru-exec 공용 타입

/** 브랜치(또는 레포)가 갱신되지 않았거나 실패한 이유 */
export type Reason =
  | 'auth_failed' // 원격 인증 실패 (자격 증명 없음·틀림, 권한 없음)
  | 'network_unreachable' // 원격에 닿지 못함 (DNS, 연결 거부, 연결 시간 초과)
  | 'timeout' // naru-exec의 명령별·전체 제한 시간 초과
  | 'diverged' // 로컬과 원격이 갈라짐
  | 'dirty' // 체크아웃된 브랜치에 작업 중인 변경이 있음
  | 'missing_local_branch' // 로컬에 브랜치가 없음 (만들지 않는다)
  | 'missing_remote_branch' // 원격에 브랜치가 없음
  | 'operation_in_progress' // merge·rebase·cherry-pick 등이 진행 중
  | 'path_changed' // 시작 후 레포 경로가 root 밖을 가리키게 바뀜
  | 'git_error'; // 그 밖의 git 실패

export type BranchStatus = 'updated' | 'up_to_date' | 'skipped' | 'failed';

export interface BranchResult {
  branch: string;
  status: BranchStatus;
  reason?: Reason;
  /** 원격에만 있는 커밋 수. updated면 반영한 수, skipped면 반영하지 못한 수 */
  newCommits?: number;
  /** 로컬에만 있는 커밋 수 (정보). 0이면 생략 */
  localAhead?: number;
  /** 원격 새 커밋 제목, 최신순 최대 3개 */
  recentCommits?: string[];
  message?: string;
}

export interface RepoResult {
  name: string;
  status: 'ok' | 'failed';
  reason?: Reason;
  message?: string;
  /** 진행 중인 git 작업 (merge, rebase, cherry-pick, revert, bisect) */
  operationInProgress?: string;
  branches: BranchResult[];
}

export interface SyncResult {
  action: 'sync_repos';
  startedAt: string;
  finishedAt: string;
  repos: RepoResult[];
}

export interface Timeouts {
  fetchMs: number;
  localMs: number;
  totalMs: number;
}

export interface RepoConfig {
  name: string;
  /** 설정에 적힌 root 기준 상대 경로 */
  dir: string;
  /** 검증 시점의 실제 경로 (realpath) */
  realDir: string;
  updateLocal: string[];
  default: boolean;
  /** false면 결과에 커밋 제목(recentCommits)을 넣지 않는다 (개수·상태만). 기본 true */
  commitSubjects: boolean;
  /**
   * 체크아웃된 브랜치의 작업 중 변경 판단 (12/11, 동료 피드백).
   * strict(기본): git에 없는 새 파일도 작업 중 변경 → dirty로 건너뜀
   * ignore-untracked: git에 없는 새 파일은 보지 않음. 받아올 커밋과 이름이 겹치면 git이 merge를 거부 → dirty
   */
  localFiles: LocalFilesMode;
}

export type LocalFilesMode = 'strict' | 'ignore-untracked';

export interface Config {
  /** root의 실제 경로 (realpath) */
  root: string;
  timeouts: Timeouts;
  repos: Map<string, RepoConfig>;
}
