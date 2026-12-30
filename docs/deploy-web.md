# 웹 버전 배포 (Cloudflare Workers + D1 + Discord 로그인)

웹 버전은 Cloudflare Workers 하나로 올라가요.

- **화면 파일**(`dist-web/`): 정적 자산으로 바로 나가요. 요청 수 한도에 들어가지 않아요.
- **`/api/…`**: 서버 코드(`worker/`)가 처리해요. Discord 로그인, 기록 동기화, 내 데이터 내려받기, 계정 삭제예요.
- **DB**: Cloudflare D1(`migrations/`). 텍스트 기록만 저장하고, 이미지는 저장하지 않아요.

로그인하지 않은 사용자는 서버에 아무것도 보내지 않고 브라우저에만 저장해요.

> **포크 후 자체 배포 안내:** 기존 공식 운영 서버는 종료되었습니다. 직접 띄우려면 먼저 `wrangler.jsonc`의 `routes`, `database_id`, `DISCORD_CLIENT_ID`, `OWNER_DISCORD_IDS`와 `src/shared/constants.ts`의 `SITE_URL`을 본인 환경 값으로 바꾼 뒤 아래 절차를 진행하세요. 전체 수정·확인 지점 요약(영문 포함)은 [포크 및 자체 수정 가이드](fork-guide.md)를 참고하세요.

모든 명령은 프로젝트 루트 폴더에서 실행해요.

---

## 처음 한 번

### 1. 웹 주소 정하기

본인이 사용할 도메인을 정해 `wrangler.jsonc`의 `routes`와 `src/shared/constants.ts`의 `SITE_URL`에 넣어요. **이 앱 전용** 도메인(또는 하위 도메인)으로 두는 것을 권장해요.

- 기본 Worker와 D1 이름(`ba-combat`)은 첫 배포 전에 원하는 이름으로 바꿔도 돼요. 이미 배포한 뒤 Worker 이름을 바꾸면 비밀값을 다시 넣어야 해요.

- 브라우저 저장소는 주소마다 따로예요. 나중에 주소를 바꾸면 로그인하지 않은 사용자의 기록이 안 보이게 돼요.
- 같은 주소에 다른 앱이나 남이 만든 스크립트를 올리지 않아요. 그 코드가 이 앱의 저장소를 읽을 수 있어요.

### 2. Discord 앱 만들기 (5분)

1. <https://discord.com/developers/applications> → **New Application** → 이름 `BA Plana Report` → 만들기
2. 왼쪽 **OAuth2** 메뉴
   - **Client ID**를 복사해요. 공개해도 되는 값이라 `wrangler.jsonc`의 `vars.DISCORD_CLIENT_ID`에 넣어요.
   - **Client Secret** → **Reset Secret** → 나온 값을 복사해 두세요. **비밀값이에요. 저장소나 파일에 적지 말고** 5단계에서 직접 넣어요.
   - **Redirects**에 `https://<내-도메인>/api/auth/callback` 추가 → **Save Changes**
3. 다른 설정(Bot 등)은 건드리지 않아도 돼요. 로그인 범위는 `identify`(사용자 ID와 이름)만 써요.

### 3. Cloudflare 로그인

```bash
npx wrangler login
```

브라우저가 열리면 Cloudflare 계정으로 로그인하고 **Allow**를 눌러요.

### 4. DB 만들기

```bash
npx wrangler d1 create ba-combat
```

출력에 나오는 `database_id`(비밀값이 아니에요)를 `wrangler.jsonc`의 `d1_databases[0].database_id`에 넣어요.

### 5. 첫 배포와 비밀값

`wrangler.jsonc`에 `routes`, `database_id`, `DISCORD_CLIENT_ID`, `OWNER_DISCORD_IDS`를 모두 채운 뒤에 배포해요.

```bash
npm run deploy:web
```

웹 빌드, DB 표 만들기(마이그레이션), 업로드를 한 번에 해요. 끝나면 Discord 비밀값을 넣어요.

