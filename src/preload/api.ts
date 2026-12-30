// 렌더러가 쓰는 window.api의 모양. Electron은 preload가 IPC로, 웹은 브라우저 안의 공통 코어로 구현한다.

import type { BattleRecord, DataPaths, MirrorStatus, Role, Roster, RosterStudent, Season, Settings } from '../shared/types'
import type { AliasPresetsCache, AppService, BondGrantResult, ImportResult, NewBattle, OfficialSeasonCache, RefSource, SaveResult } from '../core/service'
import type { ContributorsReport, OfficialSeason, ShareLimitPerson, ShareLimitsReport, ShareRecordsPage, SharedStats, StaffReport, StatsBudgetReport } from '../core/sync/model'
import type { LinkChange, OpponentsFile } from '../shared/opponents'
import type { SquadsFile } from '../shared/squads'
import type { DeviceInfo } from '../core/vault/model'
import type { StudentSkills } from '../shared/skills'
import type { StudentBond } from '../shared/bond'
import type { BondGrant, BondLog } from '../shared/bondLog'
import type { DutyFile, DutyPatch } from '../shared/duty'

export type { AliasPresetsCache, ImportResult, NewBattle, OfficialSeasonCache, RefSource, SaveResult, SharedStats, StudentSkills }

/** OCR 한 줄 결과 (신뢰도 0~100) */
export interface OcrRead {
  text: string
  confidence: number
}

export interface WebStorageInfo {
  /** navigator.storage.persist()가 허락됐는지 (안 되면 브라우저가 공간이 부족할 때 지울 수 있다) */
  persisted: boolean
  usageBytes: number | null
  quotaBytes: number | null
}

export interface AppInfo {
  version: string
  platform: 'electron' | 'web'
  /** Electron: 데이터 폴더 */
  paths: DataPaths | null
  mirror: MirrorStatus | null
  /** false면 exe 옆 폴더에 쓸 수 없어서 %APPDATA%만 쓰는 중 */
  primaryWritable: boolean
  /** 웹: 브라우저 저장소 상태 */
  webStorage: WebStorageInfo | null
  /** Electron: 데이터 묶음 ID (data.json, 동기화 상태를 이것과 폴더 경로에 묶는다) */
  dataId: string | null
}

// ── Discord 로그인·서버 동기화 (웹, 데스크톱 앱) ─────────────────
export interface CloudUser {
  id: string
  name: string
}

/**
 * off: 이 배포에는 서버가 없음 / signed-out: 로그인 안 함 / idle·syncing: 로그인됨 /
 * error: 마지막 동기화 실패(다음 기회에 다시) / account-mismatch: 이 기기 기록의 주인과 다른 계정으로 로그인함
 */
export type CloudStatus = 'off' | 'signed-out' | 'idle' | 'syncing' | 'error' | 'account-mismatch'

export interface CloudState {
  status: CloudStatus
  user: CloudUser | null
  lastSyncedAt: string | null
  /** 화면에 한 번 알릴 말 (로그인 결과, 오류 등) */
  notice: { kind: 'info' | 'success' | 'error'; text: string; id: number } | null
  /** 서버 저장 한도에 걸려 올리지 못한 기록 수 */
  limited: number
  /** 관리자인지 (권한 목록이나 설정의 주인. 화면 표시용이고, 실제 작업은 서버가 다시 확인) */
  isAdmin: boolean
  /** 운영자(사이트 주인)라 기록이 늘 공유 통계에 들어간다 (공유 스위치를 잠근다. 서버가 다시 확인) */
  alwaysShares: boolean
  /** 공유 통계에 보태기로 한 공식 시즌 */
  statsSeasons: string[]
  /** 앱: 기본 브라우저에서 로그인을 마치기를 기다리는 중 */
  signingIn: boolean
}

/** 관리자가 보내는 시즌 내용 */
export interface SeasonInput {
  region: 'global' | 'jp'
  name: string
  /** 비우면(null) 기간 미정 */
  startsOn: string | null
  endsOn: string | null
}

/**
 * 상대 기록 금고의 이 기기 상태 (docs/opponent-vault.md).
 * off: 꺼져 있음 / locked: 서버에는 켜져 있는데 이 기기는 아직 풀지 않음 / ready: 동기화 중 또는 쉬는 중 / error: 마지막 동기화 실패 /
 * unavailable: 로그인 전이거나 서버가 없음
 */
