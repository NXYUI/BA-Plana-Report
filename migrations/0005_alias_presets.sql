-- 별칭 프리셋: 관리자가 학생마다 기본 별칭을 정해 두면 모든 사용자가 받아 쓴다(검색에만, 인식에는 쓰지 않음).
-- 사용자가 그 학생의 별칭을 고치면 그때부터는 자기 목록을 쓴다 (앱의 roster.json aliasesOwn, 동기화 alias 레코드).

CREATE TABLE alias_presets (
  -- 명부 키 (이름이 같은 SchaleDB 항목 중 가장 작은 Id)
  student_key TEXT PRIMARY KEY,
  -- JSON 배열 (normalizeAlias: 20개, 한 개 30자까지)
  aliases TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  -- 마지막으로 고친 관리자 (users.id)
  updated_by TEXT
);

INSERT INTO app_meta (key, value) VALUES ('alias_presets_version', 0);
