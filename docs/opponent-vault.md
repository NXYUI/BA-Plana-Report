# 상대 기록 금고 (암호화 동기화)

상대 기록(상대 이름·메모, 전투↔상대 연결, 익명이라 뺀 전투)을 기기 사이에 옮긴다. 서버에는 기기 안에서 잠근 암호문만 둔다. 서버에 저장된 사본만으로는 운영자도 읽을 수 없다. 다만 운영자가 내려보내는 웹 코드의 변조까지 막는 보장은 아니다.

## 범위

- 웹 버전과 데스크톱 앱(2026-10-30부터, 같은 렌더러 코드 platform/vault.ts). 앱의 열쇠·금고 상태는 앱 프로필의 IndexedDB에 데이터 폴더마다 따로 둔다.
- 처음에는 꺼져 있다. 사용자가 켜야 올라간다.
- 메모도 올라간다(암호화).
- 메인 기기, 로그인한 기기 목록, 복구 코드, 열쇠 새로 만들기가 있다.

## 서버 (migrations/0012_vault.sql, worker/vault.ts)

기존 `records`·`/api/sync`와 분리한다. 받기 커서도 따로 둔다. 잠긴 기기가 vault 변경을 건너뛰고 커서만 넘기는 일이 없게 하려는 것이다.

### 표

- **devices:** id, user_id, secret_hash, name, created_at, last_seen.
  - 기기 비밀(secret)은 등록할 때 한 번만 돌려준다. 공개된 id만으로 다른 기기인 척하지 못하게 하려는 것이다.
- **sessions.device_id:** 기기 등록 때 한 번만 묶는다. 이미 묶였으면 바꿀 수 없다.
- **vault_meta:** 사용자마다 하나. 켤 때 생기고 끌 때 지운다.
  - vault_id: 켤 때마다 새 무작위 값.
  - epoch: 지금 열쇠 세대.
  - keys: 감싼 열쇠와 KDF 정보 JSON.
  - verifier: SHA-256(HKDF(마스터, "verifier")).
  - main_device.
  - staging_epoch, staging_keys, staging_verifier: 열쇠 새로 만드는 중일 때.
  - seq: 변경 순번.
  - base_seq: 지금 세대의 마지막 변경 순번.
  - items, bytes, write_day, writes_today: 사용량과 하루 쓰기.
- **vault_items:** (user_id, epoch, id) 기본 키, version, seq, deleted, data(암호문).
  - id = HMAC(idKey, 논리 키)의 hex. 서버는 어느 전투·상대인지 모른다.

### API

모두 로그인과 CSRF가 필요하다.

- `POST /api/devices/register {name, deviceId?, secret?}`: 이 세션을 기기에 묶는다. 처음이면 새 기기와 secret을 만든다.
- `GET /api/devices`, `PATCH /api/devices/:id {name}`, `DELETE /api/devices/:id`
  - 빼면 그 기기의 세션을 모두 지운다.
  - 이미 받은 평문은 지울 수 없다. 그래서 열쇠 새로 만들기를 권한다.
- `GET /api/vault`: 꺼짐, 또는 {vaultId, epoch, keys, mainDevice, staging}.
- `POST /api/vault/setup {vaultId, keys, verifier}`: 꺼져 있을 때만. 이 기기가 메인이 된다.
- `GET /api/vault/pull?epoch&since&upto`, `POST /api/vault/push {epoch, changes}`
  - 레코드마다 기준 버전이 맞을 때만 쓴다(낙관적 동시성).
  - 같은 암호문을 다시 보내면 ok. 지운 id는 gone.
  - epoch가 다르면 409.
  - staging epoch에는 메인만 쓴다.
- 메인 전용. 세션의 device_id가 main_device와 같고, proof의 SHA-256이 verifier와 같아야 한다(상수시간 비교, 본문 로그 금지).
  - `PUT /api/vault/keys`: 새 비밀번호, 복구 코드 새로 만들기.
  - `DELETE /api/vault`: 끄기.
  - `POST /api/vault/rekey/start|finish|cancel`
- `POST /api/vault/main {proof}`: 잠금을 푼 기기가 메인을 넘겨받는다. 비밀번호나 복구 코드로 마스터를 푼 뒤 증명한다.

메인은 서버가 관리하는 역할이다. 다만 마스터를 가진 기기는 누구나 증명할 수 있으므로, 보안 경계는 비밀번호와 마스터다. 메인은 실수로 지우거나 바꾸는 것을 막는 장치다.

### 열쇠 새로 만들기

1. **start:** staging을 준비한다.
2. **업로드:** 새 epoch로 여러 요청에 나눠 올린다. 하루 한도에 걸리면 다음 날 이어서 한다.
3. **finish(baseSeq):** 같은 트랜잭션에서 `base_seq = baseSeq`인지 확인한다.
   - 맞으면 epoch, keys, verifier를 바꾸고 옛 세대 행을 물리 삭제한다.
   - 틀리면 409다. 메인이 옛 세대를 따라잡아 다시 올린 뒤 재시도한다.