export type VaultStatus = 'unavailable' | 'off' | 'locked' | 'ready' | 'syncing' | 'error'

export interface VaultView {
  status: VaultStatus
  /** 잠긴 까닭: new = 다른 기기에서 켰고 이 기기는 처음 / rekeyed = 메인이 열쇠를 새로 만듦 / decrypt = 풀지 못한 항목이 있음 */
  lockReason: 'new' | 'rekeyed' | 'decrypt' | null
  /** 이 기기가 메인 기기 */
  isMain: boolean
  /** 메인 기기가 없다 (목록에서 뺌): 잠금을 푼 기기가 넘겨받을 수 있다 */
  noMain: boolean
  /** 이 기기에서 시작한 열쇠 새로 만들기가 끝나지 않았다 (이어서 할 수 있다) */
  rekeyPending: boolean
  /** 아직 이 기기에 없는 전투를 가리켜 맡아 둔 연결 수 */
  parked: number
  /** 마지막 동기화 오류 (status가 error일 때) */
  error: string | null
  /** 오늘 서버 한도에 걸려 올리지 못한 항목 수 */
  limited: number
}

/** 비밀번호 또는 복구 코드 */
export type VaultSecret = { password: string } | { recovery: string }

export interface VaultApi {
  getView(): VaultView
  onChange(cb: (v: VaultView) => void): () => void
  /** 켜기: 이 기기가 메인이 되고, 처음 한 번만 보여 줄 복구 코드를 돌려준다 */
  setup(password: string): Promise<string>
  /** 다른 기기에서 켠 금고, 열쇠를 새로 만든 금고를 이 기기에서 연다 */
  unlock(secret: VaultSecret): Promise<void>
  /** 메인: 옛 비밀번호 없이 새 비밀번호로 */
  changePassword(password: string): Promise<void>
  /** 메인: 복구 코드를 새로 만든다 (옛 코드는 더 쓰지 못한다) */
  newRecoveryCode(): Promise<string>
  /** 메인: 열쇠를 새로 만들어 전부 다시 잠근다 (새 비밀번호, 새 복구 코드). 끊기면 resumeRekey로 이어서 */
  rekey(password: string): Promise<string>
  resumeRekey(): Promise<string>
  /** 이 기기를 메인으로 (비밀번호나 복구 코드를 다시 확인한다) */
  claimMain(secret: VaultSecret): Promise<void>
  /** 메인: 끄기 (서버의 금고와 열쇠를 지운다. 기기 안의 상대 기록은 그대로) */
  turnOff(): Promise<void>
  devices(): Promise<DeviceInfo[]>
  renameDevice(id: string, name: string): Promise<DeviceInfo[]>
  removeDevice(id: string): Promise<DeviceInfo[]>
}

