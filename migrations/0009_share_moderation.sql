-- 관리자가 테러(조작한 기록)를 공유 통계에서 뺀다. 기록 자체는 서버·본인 기기에 그대로 두고 집계에서만 제외한다(되돌릴 수 있다).
-- - records.written_at: 서버가 그 기록의 변경을 마지막으로 받아들인 시각(새로 올리기·고치기·지우기·시즌 옮기기). 앱이 보내는 값이 아니라
--   조작할 수 없다. 이 기능 전에 올라온 뒤 고치지 않은 기록은 NULL ("이전"으로 본다)
-- - share_moderation: 사람 단위 조치 (그 사람의 기록 모두 빼기, 어느 시각 이후에 올라오거나 고친 기록 빼기).
--   계정을 지웠다 같은 Discord 계정으로 다시 만들어도 이어지도록 users가 아니라 Discord ID에 묶는다 (privacy.html에 적었다)
-- - excluded_records: 골라서 뺀 기록 (그 기록에만. 같은 내용을 새 기록으로 다시 올리면 걸리지 않으므로 지속적인 차단은 사람 단위 조치로)
-- 바뀌면 그 사람이 공유 중인 시즌(골라서 뺀 기록은 그 기록의 시즌)을 다시 계산 대상으로 표시하고 공개 결과를 가린다(urgent).
-- 되돌리기도 같은 처리다. urgent로 다시 계산하면 고정된 시즌도 지금의 기록·상한으로 계산된다

ALTER TABLE records ADD COLUMN written_at INTEGER;

CREATE TABLE share_moderation (
  discord_id TEXT PRIMARY KEY,
  exclude_all INTEGER NOT NULL DEFAULT 0 CHECK (exclude_all IN (0, 1)),
  -- 이 시각(ms) 이후에 올라오거나 고친 기록을 뺀다. NULL이면 이 규칙 없음
  exclude_after INTEGER CHECK (exclude_after IS NULL OR typeof(exclude_after) = 'integer'),
  updated_at INTEGER NOT NULL,
  -- 마지막으로 고친 관리자 (users.id)
  updated_by TEXT
) WITHOUT ROWID;

CREATE TABLE excluded_records (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  -- records.id (전투)
  record_id TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  updated_by TEXT,
  PRIMARY KEY (user_id, record_id)
) WITHOUT ROWID;

CREATE TRIGGER share_moderation_stats_insert AFTER INSERT ON share_moderation
BEGIN
  UPDATE season_stats SET dirty_gen = built_gen + 1
  WHERE dirty_gen = built_gen AND season_id IN (SELECT c.season_id FROM season_consents c JOIN users u ON u.id = c.user_id WHERE u.discord_id = NEW.discord_id);
  UPDATE season_stats SET urgent = 1
  WHERE urgent = 0 AND season_id IN (SELECT c.season_id FROM season_consents c JOIN users u ON u.id = c.user_id WHERE u.discord_id = NEW.discord_id);
END;

CREATE TRIGGER share_moderation_stats_update AFTER UPDATE ON share_moderation
WHEN OLD.exclude_all IS NOT NEW.exclude_all OR OLD.exclude_after IS NOT NEW.exclude_after
BEGIN
  UPDATE season_stats SET dirty_gen = built_gen + 1
  WHERE dirty_gen = built_gen AND season_id IN (SELECT c.season_id FROM season_consents c JOIN users u ON u.id = c.user_id WHERE u.discord_id = NEW.discord_id);
  UPDATE season_stats SET urgent = 1
  WHERE urgent = 0 AND season_id IN (SELECT c.season_id FROM season_consents c JOIN users u ON u.id = c.user_id WHERE u.discord_id = NEW.discord_id);
END;

CREATE TRIGGER share_moderation_stats_delete AFTER DELETE ON share_moderation
BEGIN
  UPDATE season_stats SET dirty_gen = built_gen + 1
  WHERE dirty_gen = built_gen AND season_id IN (SELECT c.season_id FROM season_consents c JOIN users u ON u.id = c.user_id WHERE u.discord_id = OLD.discord_id);
  UPDATE season_stats SET urgent = 1
  WHERE urgent = 0 AND season_id IN (SELECT c.season_id FROM season_consents c JOIN users u ON u.id = c.user_id WHERE u.discord_id = OLD.discord_id);
END;

CREATE TRIGGER excluded_records_stats_insert AFTER INSERT ON excluded_records
BEGIN
  UPDATE season_stats SET dirty_gen = built_gen + 1
  WHERE dirty_gen = built_gen AND season_id IN (
    SELECT r.parent FROM records r JOIN season_consents c ON c.user_id = r.user_id AND c.season_id = r.parent
    WHERE r.user_id = NEW.user_id AND r.kind = 'battle' AND r.id = NEW.record_id);
  UPDATE season_stats SET urgent = 1
  WHERE urgent = 0 AND season_id IN (
    SELECT r.parent FROM records r JOIN season_consents c ON c.user_id = r.user_id AND c.season_id = r.parent
    WHERE r.user_id = NEW.user_id AND r.kind = 'battle' AND r.id = NEW.record_id);
END;

CREATE TRIGGER excluded_records_stats_delete AFTER DELETE ON excluded_records
BEGIN
  UPDATE season_stats SET dirty_gen = built_gen + 1
  WHERE dirty_gen = built_gen AND season_id IN (
    SELECT r.parent FROM records r JOIN season_consents c ON c.user_id = r.user_id AND c.season_id = r.parent
    WHERE r.user_id = OLD.user_id AND r.kind = 'battle' AND r.id = OLD.record_id);
  UPDATE season_stats SET urgent = 1
  WHERE urgent = 0 AND season_id IN (
    SELECT r.parent FROM records r JOIN season_consents c ON c.user_id = r.user_id AND c.season_id = r.parent
    WHERE r.user_id = OLD.user_id AND r.kind = 'battle' AND r.id = OLD.record_id);
END;
