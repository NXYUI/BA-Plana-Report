-- 공식 시즌: 서버에 하나만 두고 관리자(Discord 서버의 특정 역할)만 만들고 고친다.
-- 전술대항전은 기간이 정해진 시즌이라, 모든 사용자가 같은 목록을 쓴다.
-- 날짜는 게임 서버 시간(UTC+9) 기준 YYYY-MM-DD이고 시작일·종료일 모두 포함한다.
-- 삭제하지 않고 보관(archived)만 한다: 기록이 이 ID를 계속 가리키기 때문

CREATE TABLE official_seasons (
  id TEXT PRIMARY KEY,
  region TEXT NOT NULL CHECK (region IN ('global', 'jp')),
  name TEXT NOT NULL,
  starts_on TEXT NOT NULL,
  ends_on TEXT NOT NULL,
  archived INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  -- 마지막으로 고친 관리자 (users.id). 계정이 지워져도 시즌은 남는다
  updated_by TEXT
);
CREATE INDEX official_seasons_region ON official_seasons(region, starts_on);

-- 공개 목록의 판 번호 (바뀔 때마다 오른다. 앱은 이 값으로 다시 받을지 정한다)
CREATE TABLE app_meta (
  key TEXT PRIMARY KEY,
  value INTEGER NOT NULL
);
INSERT INTO app_meta (key, value) VALUES ('seasons_version', 0);

-- 관리자 확인 결과를 세션에 잠깐 둔다 (화면 표시용. 관리자 작업은 할 때마다 다시 확인한다)
ALTER TABLE sessions ADD COLUMN is_admin INTEGER NOT NULL DEFAULT 0;
ALTER TABLE sessions ADD COLUMN admin_checked_at INTEGER NOT NULL DEFAULT 0;
