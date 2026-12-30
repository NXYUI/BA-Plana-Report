-- 하루(UTC) 쓰기 예산을 계정과 따로 (2026-10-25, worker/budget.ts)
-- 1) 사용자마다(기본 동기화·공유 동의): users.writes_today 대신 Discord ID의 키 해시(users.discord_id)로 센다.
--    계정을 지웠다 같은 Discord로 다시 만들어도 그날 쓴 양이 남는다 (지우고 다시 만들기를 되풀이해 모두가 나눠 쓰는 쓰기 한도를 다 쓰지 못하게)
CREATE TABLE sync_budget (
  key TEXT PRIMARY KEY,
  day INTEGER NOT NULL,
  writes INTEGER NOT NULL
);
-- 값은 src/core/sync/model.ts의 SYNC_LIMITS.dailyWrites와 같아야 한다 (tests/d1-repo.test.ts가 확인)
CREATE TRIGGER sync_budget_insert BEFORE INSERT ON sync_budget
WHEN NEW.writes > 3000
BEGIN
  SELECT RAISE(ABORT, 'write_budget');
END;
CREATE TRIGGER sync_budget_update BEFORE UPDATE ON sync_budget
WHEN NEW.writes > 3000 AND NEW.writes > OLD.writes
BEGIN
  SELECT RAISE(ABORT, 'write_budget');
END;
-- 옛 예산(users.write_day·writes_today)은 더 쓰지 않는다
DROP TRIGGER IF EXISTS users_write_budget;

-- 2) 사이트 전체: 기본 동기화·공유 동의·금고 쓰기를 모두 합친 하루 상한. D1 무료 한도(하루 10만 행)에 닿기 전에 이 쓰기들만 멈추고,
--    로그인·세션·공유 통계 계산 몫을 남긴다. 상한은 write_caps 줄로 정한다 (유료 플랜이면 UPDATE로 올린다)
CREATE TABLE write_caps (
  name TEXT PRIMARY KEY,
  cap INTEGER NOT NULL
);
INSERT INTO write_caps (name, cap) VALUES ('global', 70000);

CREATE TABLE global_budget (
  day INTEGER PRIMARY KEY,
  writes INTEGER NOT NULL
);
CREATE TRIGGER global_budget_insert BEFORE INSERT ON global_budget
WHEN NEW.writes > (SELECT cap FROM write_caps WHERE name = 'global')
BEGIN
  SELECT RAISE(ABORT, 'global_budget');
END;
CREATE TRIGGER global_budget_update BEFORE UPDATE ON global_budget
WHEN NEW.writes > (SELECT cap FROM write_caps WHERE name = 'global') AND NEW.writes > OLD.writes
BEGIN
  SELECT RAISE(ABORT, 'global_budget');
END;