```bash
npx wrangler secret put DISCORD_CLIENT_SECRET
```

입력하라고 나오면 2단계에서 복사한 Client Secret을 붙여 넣고 Enter를 눌러요. 화면에는 보이지 않아요.

**Discord ID 비밀키(`DISCORD_ID_KEY`)** 도 넣어요. 서버는 Discord ID를 원래 값으로 저장하지 않고 이 키로 바꾼 값(키 해시)만 저장해요(7단계). 없으면 로그인을 받지 않고, `npm run deploy:web`도 배포 전에 멈춰요.

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
npx wrangler secret put DISCORD_ID_KEY
```

첫 줄이 만든 값(43자)을 **비밀번호 관리자에 먼저 저장**한 뒤, 둘째 줄에 붙여 넣어요. 이 값은 다시 볼 수 없고 **바꾸지 않아요**. 잃어버리거나 바꾸면 모든 사람이 다음 로그인 때 새 계정으로 잡혀 기록과 이어지지 않아요.

### 6. 도메인 연결 확인

`wrangler.jsonc`의 `routes`에 주소가 들어 있어서, 배포할 때 Cloudflare가 DNS와 인증서를 자동으로 만들어요. 몇 분 뒤 `https://<내-도메인>`으로 열려요. `workers.dev` 주소와 미리보기 주소는 꺼 두었어요.

### 7. 관리자 (주인과 권한 목록)

공식 시즌·별칭 프리셋·공유 통계 관리는 관리자만 해요. 권한은 Discord 서버 역할이 아니라 **Discord ID**로 정해요(2026-10-19부터).

- **주인**: `wrangler.jsonc`의 `OWNER_DISCORD_IDS`에 본인 Discord ID를 넣어요(여러 명이면 쉼표). 주인은 언제나 관리자이고, 관리자를 넣고 뺄 수 있는 유일한 사람이에요. 화면에서는 뺄 수 없어요.
  - Discord 설정 → 고급 → **개발자 모드**를 켠 뒤, 내 프로필을 오른쪽 클릭 → **사용자 ID 복사**.
  - 비밀값은 아니지만 비어 있으면 주인이 없어서, 권한 목록이 비었을 때 아무도 관리 화면에 들어오지 못해요. **배포 전에 꼭 넣어요.**
- **관리자·전술분석가**: 사이트의 **관리 → 권한**에서 Discord ID로 추가해요. 아직 로그인한 적 없는 사람도 미리 넣을 수 있어요(로그인할 때 Discord가 본인임을 확인해요). 관리자는 전술분석가만 넣고 뺄 수 있어요.
  - 넣은 Discord ID는 서버가 바로 키 해시로 바꿔 저장해서, 목록에는 코드와 **역할·메모**만 보여요. 메모에는 실명이나 Discord 이름 대신 역할(예: 시즌 담당)을 적어 주세요.
- **Discord ID는 키 해시로만 저장해요**(2026-10-19부터). 로그인한 사람의 Discord ID를 `DISCORD_ID_KEY`로 바꾼 값과 Discord 계정을 만든 날짜만 남고, 관리 화면(공유 상한·기여자 보기)에는 이름·ID 대신 가명 코드(`#` + 10자)만 보여요.
  - 그 전에 가입한 사람은 다음 로그인 때, 또는 10분마다 도는 예약 작업이 100명씩 옮겨요. 배포하고 30분쯤 뒤 아래가 `0`이면 다 옮긴 거예요.
    ```bash
    npx wrangler d1 execute DB --remote --command "SELECT (SELECT count(*) FROM users WHERE discord_id GLOB '[0-9]*') + (SELECT count(*) FROM share_moderation WHERE discord_id GLOB '[0-9]*') AS raw_left"
    ```
  - 드물게 같은 사람의 원래 ID 계정과 키 계정이 둘 다 있으면(배포가 바뀌는 순간 로그인한 경우) 합치지 않고, 원래 ID 계정을 `dup:…`으로 떼어 내 공유를 꺼요. 그 사람이 계정을 지우면 함께 지워져요. 몇 개인지는 `SELECT count(*) FROM users WHERE discord_id LIKE 'dup:%'`로 봐요.
  - 키를 바꾸는 기능은 없어요. 키가 새어 나갔다면 옛 키 해시를 새 키 해시로 옮기는 마이그레이션을 먼저 만든 뒤 바꿔야 해요.
