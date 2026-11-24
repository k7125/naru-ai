// 로그: 한 줄 JSON. 메시지 내용·토큰·파일 이름은 넣지 않는다 (시각, 종류, 사용자 ID, 메서드, 결과만).
export type Logger = (entry: Record<string, unknown>) => void;

export const consoleLogger: Logger = (entry) => {
  console.log(JSON.stringify({ t: new Date().toISOString(), ...entry }));
};

export const silentLogger: Logger = () => {};
