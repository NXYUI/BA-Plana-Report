-- 권한(관리자·전술분석가)을 Discord 서버 역할 대신 관리 화면의 Discord ID 목록으로 정한다 (사용자 결정, 2026-10-19).
-- - 주인: 설정(wrangler.jsonc OWNER_DISCORD_IDS)에 고정한다. 언제나 관리자이고 화면에서 뺄 수 없다. 관리자를 넣고 빼는 것은 주인만
-- - Discord ID는 원래 값으로 저장하지 않는다(worker/ids.ts): users.discord_id·staff·share_moderation은 서버 비밀키 HMAC('k1:…').
--   이미 원래 ID로 저장된 사용자는 로그인할 때와 예약 작업이 키로 옮긴다. users.discord_created_day는 Discord 계정을 만든 날(UTC 0시)로,
--   관리자 화면의 "새 계정" 표시에만 쓴다
-- - staff: 키마다 관리자·전술분석가 여부와 운영진이 적은 메모. 아직 로그인하지 않은 사람도 미리 넣을 수 있다
--   (로그인할 때 Discord가 본인임을 확인하므로, 남의 ID를 안다고 그 권한을 쓸 수는 없다). 둘 다 아니면 행을 지운다
-- - 전술분석가가 바뀌면 그 사람이 공유 중인 시즌을 다시 계산 대상으로 (0008과 같이 urgent는 켜지 않는다)
-- - 0008의 users.share_role(봇이 확인한 Discord 역할을 기억하던 칸)은 더 쓰지 않아 지운다

CREATE TABLE staff (
  discord_id TEXT PRIMARY KEY CHECK (length(discord_id) BETWEEN 5 AND 64),
  admin INTEGER NOT NULL DEFAULT 0 CHECK (admin IN (0, 1)),
  analyst INTEGER NOT NULL DEFAULT 0 CHECK (analyst IN (0, 1)),
  -- 운영진이 알아보려고 적는 역할·메모 (실명·Discord 이름 대신 역할을 적도록 안내한다)
  memo TEXT CHECK (memo IS NULL OR length(memo) <= 60),
  updated_at INTEGER NOT NULL,
  -- 마지막으로 고친 운영진 (users.id)
  updated_by TEXT
) WITHOUT ROWID;

CREATE TRIGGER staff_stats_insert AFTER INSERT ON staff
WHEN NEW.analyst = 1
BEGIN
  UPDATE season_stats SET dirty_gen = built_gen + 1
  WHERE dirty_gen = built_gen AND season_id IN (SELECT c.season_id FROM season_consents c JOIN users u ON u.id = c.user_id WHERE u.discord_id = NEW.discord_id);
END;

CREATE TRIGGER staff_stats_update AFTER UPDATE ON staff
WHEN OLD.analyst IS NOT NEW.analyst
BEGIN
  UPDATE season_stats SET dirty_gen = built_gen + 1
  WHERE dirty_gen = built_gen AND season_id IN (SELECT c.season_id FROM season_consents c JOIN users u ON u.id = c.user_id WHERE u.discord_id = NEW.discord_id);
END;

CREATE TRIGGER staff_stats_delete AFTER DELETE ON staff
WHEN OLD.analyst = 1
BEGIN
  UPDATE season_stats SET dirty_gen = built_gen + 1
  WHERE dirty_gen = built_gen AND season_id IN (SELECT c.season_id FROM season_consents c JOIN users u ON u.id = c.user_id WHERE u.discord_id = OLD.discord_id);
END;

DROP TRIGGER users_share_role_stats;
DROP INDEX users_share_role;
ALTER TABLE users DROP COLUMN share_role_recheck_at;
ALTER TABLE users DROP COLUMN share_role_checked_at;
ALTER TABLE users DROP COLUMN share_role;
ALTER TABLE users ADD COLUMN discord_created_day INTEGER;
