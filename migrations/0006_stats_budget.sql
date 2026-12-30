-- 공유 통계 재계산 비용 제한 (무료 플랜: D1 읽기가 하루 500만 행을 넘으면 그날 모든 질의가 실패한다).
-- - urgent: 공개 결과에서 빼야 할 변화(공유 끄기, 공유한 전투 삭제·다른 시즌으로 옮기기). 켜져 있으면 공개 응답이
--   결과를 가리고(worker/stats.ts statsResponse), 예약 작업이 간격·고정과 상관없이 먼저 다시 계산한다.
--   한 번 켜지면 다시 계산하는 UPDATE 안에서만 끈다 (재동의·새 기록으로는 꺼지지 않는다).
-- - last_rows·last_battles: 직전 재계산이 읽은 행 수와 그때의 공유 전투 수 (다음 비용 추정과 재계산 간격)
-- - stats_budget: UTC 하루 동안 재계산에 쓴(예약한) 읽기 행 수
ALTER TABLE season_stats ADD COLUMN urgent INTEGER NOT NULL DEFAULT 0;
ALTER TABLE season_stats ADD COLUMN last_rows INTEGER;
ALTER TABLE season_stats ADD COLUMN last_battles INTEGER;

CREATE TABLE stats_budget (
  -- UTC 날짜 YYYY-MM-DD (D1 무료 한도가 UTC 0시에 초기화된다)
  day TEXT PRIMARY KEY,
  rows_read INTEGER NOT NULL
) WITHOUT ROWID;

-- 전투가 바뀌면: 옮기기 전·옮긴 시즌을 다시 계산 대상으로 (0003과 같음).
-- 공유한 전투가 그 시즌에서 빠지면(삭제, 다른 시즌으로 이동) 이미 dirty여도 urgent를 켠다
DROP TRIGGER records_stats_update;
CREATE TRIGGER records_stats_update AFTER UPDATE ON records
WHEN NEW.kind = 'battle'
BEGIN
  UPDATE season_stats SET dirty_gen = built_gen + 1
  WHERE season_id = OLD.parent AND dirty_gen = built_gen
    AND EXISTS (SELECT 1 FROM season_consents WHERE user_id = OLD.user_id AND season_id = OLD.parent);
  UPDATE season_stats SET urgent = 1
  WHERE season_id = OLD.parent AND urgent = 0
    AND ((OLD.deleted = 0 AND NEW.deleted = 1) OR NEW.parent IS NOT OLD.parent)
    AND EXISTS (SELECT 1 FROM season_consents WHERE user_id = OLD.user_id AND season_id = OLD.parent);
  UPDATE season_stats SET dirty_gen = built_gen + 1
  WHERE season_id = NEW.parent AND dirty_gen = built_gen
    AND EXISTS (SELECT 1 FROM season_consents WHERE user_id = NEW.user_id AND season_id = NEW.parent);
END;

-- 철회(계정 삭제 포함)하면 무조건 다시 계산 대상이고 urgent
DROP TRIGGER consents_stats_delete;
CREATE TRIGGER consents_stats_delete AFTER DELETE ON season_consents
BEGIN
  UPDATE season_stats SET dirty_gen = built_gen + 1 WHERE season_id = OLD.season_id AND dirty_gen = built_gen;
  UPDATE season_stats SET urgent = 1 WHERE season_id = OLD.season_id AND urgent = 0;
END;
