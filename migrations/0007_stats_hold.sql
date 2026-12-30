-- 공유 통계 재계산 보완
-- - season_stats.hold_day: 오늘(UTC) 예산으로 모자라 미룬 날. 그날은 다시 세지도 않는다
--   (예산에 못 드는 큰 시즌을 10분마다 세기만 해도 읽기가 쌓이고, 앞자리를 차지해 다른 시즌을 막기 때문)
-- - official_seasons.archived_at: 보관한 시각. 통계 고정 기준이므로 이름·기간을 고쳐도 바뀌지 않는다 (updated_at은 바뀐다)
ALTER TABLE season_stats ADD COLUMN hold_day TEXT;
ALTER TABLE official_seasons ADD COLUMN archived_at INTEGER;
UPDATE official_seasons SET archived_at = updated_at WHERE archived = 1;
