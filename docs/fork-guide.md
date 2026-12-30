# 포크 및 자체 수정 가이드 / Fork & Customization Guide

[한국어](#1-활용-방식-선택) · [English Guide](#fork--customization-guide-english)

---

## 1. 활용 방식 선택

기존 공식 웹 서버는 운영이 종료되었으며, 저장소에는 데스크톱 앱과 웹 서버(Cloudflare Workers + D1) 소스 코드가 모두 포함되어 있습니다. 포크 후 아래 두 가지 방식 중 하나를 선택해 구성하세요.

| 방식 | 구성 | 추천 대상 |
|---|---|---|
| **방식 A: 자체 서버 운영** | Cloudflare Workers + D1 + Discord OAuth 배포 | 웹 호스팅, 데스크톱·웹 계정 동기화, 공식 시즌 관리, 공유 통계까지 모두 쓰고 싶은 경우 (무료 플랜 가능) |
| **방식 B: 서버 없는 로컬 단독 사용** | 데스크톱 앱 또는 정적 웹 빌드만 사용 | 서버 없이 내 PC/브라우저에만 기록을 저장해 개인용으로 쓰고 싶은 경우 |

---

## 2. 방식 A: 자체 서버 운영 시 수정·확인 체크리스트

상세한 배포 명령어와 Cloudflare/Discord 설정 순서는 [`docs/deploy-web.md`](deploy-web.md)를 함께 참고하세요.

### 1) `wrangler.jsonc`

| 항목 | 현재 값 | 수정·확인 내용 |
|---|---|---|
| `name` | `"ba-combat"` | 첫 배포 전 원하는 Worker 이름으로 변경 가능 (배포 후 바꾸면 비밀값 재등록 필요) |
| `routes` | `[{ "pattern": "example.com", "custom_domain": true }]` | 본인 도메인으로 변경. 커스텀 도메인 없이 쓰려면 `routes`를 제거하고 `"workers_dev": true`로 변경 (단, 에지 WAF 규칙 대신 코드 내 속도 제한만 적용됨) |
| `d1_databases[0].database_id` | `"00000000-0000-0000-0000-000000000000"` | `npx wrangler d1 create ba-combat` 실행 결과 UUID 입력 (더미 값 상태에서는 원격 마이그레이션·배포 불가) |
| `vars.DISCORD_CLIENT_ID` | `""` | Discord Developer Portal에서 생성한 OAuth2 Application의 Client ID |
| `vars.OWNER_DISCORD_IDS` | `""` | 최고 관리자(주인)로 쓸 본인 Discord 사용자 ID (숫자 17~20자리, 여러 명은 쉼표 구분). 비어 있으면 `scripts/check-owner.mjs`가 배포를 중단함 |
| `ratelimits` *(선택)* | `namespace_id`: `"4101"`~`"4103"` | 계정 내 다른 Worker와 겹칠 때만 변경 |
| `vars.STATS_DAILY_READ_BUDGET` *(선택)* | `"2000000"` | 공유 통계 재집계 하루(UTC) D1 읽기 행 예산. 유료 플랜이면 상향 가능 (사이트 전체 하루 쓰기 상한은 D1 `write_caps` 테이블 `global` 행, 기본 `70000`) |

### 2) Cloudflare 비밀값 (코드에 적지 말고 `npx wrangler secret put`으로만 등록)

- **`DISCORD_CLIENT_SECRET`**: Discord OAuth2 Client Secret.
- **`DISCORD_ID_KEY`**: 아래 명령으로 생성한 43자 무작위 문자열.
  ```bash
  node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
  npx wrangler secret put DISCORD_ID_KEY
  ```
  - 서버는 Discord ID 원문을 DB에 저장하지 않고 이 키로 만든 HMAC 해시(`k1:...`)만 저장합니다.
  - **반드시 별도 비밀번호 관리자에 백업하세요.** 배포 후 변경하거나 분실하면 기존 사용자 계정이 새 계정으로 잡혀 기록이 이어지지 않습니다.
  - 미등록 시 배포 스크립트(`scripts/check-owner.mjs`)와 서버 로그인이 모두 차단됩니다.

### 3) Discord Developer Portal Redirect URI

- OAuth2 → **Redirects**에 `https://<내-도메인>/api/auth/callback`을 등록하세요.
- 데스크톱 앱의 기본 브라우저 로그인(RFC 8252 루프백 + PKCE, `/api/auth/app-login`)도 같은 콜백을 거치므로 이 주소 하나만 등록하면 웹·데스크톱 모두 동작합니다.

### 4) `src/shared/constants.ts`

- **`SITE_URL`**: 기본값 `'https://example.invalid'`를 본인 서버 주소(예: `'https://ba.example.com'`, 끝 슬래시 제외)로 변경하세요. `OFFICIAL_SEASONS_URL`, `PRIVACY_URL`, 데스크톱 앱 계정 동기화가 모두 이 값을 사용합니다.
- **`PROJECT_URL`**: 본인 포크 GitHub 저장소 URL로 변경하세요.
- **`COMMUNITY_URL`**: 커뮤니티 초대 링크(예: Discord)가 있으면 입력하세요. 비워 두면(`''`) 사이드바·설정·안내창에서 자동 숨김 처리되고 GitHub 링크만 표시됩니다.

### 5) 첫 배포 직후 초기 설정

1. `npm run deploy:web`으로 웹 빌드, D1 마이그레이션(`migrations/0001`~`0014`), Worker 배포를 실행합니다.
2. 위에서 등록한 주인 Discord 계정으로 로그인합니다.
3. 왼쪽 메뉴 **관리 → 시즌 관리**에서 진행 중인 전술대항전 시즌을 최소 1개 생성합니다. (등록된 시즌이 없으면 기록이 `"임시 기록"`에만 저장됩니다.)
4. 필요에 따라 **기본 별칭**과 **권한**(추가 관리자·전술분석가)을 등록합니다.

---

## 3. 방식 B: 서버 없이 로컬 단독으로 개조할 때 수정할 곳

### 1) 시즌 직접 생성·이름 변경 UI 열기

현재 앱은 서버 관리자가 내려주는 공식 시즌을 쓰는 구조라 서버가 없으면 모든 기록이 `"임시 기록"`(`SCRATCH_SEASON_NAME`) 하나에만 저장되며, 화면에는 새 시즌 추가·이름 변경 버튼이 없습니다.

다만 **로컬 시즌 조작 API는 이미 모든 계층에 구현·연결되어 있습니다**:
- 코어 로직: `src/core/service.ts` — `createSeason(name)`, `renameSeason(id, name)`, `deleteSeason(id)`
- 렌더러 브리지: `window.api.createSeason(name)`, `window.api.renameSeason(id, name)`, `window.api.deleteSeason(id)` (`src/preload/api.ts`, `src/main/index.ts`, `src/renderer/src/platform/electron.ts`, `src/renderer/src/platform/webApi.ts`)

개조 시 수정할 위치:
1. **`src/renderer/src/components/SeasonTabs.tsx`**: PC 상단 탭 막대(`SeasonTabs`)와 모바일 시트(`SeasonSheet`)에 `window.api.createSeason` / `window.api.renameSeason`을 호출하는 새 시즌 추가·이름 변경 버튼을 연결하고, 로컬 시즌(`kind === 'legacy'`)의 `"이전 기록"` 구분 라벨 및 `"공식 시즌으로 옮기기"` 버튼을 일반 시즌 탭처럼 정리하세요.
2. **`src/renderer/src/lib/store.tsx`**: 초기 공식 시즌 조회(`refreshOfficial`)를 생략하거나, 시즌이 하나도 없을 때 기본 시즌(예: `"시즌 1"`)을 자동 생성하도록 변경하세요.

### 2) 서버 전용 메뉴 숨기기 *(선택)*

- **`공유 통계` 화면**: `src/renderer/src/App.tsx` 네비게이션 항목, `src/renderer/src/pages/SharedStatsPage.tsx`, `src/renderer/src/pages/SharedPhone.tsx`
- **설정 내 동기화 영역**: `src/renderer/src/pages/SettingsPage.tsx`의 `계정과 동기화`, `상대 기록 동기화`(`src/renderer/src/components/VaultSettings.tsx`)

---

## 4. 공통 확인 사항 (데이터 미러, CSP, 패키징, 로컬 개발·테스트)

### 1) 학생 데이터 미러(`data` 브랜치) 및 GitHub Actions

- 기본 설정은 `NXYUI/BA-Plana-Report`의 `data` 브랜치(GitHub raw → jsDelivr)를 먼저 조회하고, 실패하면 `https://schaledb.com`에서 직접 받도록 폴백되므로 **수정하지 않아도 바로 동작합니다.**
- 본인 포크 저장소에서 자체 `data` 브랜치 미러를 운영하려면:
  1. 포크 저장소 **Actions** 탭에서 `.github/workflows/sync-students.yml`을 활성화하고 수동 실행(`Run workflow`)으로 `data` 브랜치를 먼저 생성하세요.
  2. 아래 세 파일의 `NXYUI/BA-Plana-Report`를 본인 `<계정>/<저장소>`로 변경하세요.
     - `src/shared/roster.ts` (`STUDENT_DATA_SOURCES`, `MIRROR_BASES`)
     - `src/shared/skills.ts` (`SKILL_DATA_SOURCES`)
     - `.github/scripts/sync-students.mjs` (`HEADERS['user-agent']`)

### 2) CSP 보안 헤더 (`csp.config.ts`)

- 웹 빌드의 `connect-src`는 `'self'`와 `WEB_CONNECT_SOURCES`(`raw.githubusercontent.com`, `cdn.jsdelivr.net`, `schaledb.com`)만 허용합니다.
- API 서버를 프론트엔드와 다른 도메인으로 분리하거나 외부 스토리지를 추가할 때는 `WEB_CONNECT_SOURCES`도 함께 수정하세요.

### 3) 데스크톱 앱 이름·식별자·호환 판 번호

- **앱 이름·빌드 식별자**:
  - `package.json` (`name`, `productName`, `author`)
  - `electron-builder.yml` (`appId`, `productName`, `artifactName`)
  - `src/shared/constants.ts` (`APP_DIR_NAME` — Windows `%APPDATA%\<APP_DIR_NAME>\BA-DATA` 경로 결정)
  - `web/privacy.html`
- **데이터 호환 판 번호**:
  - 동기화 레코드 구조를 바꿀 때는 `src/core/sync/model.ts`의 `SYNC_CLIENT_VERSION`(현재 `6`)을 올리고 `migrations/0015_...sql`처럼 증분 마이그레이션을 추가하세요.
  - 백업 ZIP 구조를 바꿀 때는 `src/core/backup.ts`의 `BACKUP_VERSION`(현재 `5`)을 올리세요.

### 4) 로컬 개발, 테스트 및 포터블 `.exe` 빌드

```bash
npm install
npm run typecheck
npm test
```

- SchaleDB 아이콘을 내려받아 초상화 인식 전체 회귀 테스트까지 실행하려면 먼저 `npm run test:prepare`를 실행한 뒤 `npm test`를 돌리세요.
- **포터블 `.exe` 빌드**:
  ```bash
  npm run dist
  ```
  - 코드 서명 인증서나 별도 비밀키 없이 `release/BA-Plana-Report-<버전>-portable.exe`와 `release/SHA256SUMS.txt`가 생성되며, 한글·영문 OCR 데이터도 자동으로 포함됩니다.
  - **자체 서버 연동 시 주의**: 빌드 전에 반드시 `src/shared/constants.ts`의 `SITE_URL`을 본인 서버 주소로 먼저 수정한 뒤 `npm run dist`를 실행하세요.
  - **빌드 후 패키징 검증 *(선택)***: `npx tsx scripts/check-packaged.mts`로 Electron 보안 퓨즈, IPC 실행, 내장 OCR 동작을 확인할 수 있습니다.
  - **macOS/Linux 환경 참고**: Windows PC에서 빌드하거나 GitHub Actions `windows-latest` 러너에서 `npm ci` 후 `npm run dist`를 실행하면 됩니다.
- **로컬 Worker + D1 개발 서버**(`npm run dev:cloud`, `npm run test:cloud`): 프로젝트 루트에 `.dev.vars`(깃 제외) 파일을 만들고 아래 내용을 넣으면 실제 Discord OAuth 없이 `http://127.0.0.1:8787/api/auth/dev-login?name=owner`로 가짜 로그인할 수 있습니다.
  ```ini
  DEV_LOGIN=1
  DEV_ADMIN=1
  DISCORD_ID_KEY=dev-only-dummy-key-at-least-32-chars-long-0000
  ```

---

## Fork & Customization Guide (English)

The original hosted server has been shut down, and the full source code for both the desktop app and the Cloudflare Workers + D1 backend is now public. Choose one of the two setups below after forking.

### 1. Choose Your Setup

| Option | Stack | Best For |
|---|---|---|
| **Option A: Self-Hosted Server** | Cloudflare Workers + D1 + Discord OAuth | Web hosting, cross-device desktop/web sync, official season management, and shared stats (works on the free tier) |
| **Option B: Local-Only / Offline** | Desktop app or static web build only | Personal use storing all records locally on your PC or browser without running a server |

---

### 2. Option A: Self-Hosted Server Checklist

For step-by-step deployment commands, see [`docs/deploy-web.md`](deploy-web.md) (Korean).

#### 1) `wrangler.jsonc`

| Field | Current Value | Action Required |
|---|---|---|
| `name` | `"ba-combat"` | Rename freely before the first deploy (renaming later requires re-adding secrets) |
| `routes` | `[{ "pattern": "example.com", "custom_domain": true }]` | Replace with your domain. Without a custom domain, remove `routes` and set `"workers_dev": true` (note: only in-app rate limiting applies without edge WAF rules) |
| `d1_databases[0].database_id` | `"00000000-0000-0000-0000-000000000000"` | Run `npx wrangler d1 create ba-combat` and paste the real UUID (remote migrations and deploys fail with the placeholder UUID) |
| `vars.DISCORD_CLIENT_ID` | `""` | Client ID from your Discord Developer Portal OAuth2 application |
| `vars.OWNER_DISCORD_IDS` | `""` | Comma-separated Discord user IDs (17–20 digits) granted owner/admin privileges. Leaving this empty causes `scripts/check-owner.mjs` to abort deployment |
| `ratelimits` *(optional)* | `namespace_id`: `"4101"`–`"4103"` | Change only if colliding with another Worker in your Cloudflare account |
| `vars.STATS_DAILY_READ_BUDGET` *(optional)* | `"2000000"` | Daily (UTC) D1 row-read budget for recomputing shared stats. Increase on paid plans (global daily write cap lives in D1 `write_caps`, row `name = 'global'`, default `70000`) |

#### 2) Cloudflare Secrets (never commit — register via `npx wrangler secret put`)

- **`DISCORD_CLIENT_SECRET`**: Your Discord OAuth2 Client Secret.
- **`DISCORD_ID_KEY`**: A 43-character random secret generated with:
  ```bash
  node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
  npx wrangler secret put DISCORD_ID_KEY
  ```
  - The server never stores raw Discord IDs; it only stores keyed HMAC hashes (`k1:...`).
  - **Back this key up securely.** Losing or rotating it breaks mapping to all existing user accounts.
  - Both `scripts/check-owner.mjs` and server sign-in refuse to run if it is missing.

#### 3) Discord Developer Portal Redirect URI

- Add `https://<your-domain>/api/auth/callback` under **OAuth2 → Redirects**.
- The desktop app's system-browser loopback + PKCE flow (`/api/auth/app-login`) reuses the same callback, so this single redirect covers both web and desktop.

#### 4) `src/shared/constants.ts`

- **`SITE_URL`**: Change `'https://example.invalid'` to your server origin (e.g., `'https://ba.example.com'`, no trailing slash). `OFFICIAL_SEASONS_URL`, `PRIVACY_URL`, and desktop sync all derive from this constant.
- **`PROJECT_URL`**: Change to your forked GitHub repository URL.
- **`COMMUNITY_URL`**: Optional invite URL (e.g., Discord). Leave empty (`''`) to hide it and show only the GitHub link.

#### 5) Initial Setup After First Deploy

1. Run `npm run deploy:web` to build the web bundle, apply D1 migrations (`0001`–`0014`), and deploy the Worker.
2. Sign in with an owner Discord account listed in `OWNER_DISCORD_IDS`.
3. Open **관리 → 시즌 관리** (Admin → Season Management) and create at least one active season; otherwise battles save into the fallback `"임시 기록"` scratch season.
4. Optionally configure default aliases (**기본 별칭**) and additional staff/analysts (**권한**).

---

### 3. Option B: Adapting for Local-Only / Offline Use

#### 1) Re-enable Local Season Creation & Renaming UI

Because seasons are currently managed server-side, running without a backend places all battles into a single `"임시 기록"` (`SCRATCH_SEASON_NAME`) scratch season and hides create/rename controls.

However, the **local season CRUD API is already implemented end-to-end**:
- Core service: `src/core/service.ts` — `createSeason(name)`, `renameSeason(id, name)`, `deleteSeason(id)`
- Renderer bridge: `window.api.createSeason(name)`, `window.api.renameSeason(id, name)`, `window.api.deleteSeason(id)` (`src/preload/api.ts`, `src/main/index.ts`, `src/renderer/src/platform/electron.ts`, `src/renderer/src/platform/webApi.ts`)

Places to edit:
1. **`src/renderer/src/components/SeasonTabs.tsx`**: Add create/rename controls wired to `window.api.createSeason` and `window.api.renameSeason` in both `SeasonTabs` (desktop) and `SeasonSheet` (mobile), and treat local seasons (`kind === 'legacy'`) as normal tabs instead of `"이전 기록"` / move-to-official.
2. **`src/renderer/src/lib/store.tsx`**: Skip or relax `refreshOfficial`, and optionally seed a default season (e.g., `"Season 1"`) when none exist.

#### 2) Hide Server-Only UI *(optional)*

- **Shared Stats**: navigation item in `src/renderer/src/App.tsx`, plus `src/renderer/src/pages/SharedStatsPage.tsx` and `src/renderer/src/pages/SharedPhone.tsx`.
- **Sync / Vault settings**: account sync and opponent vault sections in `src/renderer/src/pages/SettingsPage.tsx` and `src/renderer/src/components/VaultSettings.tsx`.

---

### 4. Shared Checklist (Data Mirror, CSP, Packaging, Local Dev & Tests)

#### 1) Student Data Mirror (`data` branch) & GitHub Actions

- By default, the app checks `NXYUI/BA-Plana-Report`'s `data` branch (GitHub raw → jsDelivr) and automatically falls back to `https://schaledb.com`, so **no change is required to start running.**
- To host your own `data` branch mirror in your fork:
  1. Enable `.github/workflows/sync-students.yml` under the **Actions** tab and trigger `Run workflow` once to create the `data` branch.
  2. Replace `NXYUI/BA-Plana-Report` with `<your-user>/<your-repo>` in:
     - `src/shared/roster.ts` (`STUDENT_DATA_SOURCES`, `MIRROR_BASES`)
     - `src/shared/skills.ts` (`SKILL_DATA_SOURCES`)
     - `.github/scripts/sync-students.mjs` (`HEADERS['user-agent']`)

#### 2) CSP Headers (`csp.config.ts`)

- Web builds restrict `connect-src` to `'self'` and `WEB_CONNECT_SOURCES` (`raw.githubusercontent.com`, `cdn.jsdelivr.net`, `schaledb.com`).
- If you host the API on a different origin or add external storage, update `WEB_CONNECT_SOURCES`.

#### 3) App Identity & Schema Compatibility Versions

- **Branding / build metadata**:
  - `package.json` (`name`, `productName`, `author`)
  - `electron-builder.yml` (`appId`, `productName`, `artifactName`)
  - `src/shared/constants.ts` (`APP_DIR_NAME` — controls `%APPDATA%\<APP_DIR_NAME>\BA-DATA` on Windows)
  - `web/privacy.html`
- **Compatibility versions**:
  - Bump `SYNC_CLIENT_VERSION` (currently `6`) in `src/core/sync/model.ts` and add incremental migrations (`migrations/0015_...sql`) whenever sync record semantics change.
  - Bump `BACKUP_VERSION` (currently `5`) in `src/core/backup.ts` whenever the backup ZIP format changes.

#### 4) Local Development, Testing & Portable `.exe` Build

```bash
npm install
npm run typecheck
npm test
```

- Run `npm run test:prepare` before `npm test` to fetch SchaleDB icons and enable full portrait-recognition regression tests.
- **Building the Windows Portable `.exe`**:
  ```bash
  npm run dist
  ```
  - No code-signing certificate or extra secrets are required. It outputs `release/BA-Plana-Report-<version>-portable.exe` and `release/SHA256SUMS.txt` with Korean/English OCR data bundled automatically.
  - **If connecting to your own server**, update `SITE_URL` in `src/shared/constants.ts` *before* running `npm run dist`.
  - **Post-build check *(optional)***: run `npx tsx scripts/check-packaged.mts` to verify Electron fuses, IPC startup, and bundled OCR.
  - **On macOS/Linux**: build on a Windows machine or in GitHub Actions on `windows-latest` (`npm ci` followed by `npm run dist`).
- For the **local Worker + D1 dev server** (`npm run dev:cloud`, `npm run test:cloud`), create a gitignored `.dev.vars` file in the repo root and sign in at `http://127.0.0.1:8787/api/auth/dev-login?name=owner`:
  ```ini
  DEV_LOGIN=1
  DEV_ADMIN=1
  DISCORD_ID_KEY=dev-only-dummy-key-at-least-32-chars-long-0000
  ```
