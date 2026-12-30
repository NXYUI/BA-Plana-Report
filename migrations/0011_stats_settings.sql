-- 운영자(사이트 주인) 기록을 섞는 공유 통계(2026-10-19, worker/stats.ts)
-- - season_stats.stats_fp: 그 결과를 어떤 집계 방식·운영자 설정으로 계산했는지(지문). 예약 작업이 지금 지문과 다른 진행 중 시즌을
--   다시 계산 대상으로 하고 결과를 가린다(urgent). 배포 직후, 주인 설정을 바꿨을 때, 보관을 푼 시즌, 옛 버전이 계산한 결과에 쓰인다
-- - stats_owner_history: 한 번이라도 운영자였던 Discord ID 키. 운영자 몫은 공개되므로, 운영자에서 빠져도 인원을 셀 때 계속 뺀다
--   (빼지 않으면 예전에 공개된 그 사람 몫을 합계에서 빼 다른 사람의 기록을 알아낼 수 있다)
ALTER TABLE season_stats ADD COLUMN stats_fp TEXT;

CREATE TABLE stats_owner_history (
  discord_id TEXT PRIMARY KEY,
  first_at INTEGER NOT NULL
) WITHOUT ROWID;