- 예전 방식(봇이 Discord 서버 역할을 확인)은 쓰지 않아요. `DISCORD_BOT_TOKEN` 비밀값은 지워도 되고(`npx wrangler secret delete DISCORD_BOT_TOKEN`), 봇도 서버에서 내보내도 돼요.
- `npm run deploy:web`으로 다시 배포한 뒤, 주인 계정으로 로그인하면 왼쪽 메뉴에 **관리**가 생겨요. 지금 진행 중인 시즌부터 만들어 주세요.
  - 날짜는 게임 서버 시간(UTC+9) 기준이고, 종료일도 포함이에요. 일정이 정해지지 않았으면 비워 둘 수 있어요(기간 미정).
  - 같은 서버(글로벌/일본) 안에서는 기간이 겹치면 만들어지지 않아요. 기간 미정 시즌은 겹침을 보지 않고, 기간이 맞는 시즌이 없을 때 진행 중으로 잡혀요.
  - **별칭 프리셋**: 학생마다 기본 별칭을 정하면 모든 사용자의 학생 찾기에 쓰여요(스크린샷 인식에는 쓰지 않아요). 사용자가 그 학생의 별칭을 고치면 그 사람에게는 고친 목록이 쓰여요. 저장하면 바로 반영되고 **다시 배포할 필요는 없어요.** 다른 사용자의 앱은 열 때나 10분 넘게 쉬었다 돌아올 때 새 목록을 받아요(서버 캐시 최대 1분).
  - 삭제는 없어요. 잘못 만든 시즌은 **보관**하면 기록이 없는 사용자에게는 더 이상 보이지 않아요.
  - 권한 목록에서 빼면 다음 요청부터 바로 막혀요(관리 작업마다 목록을 다시 읽어요).

---

## Cloudflare 대시보드 설정

**처음에는 바꿀 것이 없어요.** 대시보드 메뉴 이름과 위치는 자주 바뀌고 언어 설정에 따라 다르게 보이므로, 아래는 "무엇을"만 적어요.
배포한 뒤 바깥에서 확인하고(HTTP→HTTPS 이동, 보안 헤더, 끼워 넣은 스크립트가 없는지) 문제가 있을 때만 아래 항목을 조정해요.

| 항목 | 기본값 | 이 앱에서 |
|---|---|---|
| Rocket Loader (스크립트 지연 로드) | 꺼짐 | 켜면 앱이 깨지므로 꺼 둔 채로 |
| 이메일 주소 난독화 | 켜짐 | 이메일이 있는 페이지에만 동작해서 이 앱에는 영향 없음 |
| 항상 HTTPS 사용 | 도메인마다 다름 | 배포 뒤 확인. `http://`로 열었을 때 `https://`로 넘어가지 않으면 켠다 |
| 캐시 규칙 | 없음 | 이 하위 도메인용 규칙은 만들지 않는다 |
| 계정 2단계 인증 | — | Cloudflare·Discord·GitHub 모두 켜 두기를 권장 |

HSTS는 같은 도메인의 다른 서비스가 모두 HTTPS인지 확인한 뒤에만 켜요.

### (선택) 에지 속도 제한 규칙