export interface CloudApi {
  /** 상대 기록 금고 */
  vault: VaultApi
  getState(): CloudState
  onChange(cb: (s: CloudState) => void): () => void
  /** 다른 기기의 변경을 받아 이 기기 데이터가 바뀌었을 때 */
  onDataChanged(cb: () => void): () => void
  /** Discord 로그인 (웹: 로그인 화면으로 이동, 앱: 기본 브라우저를 열고 돌아오기를 기다린다) */
  login(): void
  /** 앱: 브라우저에서 진행 중인 로그인을 그만둔다 */
  cancelLogin(): void
  logout(clearLocal: boolean): Promise<void>
  syncNow(): Promise<void>
  /**
   * 서버 기록을 이 기기로 가져온다.
   * merge: 합치기 — 같은 기록이 다르면 서버 쪽, 이 기기에만 있는 기록은 서버에도 올린다
   * replace: 덮어쓰기 — 이 기기의 기록·별칭을 지우고 서버 기록으로 바꾼다
   */
  pullFromServer(mode: 'merge' | 'replace'): Promise<void>
  /** 서버에 있는 내 데이터 (JSON 파일 내용) */
  exportServerData(): Promise<Uint8Array>
  deleteAccount(): Promise<void>
  /** 다른 계정의 기록이 있는 기기에서: 이 기기 기록을 비우고 지금 계정의 기록으로 채운다 */
  useThisAccount(): Promise<void>
  /** 이 시즌 기록을 공유 통계에 보탤지 (서버에 저장된 기록이 집계에 들어간다) */
  setStatsShare(seasonId: string, share: boolean): Promise<void>
  /** 관리자: 학생 하나의 별칭 프리셋 (빈 목록이면 지움) */
  adminSaveAliasPreset(studentKey: string, aliases: string[]): Promise<void>
  /** 관리자: 공식 시즌 만들기(id 없음) / 고치기 */
  adminSaveSeason(input: SeasonInput, id?: string): Promise<OfficialSeason>
  /** 관리자: 보관하기·되돌리기 */
  adminArchiveSeason(id: string, archived: boolean): Promise<OfficialSeason>
  /** 관리자: 오늘 쓴 공유 통계 재계산 예산과 시즌마다의 상태 */
  adminStatsBudget(): Promise<StatsBudgetReport>
  /** 관리자: 지금 공유 중인 사람마다의 반영 상한 */
  adminShareLimits(): Promise<ShareLimitsReport>
  /** 관리자: 한 사람의 반영 상한 지정 (칸마다 null = 따르기, 0 = 무제한). 둘 다 null이면 지정을 지운다 */
  adminSaveShareLimit(userId: string, caps: { teamCap: number | null; battleCap: number | null }): Promise<ShareLimitPerson>
  /** 관리자: 공유 통계의 한 조합(team) 또는 학생(student)을 그 역할로 보탠 사람들 */
  adminContributors(q: { seasonId: string; role: 'attack' | 'defense'; team?: string; student?: string }): Promise<ContributorsReport>
  /** 관리자: 권한 목록 (관리자·전술분석가, Discord ID로) */
  adminStaff(): Promise<StaffReport>
  /** 관리자: Discord ID로 새 사람을 넣는다 (서버가 바로 키 해시로 바꾼다. 관리자 여부는 주인만) */
  adminAddStaff(discordId: string, entry: { admin: boolean; analyst: boolean; memo: string | null }): Promise<StaffReport>
  /** 관리자: 목록에 있는 사람(ref)의 권한·메모. 둘 다 아니면 목록에서 뺀다 */
  adminSaveStaff(ref: string, entry: { admin: boolean; analyst: boolean; memo: string | null }): Promise<StaffReport>
  /** 관리자: 목록에서 빼기 (관리자는 주인만) */
  adminRemoveStaff(ref: string): Promise<StaffReport>
  /** 관리자: 한 사람의 공유 기록 한 쪽 (편성·승패·시각만, before = 앞 쪽의 next) */
  adminShareRecords(userId: string, before?: number | null): Promise<ShareRecordsPage>
  /** 관리자: 공유 통계에서 이 사람의 기록을 모두 / 이 시각(ms) 이후에 올라오거나 고친 기록을 뺀다. 둘 다 끄면 조치를 지운다 */
  adminSaveModeration(userId: string, rule: { excludeAll: boolean; excludeAfter: number | null }): Promise<ShareLimitPerson>
  /** 관리자: 기록을 골라서 공유 통계에서 빼거나 되돌린다 (각각 500개까지) */
  adminPickRecords(userId: string, pick: { exclude?: string[]; include?: string[] }): Promise<ShareLimitPerson>
}

export interface BaApi {
  /** 어느 판인지 (바로 알아야 하는 화면 분기용. 자세한 것은 getInfo) */
  platform: 'electron' | 'web'
  getInfo(): Promise<AppInfo>
  getSettings(): Promise<Settings>
  saveSettings(next: Settings): Promise<Settings>

  getRoster(): Promise<Roster>
  syncRoster(): Promise<Roster>
  onRosterProgress(cb: (done: number, total: number) => void): () => void
  updateStudent(key: string, aliases: string[]): Promise<RosterStudent>
  addStudentRef(key: string, png: Uint8Array, source: RefSource): Promise<RosterStudent>
  removeStudentRef(key: string, rel: string): Promise<RosterStudent>

  getData(): Promise<{ seasons: Season[]; battles: BattleRecord[] }>
  /** 예전 방식(직접 만든) 시즌 — 이제 새로 만들지 않는다. 지우기와 임시 시즌만 쓴다 */
  createSeason(name: string): Promise<Season>
  renameSeason(id: string, name: string): Promise<void>
  deleteSeason(id: string): Promise<void>

