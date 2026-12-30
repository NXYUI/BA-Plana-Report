// main / preload / renderer가 함께 쓰는 데이터 모양.

import type { ThemeSettings } from './theme'

export type Role = 'attack' | 'defense'
export type Outcome = 'win' | 'lose'
export type Squad = 'striker' | 'special'
export type ServerRegion = 'global' | 'jp'

/**
 * SchaleDB 학생 속성 (형태 하나). 값은 SchaleDB 표기 그대로이고 화면에서 한국어로 바꾼다 (src/shared/profile.ts).
 * 받은 데이터에 없으면 null
 */
export interface StudentForm {
  id: number
  /** 공격 타입: Explosion(폭발) · Pierce(관통) · Mystic(신비) · Sonic(진동) · Chemical(분해) */
  bullet: string | null
  /** 방어 타입: LightArmor(경장갑) · HeavyArmor(중장갑) · Unarmed(특수장갑) · ElasticArmor(탄력장갑) · CompositeArmor(복합장갑) */
  armor: string | null
  /** 무기: HG · SMG · AR · SR · SG · MG · GL · RL · RG · MT · FT */
  weapon: string | null
  /** 엄폐 가능 */
  cover: boolean | null
  /** 사거리 */
  range: number | null
  /** 포지션: Front · Middle · Back */
  position: string | null
  /** 역할: DamageDealer · Tanker · Healer · Supporter · Vehicle */
  role: string | null
  school: string | null
  /** 지형 적성 0~5 (D·C·B·A·S·SS) */
  terrain: { street: number; outdoor: number; indoor: number } | null
}

export interface RosterStudent {
  /** 학생 식별자. 이름이 같은 SchaleDB 항목을 하나로 합친 경우 가장 작은 Id */
  key: string
  /** 이 학생으로 합쳐진 SchaleDB Id 목록 (예: 호시노(무장) 10098, 10099) */
  ids: number[]
  /** SchaleDB 한국어 이름 = 게임 표기. 예: "호시노(무장)", "시로코*테러" */
  name: string
  /** 이격을 뺀 이름. 예: "호시노" */
  baseName: string
  /** 이격. 예: "무장". 기본 학생은 null */
  variant: string | null
  squad: Squad
  released: { jp: boolean; global: boolean }
  /** 사용자의 별칭 (aliasesOwn일 때만 쓴다) */
  aliases: string[]
  /**
   * 이 학생의 별칭을 사용자가 고쳤는가. 고쳤으면 aliases(비어 있어도)를 쓰고, 아니면 관리자 별칭 프리셋을 쓴다.
   * 없으면 예전 데이터: 별칭이 있으면 고친 것으로 본다 (예전에는 모두 사용자가 붙인 별칭이었다)
   */
  aliasesOwn?: boolean
  /** SchaleDB 표시 순서 */
  order: number
  /** 데이터 폴더 기준 아이콘 경로들 (ids와 같은 순서) */
  icons: string[]
  /** 사용자가 확인해 준 게임 화면 속 초상화 (데이터 폴더 기준 경로) */
  refs: string[]
  /** 형태별 속성 (ids와 같은 순서). 예전 명부나 속성이 없는 데이터에서 받았으면 없다 */
  forms?: StudentForm[]
}

export type StudentDataSource = 'mirror' | 'schaledb'

export interface Roster {
  syncedAt: string | null
  /** 마지막 동기화 때 학생 목록을 받은 곳 */
  source?: StudentDataSource
  students: RosterStudent[]
}

export interface Season {
  id: string
  name: string
  createdAt: string
}

export interface BattleSlot {
  studentKey: string | null
  damage: number | null
}

export interface BattleSide {
  role: Role
  outcome: Outcome
  /** 0~3 STRIKER, 4~5 SPECIAL */
  slots: BattleSlot[]
}

export type PlayedAtSource = 'file' | 'manual'

/** 시각 글자가 UTC 정규형(Date.toISOString)인가: 글자 순서가 곧 시간 순서가 되도록 이 형식만 받는다 */
export const isUtcIso = (v: unknown): v is string =>
  typeof v === 'string' && v.length === 24 && !Number.isNaN(Date.parse(v)) && new Date(v).toISOString() === v

export interface BattleRecord {
  id: string
  seasonId: string
  /** 가져온(저장한) 시각 */
  createdAt: string
  /** 전투 시각(UTC ISO, toISOString 형식). 없으면 모름(가져온 시각으로 대신한다) */
  playedAt?: string | null
  /** 전투 시각의 출처: file = 스크린샷 파일 시각(추정), manual = 사용자가 정함 */
  playedAtSource?: PlayedAtSource
  /** 원본 파일 바이트의 SHA-256 */
  fileHash: string
  /** 정규화한 패널의 지각 해시(16진수) */
  panelHash: string
  /** 역할·승패·학생·딜량으로 만든 내용 키. 같은 전투를 다시 찍어도 같다 */
  contentKey: string
  left: BattleSide
  right: BattleSide
  /** 데이터 폴더 기준 정규화 패널 이미지 경로 */
  image: string | null
}

export interface Settings {
  server: ServerRegion
  /** 통계 표에서 이보다 적은 판수의 조합은 흐리게 표시 */
  minGames: number
  /** 라이트/다크와 색상 톤 */
  theme: ThemeSettings
  /** 보유 학생(학생 키). 없거나 null이면 아직 정하지 않음 (카운터 추천에서 보유 여부를 따지지 않는다) */
  owned?: string[] | null
  /** 즐겨찾기한 학생(학생 키). 있으면 '열 때마다 바뀜' 당번이 그중에서 선다 (shared/duty.ts) */
  favorites?: string[] | null
}

export interface DataPaths {
  primary: string
  mirror: string
  portable: boolean
}

export interface MirrorStatus {
  ok: boolean
  lastError: string | null
  restoredFromMirror: boolean
}
