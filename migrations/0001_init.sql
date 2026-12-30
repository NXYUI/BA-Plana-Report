-- BA Combat 동기화 서버 (Cloudflare D1)
-- 텍스트 기록만 저장한다. 이미지는 저장하지 않는다.
-- 쓰기 횟수(무료 한도)를 아끼려고 변경 로그 표 없이 records 행에 순번(seq)·버전(version)·삭제 표시를 둔다.

-- 사용자: Discord 사용자 ID와 화면에 보일 이름만. 이메일·토큰은 저장하지 않는다
CREATE TABLE users (
  id TEXT PRIMARY KEY,
  discord_id TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  -- 이 사용자의 마지막 변경 순번 (받기 커서)
  seq INTEGER NOT NULL DEFAULT 0,
  -- 저장 한도 확인용 사용량 (아래 트리거가 records와 같은 트랜잭션에서 맞춘다)
  battles INTEGER NOT NULL DEFAULT 0,
  seasons INTEGER NOT NULL DEFAULT 0,
  aliases INTEGER NOT NULL DEFAULT 0,
  -- 저장한 텍스트의 UTF-8 바이트
  bytes INTEGER NOT NULL DEFAULT 0,
  -- 삭제 표시까지 포함한 전체 행 수 (만들고 지우기를 반복해 행만 쌓이는 것을 막는다)
  rows INTEGER NOT NULL DEFAULT 0,
  -- 하루 쓰기 예산 (UTC 날짜 번호와 그날 쓴 레코드 수). 같은 기록을 계속 바꿔 공유 쓰기 한도를 다 쓰는 것을 막는다
  write_day INTEGER NOT NULL DEFAULT 0,
  writes_today INTEGER NOT NULL DEFAULT 0
);

-- 로그인 세션: 쿠키 토큰의 해시만 저장한다
CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  csrf TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX sessions_user ON sessions(user_id);

-- Discord 로그인 중간 상태 (10분)
CREATE TABLE oauth_states (
  state_hash TEXT PRIMARY KEY,
  nonce_hash TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
-- 만료된 것을 지울 때 전체를 훑지 않게
CREATE INDEX oauth_states_expires ON oauth_states(expires_at);

-- 동기화 레코드: 시즌, 전투, 별칭, 설정
CREATE TABLE records (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  id TEXT NOT NULL,
  version INTEGER NOT NULL,
  seq INTEGER NOT NULL,
  deleted INTEGER NOT NULL DEFAULT 0,
  data TEXT,
  -- 전투가 속한 시즌 (시즌 삭제 때 함께 지움)
  parent TEXT,
  PRIMARY KEY (user_id, kind, id)
) WITHOUT ROWID;
CREATE INDEX records_seq ON records(user_id, seq);
CREATE INDEX records_parent ON records(user_id, parent) WHERE parent IS NOT NULL;

-- 사용량은 records가 바뀔 때 같은 트랜잭션에서 맞춘다 (동시 요청이 겹쳐도 어긋나지 않게)
CREATE TRIGGER records_usage_insert AFTER INSERT ON records BEGIN
  UPDATE users SET
    battles = battles + (NEW.kind = 'battle' AND NEW.deleted = 0),
    seasons = seasons + (NEW.kind = 'season' AND NEW.deleted = 0),
    aliases = aliases + (NEW.kind = 'alias' AND NEW.deleted = 0),
    bytes = bytes + length(CAST(coalesce(NEW.data, '') AS BLOB)),
    rows = rows + 1
  WHERE id = NEW.user_id;
END;

CREATE TRIGGER records_usage_update AFTER UPDATE ON records BEGIN
  UPDATE users SET
    battles = battles + (NEW.kind = 'battle' AND NEW.deleted = 0) - (OLD.kind = 'battle' AND OLD.deleted = 0),
    seasons = seasons + (NEW.kind = 'season' AND NEW.deleted = 0) - (OLD.kind = 'season' AND OLD.deleted = 0),
    aliases = aliases + (NEW.kind = 'alias' AND NEW.deleted = 0) - (OLD.kind = 'alias' AND OLD.deleted = 0),
    bytes = bytes + length(CAST(coalesce(NEW.data, '') AS BLOB)) - length(CAST(coalesce(OLD.data, '') AS BLOB))
  WHERE id = NEW.user_id;
END;

CREATE TRIGGER records_usage_delete AFTER DELETE ON records BEGIN
  UPDATE users SET
    battles = battles - (OLD.kind = 'battle' AND OLD.deleted = 0),
    seasons = seasons - (OLD.kind = 'season' AND OLD.deleted = 0),
    aliases = aliases - (OLD.kind = 'alias' AND OLD.deleted = 0),
    bytes = bytes - length(CAST(coalesce(OLD.data, '') AS BLOB)),
    rows = rows - 1
  WHERE id = OLD.user_id;
END;

-- 저장 한도: 늘어나는 쪽으로 넘으면 그 트랜잭션 전체를 취소한다 (서버가 먼저 확인하지만, 동시 요청이 겹쳐도 넘지 않게).
-- 값은 src/core/sync/model.ts의 SYNC_LIMITS와 같아야 한다 (tests/d1-repo.test.ts가 확인)
CREATE TRIGGER users_limits BEFORE UPDATE ON users
WHEN (NEW.battles > 5000 AND NEW.battles > OLD.battles)
  OR (NEW.seasons > 100 AND NEW.seasons > OLD.seasons)
  OR (NEW.aliases > 3000 AND NEW.aliases > OLD.aliases)
  OR (NEW.bytes > 5242880 AND NEW.bytes > OLD.bytes)
  OR (NEW.rows > 20000 AND NEW.rows > OLD.rows)
BEGIN
  SELECT RAISE(ABORT, 'usage_limit');
END;

-- 하루 쓰기 예산 (값은 SYNC_LIMITS.dailyWrites와 같아야 한다)
CREATE TRIGGER users_write_budget BEFORE UPDATE ON users
WHEN NEW.writes_today > 3000 AND NEW.writes_today > OLD.writes_today
BEGIN
  SELECT RAISE(ABORT, 'write_budget');
END;
