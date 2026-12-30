-- 공유 통계 반영 상한을 사람마다 다르게: 관리자 지정 > Discord "전술분석가" 역할(무제한) > 기본(worker/stats.ts STATS_RULES).
-- - users.share_role: 전술분석가 역할을 마지막으로 확인한 결과(1 = 있음). share_role_checked_at: 그 확인에 성공한 시각.
--   확인에 실패하면(Discord 장애·제한) 두 값을 그대로 둔다. 서버에 없는 사람(404)은 역할 없음
-- - share_limits: 관리자가 사람마다 정한 상한. 칸마다 NULL = 따르기(역할이 있으면 무제한, 없으면 기본), 0 = 무제한, 양수 = 그 숫자
--   team_cap: (사람, 역할, 편성)마다 반영하는 판수. battle_cap: 시즌 전체 전투 수(집계에서는 편성 2건 = 전투 1건으로 센다)
-- 바뀌면 그 사람이 공유 중인 시즌을 다시 계산 대상으로 표시한다. 공개 결과를 가리는 urgent는 켜지 않는다
-- (urgent는 공유 끄기·삭제처럼 빼야 하는 기록용이다). 상한 변경만으로는 고정된 시즌을 다시 계산하지 않는다
-- (그 시즌을 다른 까닭으로 다시 계산하면 그때의 상한이 쓰인다)

ALTER TABLE users ADD COLUMN share_role INTEGER NOT NULL DEFAULT 0 CHECK (share_role IN (0, 1));
ALTER TABLE users ADD COLUMN share_role_checked_at INTEGER NOT NULL DEFAULT 0;
-- 관리자의 "역할 다시 확인"을 시도한 시각: Discord에 묻기 전에 한 문장으로 잡아 두어, 동시에 누르거나 실패를 되풀이해도 1분에 한 번만 묻는다
ALTER TABLE users ADD COLUMN share_role_recheck_at INTEGER NOT NULL DEFAULT 0;
-- 역할이 있는 사람만 (설정을 지웠을 때 한꺼번에 지우는 문장이 사용자 전체를 훑지 않게)
CREATE INDEX users_share_role ON users(share_role) WHERE share_role = 1;

CREATE TABLE share_limits (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  team_cap INTEGER CHECK (team_cap IS NULL OR (typeof(team_cap) = 'integer' AND team_cap BETWEEN 0 AND 100000)),
  battle_cap INTEGER CHECK (battle_cap IS NULL OR (typeof(battle_cap) = 'integer' AND battle_cap BETWEEN 0 AND 100000)),
  updated_at INTEGER NOT NULL,
  -- 마지막으로 고친 관리자 (users.id). 계정이 지워져도 지정은 남는다
  updated_by TEXT
) WITHOUT ROWID;

CREATE TRIGGER share_limits_stats_insert AFTER INSERT ON share_limits
BEGIN
  UPDATE season_stats SET dirty_gen = built_gen + 1
  WHERE dirty_gen = built_gen AND season_id IN (SELECT season_id FROM season_consents WHERE user_id = NEW.user_id);
END;

CREATE TRIGGER share_limits_stats_update AFTER UPDATE ON share_limits
WHEN OLD.team_cap IS NOT NEW.team_cap OR OLD.battle_cap IS NOT NEW.battle_cap
BEGIN
  UPDATE season_stats SET dirty_gen = built_gen + 1
  WHERE dirty_gen = built_gen AND season_id IN (SELECT season_id FROM season_consents WHERE user_id = NEW.user_id);
END;

CREATE TRIGGER share_limits_stats_delete AFTER DELETE ON share_limits
BEGIN
  UPDATE season_stats SET dirty_gen = built_gen + 1
  WHERE dirty_gen = built_gen AND season_id IN (SELECT season_id FROM season_consents WHERE user_id = OLD.user_id);
END;

-- 기본 상한을 바꿨다(같은 조합 20 → 40판, 한 사람 200 → 320판, worker/stats.ts STATS_RULES): 모든 시즌을 한 번 다시 계산 대상으로.
-- 고정된 시즌은 기존 규칙대로, 고정 전에 마지막으로 계산했으면 다시 계산하지 않는다
UPDATE season_stats SET dirty_gen = built_gen + 1 WHERE dirty_gen = built_gen;

CREATE TRIGGER users_share_role_stats AFTER UPDATE OF share_role ON users
WHEN OLD.share_role IS NOT NEW.share_role
BEGIN
  UPDATE season_stats SET dirty_gen = built_gen + 1
  WHERE dirty_gen = built_gen AND season_id IN (SELECT season_id FROM season_consents WHERE user_id = NEW.id);
END;
