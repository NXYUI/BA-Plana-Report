// 권한: 주인 · 관리자 · 전술분석가. Discord 서버 역할을 묻지 않고, 관리 화면에서 Discord ID로 정한 목록(staff, worker/staff.ts)을 본다.
// - 주인은 설정(wrangler.jsonc OWNER_DISCORD_IDS)에 고정: 언제나 관리자이고, 관리자를 넣고 뺄 수 있는 유일한 사람
// - 로그인 때 Discord가 그 ID의 주인임을 확인하므로, 목록에 남의 ID를 안다고 그 권한을 쓸 수는 없다
// - 관리자 작업은 할 때마다 목록을 다시 읽는다 (빼면 바로 막힌다). DB 한 번이라 화면 표시도 따로 기억하지 않는다

import type { StatsOwners } from './stats'
import type { D1Like } from './d1Repo'
import { powersOf, type Powers } from './staff'
import { discordKey } from './ids'

export interface AdminEnv {
  DB: D1Database
  /** 주인 Discord ID (쉼표로 여러 개). 비어 있으면 주인이 없다 (관리자도 목록에 있는 사람뿐). 비교는 키 해시로 한다 */
  OWNER_DISCORD_IDS?: string
  /** Discord ID를 키 해시로 바꾸는 비밀키 (worker/ids.ts). 없으면 로그인을 받지 않는다 */
  DISCORD_ID_KEY?: string
  /** 개발용: .dev.vars에서 DEV_LOGIN=1과 함께 켜면 localhost의 개발용 계정 중 이름이 owner로 시작하면 주인, admin으로 시작하면 관리자로 본다 */
  DEV_LOGIN?: string
  DEV_ADMIN?: string
}

const SNOWFLAKE = /^\d{5,25}$/
const isLocalhost = (url: URL) => url.hostname === 'localhost' || url.hostname === '127.0.0.1'

/** 설정의 주인 Discord ID들 */
export const ownerIds = (env: Pick<AdminEnv, 'OWNER_DISCORD_IDS'>) =>
  (env.OWNER_DISCORD_IDS ?? '')
    .split(',')
    .map((r) => r.trim())
    .filter((r) => SNOWFLAKE.test(r))

/** 주인들의 키 해시 (권한 목록·세션과 같은 모양) */
export async function ownerKeys(env: AdminEnv): Promise<string[]> {
  const keys = await Promise.all(ownerIds(env).map((raw) => discordKey(env.DISCORD_ID_KEY, raw)))
  return keys.filter((k): k is string => !!k)
}

/** 이 사람(Discord ID 키 해시)의 권한 (요청마다 목록을 다시 읽는다) */
export async function powers(env: AdminEnv, discordKey: string, url: URL): Promise<Powers> {
  const devRules = env.DEV_LOGIN === '1' && env.DEV_ADMIN === '1' && isLocalhost(url)
  return powersOf(env.DB as D1Like, discordKey, { owners: await ownerKeys(env), devRules })
}

/**
 * 공유 통계의 운영자(기록이 늘 공유되고 인원 기준 없이 보인다, worker/stats.ts): 주인 키와,
 * 개발 서버(.dev.vars DEV_LOGIN·DEV_ADMIN)면 dev:owner* 계정. 예약 작업에는 요청 주소가 없어 localhost는 보지 않는다
 */
export async function statsOwnersOf(env: AdminEnv): Promise<StatsOwners> {
  return { keys: await ownerKeys(env), dev: env.DEV_LOGIN === '1' && env.DEV_ADMIN === '1' }
}
export const isStatsOwner = (owners: StatsOwners, key: string) => owners.keys.includes(key) || (owners.dev && key.startsWith('dev:owner'))

export async function hasAdminRole(env: AdminEnv, discordId: string, url: URL): Promise<boolean> {
  return (await powers(env, discordId, url)).admin
}