  /** 받아 둔 공식 시즌 목록 */
  getOfficialSeasons(): Promise<OfficialSeasonCache | null>
  /** 서버에서 공식 시즌 목록을 다시 받는다 (실패하면 받아 둔 목록과 이유). fresh면 HTTP 캐시를 건너뛴다 */
  refreshOfficialSeasons(fresh?: boolean): Promise<{ list: OfficialSeasonCache | null; error: string | null }>
  /** 공식 시즌을 받지 못했을 때 쓸 임시 시즌 */
  ensureScratchSeason(): Promise<Season>
  /** 예전 시즌의 기록을 모두 공식 시즌으로 옮긴다. 옮긴 수 */
  moveSeasonBattles(fromSeasonId: string, toSeasonId: string): Promise<number>
  /** 받아 둔 관리자 별칭 프리셋 */
  getAliasPresets(): Promise<AliasPresetsCache | null>
  /** 서버에서 별칭 프리셋을 다시 받는다 (실패하면 받아 둔 것과 이유). fresh면 HTTP 캐시를 건너뛴다 */
  refreshAliasPresets(fresh?: boolean): Promise<{ presets: AliasPresetsCache | null; error: string | null }>
  /** 이 학생의 별칭을 프리셋으로 되돌린다 */
  resetStudentAliases(key: string): Promise<RosterStudent>
  /** 학생 스킬 (SchaleDB Id별). 처음이거나 명부를 새로 동기화했으면 받아 온다 */
  getStudentSkills(ids: number[]): Promise<{ skills: Record<string, StudentSkills>; error: string | null }>
  /** 스킬 아이콘을 받아 두고(없는 것만), 화면에 보여 줄 수 있는 이름을 돌려준다. 그림은 dataUrl(skillIconPath(이름)) */
  ensureSkillIcons(names: string[]): Promise<string[]>
  /** 학생 프로필·대사 (SchaleDB Id별, 텍스트만). 처음이거나 명부를 새로 동기화했으면 받아 온다 */
  getStudentBond(ids: number[]): Promise<{ bonds: Record<string, StudentBond>; error: string | null }>
  /** 모든 학생의 생일 (SchaleDB Id → [월, 일]). 받지 못하면 받아 둔 것 */
  getStudentBirthdays(): Promise<Record<string, [number, number]>>
  /** 전신 일러스트를 받아 두고(없는 것만), 화면에 보여 줄 수 있는 Id를 돌려준다. 그림은 dataUrl(portraitPath(Id)) */
  ensurePortraits(ids: number[]): Promise<number[]>
  /** 당번 설정 (이 기기에만) */
  getDuty(): Promise<DutyFile>
  saveDuty(patch: DutyPatch): Promise<DutyFile>
  /** 인연 기록 (당번 근무·말 걸기·선물·생일 축하, src/shared/bondLog.ts) */
  getBondLog(): Promise<BondLog>
  /** 인연을 더한다. 인연 랭크가 올랐으면 rankUp */
  grantBond(g: BondGrant): Promise<BondGrantResult>
  /** 내 부대 (매치업 찾기 프리셋). 웹에서 로그인하면 계정과 동기화한다 */
  getSquads(): Promise<SquadsFile>
  /** 부대 만들기(id 없음)·고치기. 새 부대의 id를 함께 돌려준다 */
  saveSquad(input: { id?: string; name: string; role: Role; slots: Array<string | null> }): Promise<{ file: SquadsFile; id: string }>
  deleteSquad(id: string): Promise<SquadsFile>
  /** 상대 기록 (이 기기에만, 서버로 보내지 않는다) */
  getOpponents(): Promise<OpponentsFile>
  /** 상대 만들기(id 없음)·고치기. 새 상대의 id를 함께 돌려준다 */
  saveOpponent(input: { id?: string; seasonId: string; name: string; note?: string }): Promise<{ file: OpponentsFile; id: string }>
  deleteOpponent(id: string): Promise<OpponentsFile>
  mergeOpponents(fromId: string, intoId: string): Promise<OpponentsFile>
  /** 내가 공격한 전투를 상대에 연결 (EXCLUDED면 익명이라 상대 분석에서 빼고, null이면 연결·뺌을 푼다) */
  linkBattle(battleId: string, target: string | null): Promise<OpponentsFile>
  /** 여러 전투를 한 번에 연결·뺌·해제 (모두 검사한 뒤 한 번에 저장) */
  linkBattles(battleIds: string[], target: string | null): Promise<OpponentsFile>
  /** 전투마다 다른 대상으로 한 번에 (바로 전 값이 expect와 다르거나 지워진 전투는 건너뛴다). applied는 실제로 바꾼 전투 */
  applyLinks(changes: LinkChange[]): Promise<{ file: OpponentsFile; applied: string[]; skipped: number }>
  /** 공유 통계(누구나 보는 집계)를 서버에서 받는다. fresh면 HTTP 캐시를 건너뛴다 */
  getSharedStats(seasonId: string, fresh?: boolean): Promise<SharedStats>