서버 코드에도 속도 제한이 있어서 없어도 돼요. 사용자가 늘어 무료 요청 한도가 걱정되면 그때 추가해요.
대시보드의 보안(WAF) 메뉴에서 **속도 제한 규칙**을 하나 만들고, 조건은 "URI 경로가 `/api/`로 시작", 같은 IP에서 10초에 30번을 넘으면 10초 차단이에요.
`workers.dev` 주소는 꺼 두었기 때문에(`wrangler.jsonc`의 `workers_dev: false`) 이 규칙을 우회할 길은 없어요.

## 배포 뒤 확인

```bash
curl -sI https://<내-도메인>/ | grep -i -E "content-security-policy|x-content-type|referrer|cross-origin"
```

```bash
curl -s -i https://<내-도메인>/api/me | head -12
```

- 첫째: 화면에 CSP(`frame-ancestors 'none'` 포함), `nosniff`, `no-referrer`, `same-origin`이 붙어 있어야 해요.
- 둘째: `401`과 `{"error":"signed_out"…}`, `Cache-Control: no-store`가 나오면 서버가 동작하는 거예요.
- 사이트에서 **설정 → 계정과 동기화 → Discord로 로그인** → 기록 하나 저장 → 다른 브라우저(또는 시크릿 창)에서 로그인해서 그 기록이 보이는지 봐요.

## 업데이트할 때

```bash
npm run deploy:web
```

새 DB 마이그레이션이 있으면 같이 적용돼요. 문제가 생기면 Cloudflare 대시보드 → Workers & Pages → `ba-combat` → **Deployments**에서 이전 버전으로 되돌릴 수 있어요. DB는 되돌아가지 않으니 마이그레이션이 든 업데이트는 신중히 해요.

- 마이그레이션은 파일마다 따로 적용돼요(0003 공유 통계 → 0004 시즌 기간 미정 → 0005 별칭 프리셋 → 0006 통계 재계산 예산 → 0007 예산 초과 시즌 미루기·보관 시각). 중간에 실패하면 그 파일만 되돌아가고, 다시 배포하면 남은 것부터 이어서 적용해요.
- 동기화 레코드의 뜻이 바뀌는 배포에서는 `src/core/sync/model.ts`의 `SYNC_CLIENT_VERSION`을 올려요. 서버는 판이 정확히 같은 앱만 받기·보내기를 허락해요. 배포 전에 열어 둔 탭은 "새로고침해 주세요"가 뜨고(모르는 필드를 버린 채 받아 두거나 덮어 지우지 않게), 새로고침한 앱은 처음 한 번 기록을 처음부터 다시 받아 맞춰요. 데스크톱 앱도 같은 판 번호로 동기화하므로, 판을 올리면 옛 exe는 "새 버전의 앱을 내려받아 주세요"를 띄우고 동기화를 멈춰요(기록은 PC에 그대로). 판을 올리는 배포는 새 exe 릴리스와 함께 하세요.
- **되돌리기 주의:** `SYNC_CLIENT_VERSION`을 올린 배포보다 앞선 Worker로 되돌리면, 서버가 새 필드(예: 판 3의 전투 시각·보유 학생)를 모른 채 받아 지울 수 있어요. 되돌려야 하면 같은 판 번호를 가진 배포로만 되돌려요. 지금 판은 6이에요(0.8.0 기준).
- 공유 통계는 예약 작업(`wrangler.jsonc`의 `triggers.crons`, 10분마다)이 바뀐 시즌만 다시 계산해요. 대시보드의 Worker → **Settings → Triggers**에서 보이고, 실행 기록은 Logs에서 볼 수 있어요.
  - 재계산은 시즌의 공유 전투를 전부 다시 읽어요(전투 1건당 약 46행). 그래서 하루(UTC) 읽기 예산 `STATS_DAILY_READ_BUDGET`(기본 200만 행, `wrangler.jsonc` vars) 안에서만 하고, 기록이 많은 시즌은 간격을 늘려요(직전 비용 ÷ 시즌 몫 × 하루, 최소 10분).
  - 오늘 예산에 못 드는 시즌은 다음 UTC 날까지 미뤄요(그날은 다시 세지도 않아요). 비용 추정은 상한이 아니라서, 예산을 무료 한도(500만)보다 넉넉히 낮게 둬요.
  - 시즌이 보관되거나 종료일에서 3일이 지나면 통계를 고정해요(마지막 한 번 계산 뒤로는 새 기록으로 다시 계산하지 않음). 보관 시각은 `archived_at`에 따로 남아 이름을 고쳐도 바뀌지 않아요. 공유를 끄거나 공유한 전투를 지우면 고정된 시즌도 다시 계산하고, 그때까지 공개 응답은 결과를 가려요.
  - 유료 플랜으로 올리면 `STATS_DAILY_READ_BUDGET`을 늘려도 돼요(포함량 월 250억 행).

