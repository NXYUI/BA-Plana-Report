-- 상대 기록 금고 (2026-10-25, docs/opponent-vault.md): 기기 안에서 잠근 상대 기록을 기기 사이에 옮긴다.
-- 서버는 암호문과 감싼 열쇠만 갖는다. 기존 동기화(records)와 표·받기 순번을 나눠, 잠긴 기기가 금고 변경을 건너뛰지 않게 한다.

-- 로그인한 기기(브라우저). 기기 비밀(secret)의 해시로 같은 기기임을 확인한다 (목록에 보이는 id만으로 다른 기기인 척하지 못하게)
CREATE TABLE devices (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  secret_hash TEXT NOT NULL,
  -- 사용자가 붙인 이름 (기본은 "Chrome · Windows" 같은 일반 이름)
  name TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  last_seen INTEGER NOT NULL
);
CREATE INDEX devices_user ON devices(user_id);

-- 세션이 어느 기기인지 (기기 등록 때 한 번만 묶는다)
ALTER TABLE sessions ADD COLUMN device_id TEXT;
CREATE INDEX sessions_device ON sessions(device_id) WHERE device_id IS NOT NULL;

-- 사용자마다 금고 하나 (켜면 생기고 끄면 지운다)
CREATE TABLE vault_meta (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  -- 켤 때마다 새 무작위 값: 끄고 다시 켜면 옛 열쇠가 맞지 않는다
  vault_id TEXT NOT NULL,
  -- 지금 쓰는 열쇠 세대 (열쇠를 새로 만들 때마다 1씩)
  epoch INTEGER NOT NULL,
  -- 감싼 열쇠와 KDF 정보 (JSON, 서버는 모양만 검사)
  keys TEXT NOT NULL,
  -- SHA-256(HKDF(마스터, "verifier")): 메인 전용 작업 때 기기가 보낸 값과 맞춘다 (이 값으로는 풀 수 없다)
  verifier TEXT NOT NULL,
  main_device TEXT,
  -- 열쇠 새로 만드는 중인 세대 (없으면 NULL)
  staging_epoch INTEGER,
  staging_keys TEXT,
  staging_verifier TEXT,
  -- 금고 변경 순번 (세대 공통, 받기 커서)
  seq INTEGER NOT NULL DEFAULT 0,
  -- 지금 세대에 마지막으로 쓴 순번 (열쇠 바꾸기를 마칠 때 따라잡았는지 확인)
  base_seq INTEGER NOT NULL DEFAULT 0,
  -- 사용량: 행 수(삭제 표시 포함)와 암호문 바이트. 아래 트리거가 같은 트랜잭션에서 맞춘다
  items INTEGER NOT NULL DEFAULT 0,
  bytes INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);

-- 금고·기기의 하루(UTC) 쓰기 예산. 금고·계정과 따로 두어, 끄고 다시 켜거나 계정을 지웠다 같은 Discord로 다시 만들어도 그날 쓴 양이 남는다
-- (되풀이해 모두가 나눠 쓰는 D1 쓰기 한도를 다 쓰지 못하게). 열쇠는 Discord ID의 키 해시(users.discord_id)이고, 지난 날짜 줄은 예약 작업이 지운다.
-- 지우기는 세지 않는다: 지울 수 있는 행은 이미 예산을 쓰고 넣은 행이라, 예산이 바닥나도 끄기·기기 빼기·열쇠 바꾸기 마치기를 막지 않는다
CREATE TABLE vault_budget (
  key TEXT PRIMARY KEY,
  day INTEGER NOT NULL,
  writes INTEGER NOT NULL
);

-- 잠근 항목 (상대 하나, 전투 하나의 연결 상태). id는 HMAC이라 서버는 어느 상대·전투인지 모른다
CREATE TABLE vault_items (
  user_id TEXT NOT NULL REFERENCES vault_meta(user_id) ON DELETE CASCADE,
  epoch INTEGER NOT NULL,
  id TEXT NOT NULL,
  version INTEGER NOT NULL,
  seq INTEGER NOT NULL,
  deleted INTEGER NOT NULL DEFAULT 0,
  data TEXT,
  PRIMARY KEY (user_id, epoch, id)
) WITHOUT ROWID;
CREATE INDEX vault_items_seq ON vault_items(user_id, epoch, seq);

CREATE TRIGGER vault_items_insert AFTER INSERT ON vault_items BEGIN
  UPDATE vault_meta SET items = items + 1, bytes = bytes + length(CAST(coalesce(NEW.data, '') AS BLOB)) WHERE user_id = NEW.user_id;
END;
CREATE TRIGGER vault_items_update AFTER UPDATE ON vault_items BEGIN
  UPDATE vault_meta SET bytes = bytes + length(CAST(coalesce(NEW.data, '') AS BLOB)) - length(CAST(coalesce(OLD.data, '') AS BLOB)) WHERE user_id = NEW.user_id;
END;
CREATE TRIGGER vault_items_delete AFTER DELETE ON vault_items BEGIN
  UPDATE vault_meta SET items = items - 1, bytes = bytes - length(CAST(coalesce(OLD.data, '') AS BLOB)) WHERE user_id = OLD.user_id;
END;

-- 한도 (값은 src/core/vault/model.ts의 VAULT_LIMITS와 같아야 한다): 늘어나는 쪽으로 넘으면 트랜잭션 전체를 취소한다
CREATE TRIGGER vault_meta_usage BEFORE UPDATE ON vault_meta
WHEN (NEW.items > 15000 AND NEW.items > OLD.items) OR (NEW.bytes > 4194304 AND NEW.bytes > OLD.bytes)
BEGIN
  SELECT RAISE(ABORT, 'vault_usage');
END;
CREATE TRIGGER vault_budget_insert BEFORE INSERT ON vault_budget
WHEN NEW.writes > 6000
BEGIN
  SELECT RAISE(ABORT, 'vault_budget');
END;
CREATE TRIGGER vault_budget_update BEFORE UPDATE ON vault_budget
WHEN NEW.writes > 6000 AND NEW.writes > OLD.writes
BEGIN
  SELECT RAISE(ABORT, 'vault_budget');
END;