  /** 같은 파일이 이미 저장돼 있으면 그 기록 */
  findFileDuplicate(fileHash: string): Promise<BattleRecord | null>
  /** force가 아니면 같은 내용의 전투가 있을 때 저장하지 않고 알려 준다 */
  saveBattle(input: NewBattle, imageJpeg: Uint8Array | null, force?: boolean): Promise<SaveResult>
  /** 원본 이미지가 없는 기록에 같은 전투(같은 파일 또는 같은 내용)의 리포트 이미지를 붙인다 (이 기기에만) */
  attachBattleImage(battleId: string, match: { fileHash: string; contentKey: string }, imageJpeg: Uint8Array): Promise<BattleRecord>
  updateBattle(record: BattleRecord): Promise<BattleRecord>
  deleteBattle(id: string): Promise<void>
  /** 내 기록에서 내 편으로 쓴 학생을 보유 학생에 더한다. 바뀌었으면 새 설정 */
  ownUsedStudents(): Promise<Settings | null>
  /** 보유 학생·즐겨찾기에 학생을 더하고(on) 뺀다(off). 저장된 설정의 그 칸만 바꾼다 */
  updateStudentKeys(field: 'owned' | 'favorites', on: string[], off: string[]): Promise<Settings>

  /** 전체 데이터를 백업 ZIP 바이트로 */
  exportBackup(): Promise<Uint8Array>
  /** 백업 ZIP으로 지금 데이터를 통째로 바꾼다 */
  importBackup(zip: Uint8Array): Promise<ImportResult>

  /** 이름 한 줄 OCR. 실패하면 null */
  ocrLine(png: Uint8Array): Promise<string | null>
  /** 상대 닉네임 한 줄 OCR: 한국어+영어 모델과 한국어 모델로 따로 읽은 결과 (기기 안에서만, 저장하지 않는다) */
  ocrNickname(png: Uint8Array): Promise<{ mixed: OcrRead | null; kor: OcrRead | null }>
  /** Electron만: 데이터 폴더 열기 */
  openDataFolder(which: 'primary' | 'mirror'): Promise<void>
  /** 로그인·동기화 */
  cloud: CloudApi | null
}

// ── 데스크톱 앱: preload가 내놓는 다리 (렌더러 platform/electron.ts가 이것으로 window.api를 조립한다) ──
/** 메인 프로세스가 대신 보내는 서버 요청 (사이트의 /api/만) */
export interface CloudFetchInit {
  method?: string
  headers?: Record<string, string>
  body?: string | null
}
export interface CloudFetchResult {
  status: number
  contentType: string
  body: Uint8Array
}
/** 로그인 창의 결과 (서버가 돌려보낸 ?login= 값, 창을 닫으면 cancelled) */
export type LoginOutcome = 'ok' | 'error' | 'cancelled' | 'unavailable'
/** 동기화 엔진이 쓰는 앱 데이터 쪽 (웹은 같은 탭의 AppService, 앱은 IPC 너머의 AppService) */
export type CloudService = Pick<AppService, 'syncSnapshot' | 'applySyncPatch' | 'getOpponents' | 'vaultSnapshot' | 'applyVaultPatch' | 'purgeLocalHistory'>

export interface DesktopBridge {
  api: Omit<BaApi, 'cloud' | 'platform'>
  cloud: CloudService & {
    request(path: string, init: CloudFetchInit): Promise<CloudFetchResult>
    /** 기본 브라우저로 Discord 로그인 (main/cloud.ts 루프백 + PKCE) */
    login(): Promise<LoginOutcome>
    /** 진행 중인 로그인을 그만둔다 */
    cancelLogin(): Promise<void>
    /** 전용 세션의 쿠키·저장소를 지운다 */
    clear(): Promise<void>
  }
}