## 무료 플랜 한도 (2026년 10월 기준)

| 항목 | 한도 | 이 앱에서 |
|---|---|---|
| Workers 요청 | 하루 10만 | `/api`만 셈. 동기화 한 번에 2~4번 |
| D1 쓰기 | 하루 10만 행 | 기록 한 건 저장에 약 3행. 사용자 한 명은 하루 레코드 3,000건까지 (넘으면 다음 날 이어서) |
| D1 읽기 | 하루 500만 행 | 받기 한 번에 바뀐 행만. 공유 통계 재계산은 하루 200만 행 예산 안에서만 (공유 전투 1건당 약 46행) |
| D1 저장 | 5GB (DB 하나 500MB) | 사용자당 최대 5MB 텍스트 |

넘으면 그날(UTC 자정까지) 동기화만 실패하고, 앱은 브라우저 저장으로 계속 돌아가요. 사용자가 늘면 Workers 유료 플랜(월 5달러부터)으로 올리면 돼요.

## 로컬에서 확인 (개발)

`.dev.vars`(깃 제외)에 `DEV_LOGIN=1`을 두면 `localhost`에서만 개발용 로그인을 쓸 수 있어요. `DEV_ADMIN=1`도 두면 이름이 `owner`로 시작하는 개발용 계정은 주인, `admin`으로 시작하는 계정은 관리자가 돼요(권한 목록 없이).

```bash
npm run test:cloud
```

웹을 빌드하고 로컬 DB를 준비한 뒤, 로컬 서버를 띄워 Chrome 두 개로 로그인·동기화·계정 전환·삭제·관리자 화면·공유 통계·별칭 프리셋을 점검하고 서버를 꺼요.
예약 작업은 로컬 서버를 `--test-scheduled`로 띄워 `/__scheduled`로 바로 돌려요.

```bash
npm run dev:cloud
```

직접 만져 볼 때는 이걸로 `http://127.0.0.1:8787`을 열고, `http://127.0.0.1:8787/api/auth/dev-login?name=me`로 로그인해요.
(`wrangler.jsonc`에 실제 도메인이 들어 있어서, 로컬 서버는 `--host 127.0.0.1:8787`로 띄워야 서버 코드가 요청을 로컬 주소로 받아요. 그래야 개발용 로그인이 열려요.)

## 구성 메모

| 파일 | 역할 |
|---|---|
| `wrangler.jsonc` | Worker 이름, 정적 자산, D1, 속도 제한, 도메인 |
| `worker/` | `/api` 서버 (로그인, 세션, 동기화, 내려받기, 삭제, 공식 시즌·관리자 확인, 공유 통계·예약 작업, 별칭 프리셋) |
| `migrations/` | D1 표 |
| `src/core/sync/` | 동기화 규칙 (서버·브라우저 공통) |
| `vite.web.config.ts`, `csp.config.ts` | 웹 빌드, CSP, `_headers` |
| `web/sw.js`, `web/privacy.html` | 이미지 서비스 워커, 개인정보 안내 |
| `scripts/e2e-web.mts`, `scripts/e2e-cloud.mts` | 브라우저 점검 |