4. staging 중에 비밀번호를 바꾸거나 메인을 바꾸면 staging을 취소한다.
5. 열쇠를 새로 만들 때는 비밀번호를 다시 정하고(같아도 된다) 새 복구 코드를 받는다.

### 한도

- vault 전용 하루 쓰기는 사용자당 6000이다.
- 항목은 15000(staging 동안 두 세대), 바이트는 4MB, 레코드 하나는 암호문 기준 8KB다.

## 암호화 (src/core/vault/crypto.ts, WebCrypto)

- **마스터:** 32B 무작위. HKDF-SHA256(마스터, salt = vaultId)로 다음을 만든다.
  - "enc" → AES-256-GCM 열쇠
  - "id" → HMAC 열쇠
  - "verifier" → 32B
- **항목:** AES-256-GCM. IV는 무작위 96비트, 태그는 128비트다.
  - AAD = `ba-vault/1|userId|vaultId|epoch|itemId`
  - data = base64url(IV‖암호문‖태그)
- **비밀번호:** NFC 정규화 → PBKDF2-SHA256 60만 회(keys에 회수를 적어 나중에 올릴 수 있다) → KEK → 마스터를 AES-GCM으로 감싼다.
  - 12자 이상, 흔한 비밀번호 차단, 문장형 권장, 붙여넣기 허용.
  - 비밀번호 확인은 해시 대조가 아니라 풀기 성공 여부로 한다.
- **복구 코드:** 16B 무작위를 base32 4자씩 묶어 보여 준다. HKDF로 KEK를 만들어 마스터를 감싼다.
- **보관:** 마스터 원문을 vault 전용 IndexedDB(`ba-plana-report-vault`)에 둔다. 모든 기기가 같은 방식이다.

## 기기 쪽 동기화 (src/core/vault/engine.ts)

- **논리 키:** 상대는 `o:<상대 ID>`, 연결 상태는 `l:<전투 ID>`.
  - 연결 상태는 {b, to: 상대 ID | "excluded" | null}이고 지우지 않는다. 풀면 null로 남긴다.
- **shadow:** 논리 키 → {v, h}. h는 평문 해시(비교용 FNV)다. 그래서 epoch가 바뀌어도 해시 비교가 그대로 된다.
- **규칙:** 지금 동기화와 같다.
  - 삭제 우선.
  - 로컬이 안 바뀌었으면 서버 값.
  - 양쪽이 바뀌었으면 로컬 유지(나중에 올린 쪽이 남는다).
  - 병합 모드(첫 잠금 해제, 복원, 같은 계정 덮어쓰기)는 서버 우선이고 지우지 않는다.
  - rebase 모드(epoch 바뀜)는 버전 없이 해시로만 비교한다. 새 세대에 없는 키는 서버에서 지운 것으로 본다.
- **outbox:** 보낼 암호문을 먼저 저장한다. 재시도 때 같은 암호문을 보내 서버의 "같은 내용 ok"를 쓴다. ACK에는 보낸 값의 해시를 기록한다.
- **parked:** 아직 이 기기에 없는 전투·상대를 가리키는 연결은 맡아 둔다. 영속화한 뒤 커서를 넘긴다. 로컬 값으로 취급한다.
- **복호화 실패:** 건너뛰지 않고 vault 동기화를 멈춘다(오류 표시).
- **순서:** 기본 동기화(runSync) 뒤에 돈다. 잠겨 있으면 vault만 쉰다.

## 수명주기 (src/renderer/src/platform/vault.ts, cloud.ts)

| 동작 | vault 처리 |
|---|---|
| 같은 계정 서버 기록으로 replace | 키 유지. shadow·outbox·parked를 비우고 cursor 0부터 병합 |
| 다른 계정으로 전환 | 이전 계정의 로컬 키·메타·outbox·parked 삭제(서버 vault는 그대로) |
| 로그아웃(기기 기록 유지) | 마스터 삭제, 메타·outbox 보존. 다시 로그인하고 잠금을 풀면 이어서 |
| 로그아웃(기기 기록 지움), 계정 삭제 | vault 전용 DB 전체 삭제 |
| 백업 복원 | 성공하면 outbox 무효, cursor 0부터 병합(같은 상대는 서버 값). 실패하면 그대로 |

모든 전환은 기본 동기화와 vault 동기화를 함께 멈춘 뒤에 한다.

## 안내 문구

- 설정 화면, `web/privacy.html`, `README.md`에는 기본 꺼짐 상태와 함께 "켜면 기기 안에서 잠가 올리며, 서버에 저장된 사본은 운영자도 읽을 수 없다"는 점을 안내한다.