/**
 * 데이터 폴더의 이미지를 렌더러에서 읽는 주소. Electron은 badata:// 프로토콜, 웹은 서비스 워커가 /ba-data/를 내준다.
 * 웹은 시작할 때 setDataUrlBase로 절대 주소를 넣는다 (인식 Worker 안에서도 같은 주소를 쓰도록).
 */
let dataUrlBase = 'badata://local/'
export const setDataUrlBase = (base: string) => {
  dataUrlBase = base
}
/**
 * 백업 복원처럼 같은 경로의 파일 내용이 통째로 바뀔 때 올린다. 주소에 ?v=가 붙어 화면 <img>와 인식 Worker의
 * 캐시가 옛 이미지를 다시 쓰지 않는다 (badata://·서비스 워커는 경로만 보고 쿼리는 무시한다)
 */
let dataVersion = 0
export const bumpDataVersion = () => {
  dataVersion++
}
/** 지금 데이터 판 (복원으로 바뀌면 받아 둔 캐시 파일이 사라졌을 수 있다: 당번 그림을 다시 받는다) */
export const currentDataVersion = () => dataVersion
export const dataUrl = (rel: string) => dataUrlBase + rel.split('/').map(encodeURIComponent).join('/') + (dataVersion ? `?v=${dataVersion}` : '')

/** IPC 채널 이름 */
export const CH = {
  getInfo: 'app:getInfo',
  getSettings: 'settings:get',
  saveSettings: 'settings:save',
  getRoster: 'roster:get',
  syncRoster: 'roster:sync',
  rosterProgress: 'roster:progress',
  updateStudent: 'roster:updateStudent',
  addStudentRef: 'roster:addRef',
  removeStudentRef: 'roster:removeRef',
  getData: 'data:get',
  createSeason: 'season:create',
  renameSeason: 'season:rename',
  deleteSeason: 'season:delete',
  getOfficialSeasons: 'season:official',
  refreshOfficialSeasons: 'season:refreshOfficial',
  ensureScratchSeason: 'season:scratch',
  moveSeasonBattles: 'season:move',
  getSharedStats: 'stats:shared',
  getStudentSkills: 'student:skills',
  ensureSkillIcons: 'student:skillIcons',
  getStudentBond: 'student:bond',
  getStudentBirthdays: 'student:birthdays',
  ensurePortraits: 'student:portraits',
  getDuty: 'duty:get',
  saveDuty: 'duty:save',
  getBondLog: 'bond:get',
  grantBond: 'bond:grant',
  getSquads: 'squads:get',
  saveSquad: 'squads:save',
  deleteSquad: 'squads:delete',
  getOpponents: 'opponents:get',
  saveOpponent: 'opponents:save',
  deleteOpponent: 'opponents:delete',
  mergeOpponents: 'opponents:merge',
  linkBattle: 'opponents:link',
  linkBattles: 'opponents:linkMany',
  applyLinks: 'opponents:apply',
  getAliasPresets: 'alias:presets',
  refreshAliasPresets: 'alias:refreshPresets',
  resetStudentAliases: 'student:resetAliases',
  findFileDuplicate: 'battle:findFileDuplicate',
  saveBattle: 'battle:save',
  attachBattleImage: 'battle:attachImage',
  updateBattle: 'battle:update',
  deleteBattle: 'battle:delete',
  ownUsedStudents: 'settings:ownUsed',
  updateStudentKeys: 'settings:studentKeys',
  exportBackup: 'backup:export',
  importBackup: 'backup:import',
  ocrLine: 'ocr:line',
  ocrNickname: 'ocr:nickname',
  openDataFolder: 'app:openDataFolder',
  cloudRequest: 'cloud:request',
  cloudLogin: 'cloud:login',
  cloudCancelLogin: 'cloud:cancelLogin',
  cloudClear: 'cloud:clear',
  syncSnapshot: 'sync:snapshot',
  syncApply: 'sync:apply',
  vaultSnapshot: 'vault:snapshot',
  vaultApply: 'vault:apply',
  syncPurge: 'sync:purge',
} as const

export type IpcResult<T> = { ok: true; value: T } | { ok: false; error: string }
