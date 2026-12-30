-- 공유 통계: 사용자가 시즌마다 동의하면 그 시즌의 전투 기록이 공개 집계에 들어간다.
-- 집계는 예약 작업(worker scheduled)이 바뀐 시즌만 다시 계산해 season_stats.body(JSON)에 둔다.
-- 바뀐 시즌 표시는 트리거가 같은 트랜잭션에서 한다 (동기화 batch가 실패하면 표시도 함께 취소된다).

CREATE TABLE season_consents (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  -- official_seasons.id
  season_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, season_id)
) WITHOUT ROWID;
CREATE INDEX season_consents_season ON season_consents(season_id, user_id);

-- dirty_gen > built_gen 이면 다시 계산할 시즌. 표시는 깨끗할 때만 올린다 (같은 시즌에 쓰기가 몰려도 행을 한 번만 쓴다)
CREATE TABLE season_stats (
  season_id TEXT PRIMARY KEY,
  dirty_gen INTEGER NOT NULL DEFAULT 1,
  built_gen INTEGER NOT NULL DEFAULT 0,
  built_at INTEGER,
  -- 마지막으로 계산을 시도한 시각 (실패한 시즌이 다른 시즌을 계속 막지 않게 오래된 것부터 고른다)
  attempted_at INTEGER NOT NULL DEFAULT 0,
  -- 공개 통계 JSON (worker/stats.ts)
  body TEXT
);

-- 전투가 생기면: 그 사용자가 동의한 시즌이면 표시
CREATE TRIGGER records_stats_insert AFTER INSERT ON records
WHEN NEW.kind = 'battle' AND NEW.parent IS NOT NULL
BEGIN
  UPDATE season_stats SET dirty_gen = built_gen + 1
  WHERE season_id = NEW.parent AND dirty_gen = built_gen
    AND EXISTS (SELECT 1 FROM season_consents WHERE user_id = NEW.user_id AND season_id = NEW.parent);
END;

-- 전투가 바뀌거나 지워지면(삭제도 deleted·parent UPDATE): 옮기기 전 시즌과 옮긴 시즌을 각각 그 시즌의 동의로 본다
CREATE TRIGGER records_stats_update AFTER UPDATE ON records
WHEN NEW.kind = 'battle'
BEGIN
  UPDATE season_stats SET dirty_gen = built_gen + 1
  WHERE season_id = OLD.parent AND dirty_gen = built_gen
    AND EXISTS (SELECT 1 FROM season_consents WHERE user_id = OLD.user_id AND season_id = OLD.parent);
  UPDATE season_stats SET dirty_gen = built_gen + 1
  WHERE season_id = NEW.parent AND dirty_gen = built_gen
    AND EXISTS (SELECT 1 FROM season_consents WHERE user_id = NEW.user_id AND season_id = NEW.parent);
END;

-- 동의하면: 시즌 행이 없으면 만들고(처음 계산 대기), 있으면 표시. 동의 전에 올린 기록도 다음 계산에 들어간다
CREATE TRIGGER consents_stats_insert AFTER INSERT ON season_consents
BEGIN
  INSERT INTO season_stats (season_id) VALUES (NEW.season_id)
  ON CONFLICT (season_id) DO UPDATE SET dirty_gen = built_gen + 1 WHERE dirty_gen = built_gen;
END;

-- 철회(계정 삭제 포함)하면 무조건 표시 (이미 지워진 동의를 다시 확인하지 않는다)
CREATE TRIGGER consents_stats_delete AFTER DELETE ON season_consents
BEGIN
  UPDATE season_stats SET dirty_gen = built_gen + 1 WHERE season_id = OLD.season_id AND dirty_gen = built_gen;
END;
