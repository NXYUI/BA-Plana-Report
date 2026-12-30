-- 시즌 기간을 비워 둘 수 있게 한다 (일정이 정해지기 전에 시즌을 먼저 만들 때).
-- SQLite는 NOT NULL을 바로 뗄 수 없어서 표를 새로 만들어 옮긴다. 이 표를 가리키는 외래 키·트리거는 없다.

CREATE TABLE official_seasons_new (
  id TEXT PRIMARY KEY,
  region TEXT NOT NULL CHECK (region IN ('global', 'jp')),
  name TEXT NOT NULL,
  -- 게임 서버 시간(UTC+9) 기준 YYYY-MM-DD, 둘 다 포함. NULL이면 미정
  starts_on TEXT,
  ends_on TEXT,
  archived INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  updated_by TEXT
);
INSERT INTO official_seasons_new (id, region, name, starts_on, ends_on, archived, created_at, updated_at, updated_by)
  SELECT id, region, name, starts_on, ends_on, archived, created_at, updated_at, updated_by FROM official_seasons;
DROP TABLE official_seasons;
ALTER TABLE official_seasons_new RENAME TO official_seasons;
CREATE INDEX official_seasons_region ON official_seasons(region, starts_on);

-- 목록 판 번호를 올려 앱이 새 형식으로 다시 받게 한다
UPDATE app_meta SET value = value + 1 WHERE key = 'seasons_version';
