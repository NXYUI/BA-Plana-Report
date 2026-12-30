-- 데스크톱 앱 로그인을 기본 브라우저로 (2026-10-30, worker/auth.ts AppLogin, RFC 8252 루프백 + PKCE S256)
-- 1) 앱 흐름의 OAuth 상태에는 돌아갈 곳(루프백 포트)·challenge·앱의 state를 JSON으로 함께 둔다 (웹 흐름은 NULL). 콜백은 검증을 통과한 이 행에서만 돌아갈 곳을 얻는다
ALTER TABLE oauth_states ADD COLUMN app TEXT;

-- 2) 브라우저에서 Discord 확인을 마친 뒤 앱이 자기 세션으로 바꿔 갈 일회용 코드. 코드는 해시만, 2분. 쓰면(또는 만료되면) 지운다
CREATE TABLE app_login_codes (
  code_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  challenge TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX app_login_codes_expires ON app_login_codes(expires_at);
