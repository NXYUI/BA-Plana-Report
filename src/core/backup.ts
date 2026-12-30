// 백업 파일(ZIP): Electron과 웹 사이 데이터 옮기기, 브라우저 저장소 삭제 대비.
// manifest.json에 형식 버전과 파일별 크기·SHA-256을 담고, 받을 때 모두 맞는지 확인한다.
// 전투 ID(UUID)와 파일 경로를 그대로 보존하므로 기준 이미지의 출처 연결도 유지된다.

import { strFromU8, strToU8, unzipSync, zipSync, type Zippable } from 'fflate'
import { isBackupPath } from './storage'
import { normalizeOpponents } from '../shared/opponents'
import { normalizeSquads } from '../shared/squads'
import { normalizeBondLog } from '../shared/bondLog'
import { assertDataFile, assertRosterFile, assertSettingsFile } from './validate'
import { normalizeOfficialList } from './sync/model'

export const BACKUP_FORMAT = 'ba-plana-report-backup'
/** 이름을 바꾸기 전(BA Combat, 0.4.0까지)에 만든 백업도 복원한다 */
const LEGACY_BACKUP_FORMATS = ['ba-combat-backup']
/** 2: 공식 시즌 목록(official-seasons.json)이 들어갈 수 있고, 전투가 공식 시즌을 가리킬 수 있다. 1도 그대로 읽는다 */
/** 3: 상대 기록(opponents.json)이 들어갈 수 있다 */
/** 4: 내 부대(squads.json)가 들어갈 수 있다. 3 이하 앱은 이 백업을 열지 못한다(새 파일을 모른다) */
/** 5: 인연 기록(bond-log.json)이 들어갈 수 있다. 4 이하 앱은 이 백업을 열지 못한다 */
export const BACKUP_VERSION = 5
/** 백업 ZIP 파일 하나의 최대 크기. 기록 천 건이 이미지 포함 약 200MB라 넉넉하고, 브라우저 탭이 버틸 만한 크기다 */
export const MAX_BACKUP_BYTES = 1024 * 1024 * 1024
/** 풀었을 때 전체 크기 상한 (실제 바이트 기준으로도 다시 잰다) */
const MAX_TOTAL_BYTES = 1536 * 1024 * 1024
const MAX_ENTRIES = 50_000
const MB = 1024 * 1024

/** 파일 종류별 최대 크기. ZIP 머리글의 크기는 조작할 수 있으므로 압축 전·후 크기와 실제로 푼 크기를 모두 이 값으로 자른다 */
function maxBytesFor(path: string): number {
  if (path === 'manifest.json') return 16 * MB
  if (path.endsWith('.json')) return 128 * MB
  if (path.startsWith('battles/')) return 5 * MB
  return 512 * 1024 // 아이콘, 기준 이미지
}

function parseJson(files: Map<string, Uint8Array>, path: string): unknown {
  const raw = files.get(path)
  if (!raw) return undefined
  try {
    return JSON.parse(strFromU8(raw))
  } catch {
    throw new Error(`백업의 ${path}가 손상됐어요.`)
  }
}

/** 데이터를 바꾸기 전에, 앱이 그대로 읽어도 되는 모양인지 확인한다 (해시는 조작된 내용을 걸러 주지 못한다) */
function checkContent(path: string, value: unknown, check: (v: unknown) => void): void {
  try {
    check(value)
  } catch (e) {
    throw new Error(`백업의 ${path} 내용이 올바르지 않아요 (${(e as Error).message.replace(/^잘못된 입력이에요: /, '')}).`)
  }
}

export interface BackupManifest {
  format: typeof BACKUP_FORMAT
  version: number
  createdAt: string
  appVersion: string
  files: Array<{ path: string; size: number; sha256: string }>
}

async function sha256Hex(data: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', data as BufferSource)
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('')
}

export async function buildBackup(files: Map<string, Uint8Array>, appVersion: string): Promise<Uint8Array> {
  const manifest: BackupManifest = { format: BACKUP_FORMAT, version: BACKUP_VERSION, createdAt: new Date().toISOString(), appVersion, files: [] }
  const zip: Zippable = {}
  for (const [path, data] of [...files].sort(([a], [b]) => a.localeCompare(b))) {
    manifest.files.push({ path, size: data.length, sha256: await sha256Hex(data) })
    // 이미지는 이미 압축돼 있으니 그대로 담는다
    zip[path] = [data, { level: path.endsWith('.json') ? 6 : 0 }]
  }
  zip['manifest.json'] = strToU8(JSON.stringify(manifest, null, 2))
  return zipSync(zip)
}

/** 백업 파일을 풀어 검증한다. 하나라도 이상하면 아무것도 바꾸지 않도록 예외를 던진다 */
export async function readBackup(
  bytes: Uint8Array,
): Promise<{ manifest: BackupManifest; files: Map<string, Uint8Array>; battles: number }> {
  if (bytes.length > MAX_BACKUP_BYTES) throw new Error('백업 파일이 너무 커요 (최대 1GB).')
  let entries: Record<string, Uint8Array>
  try {
    let count = 0
    let declared = 0
    entries = unzipSync(bytes, {
      filter: (f) => {
        if (++count > MAX_ENTRIES) throw new Error('파일이 너무 많아요')
        const wanted = f.name === 'manifest.json' || isBackupPath(f.name)
        if (!wanted) return false
        const limit = maxBytesFor(f.name)
        if (f.originalSize > limit || f.size > limit) throw new Error(`${f.name}이 너무 커요`)
        declared += Math.max(f.originalSize, f.size)
        if (declared > MAX_TOTAL_BYTES) throw new Error('백업이 너무 커요')
        return true
      },
    })
  } catch (e) {
    throw new Error(`백업 파일을 열 수 없어요: ${(e as Error).message}`)
  }
  // 실제로 푼 크기로 한 번 더 (머리글 크기와 다를 수 있다)
  let actual = 0
  for (const [name, data] of Object.entries(entries)) {
    if (data.length > maxBytesFor(name)) throw new Error(`백업의 ${name}이 너무 커요.`)
    actual += data.length
  }
  if (actual > MAX_TOTAL_BYTES) throw new Error('백업이 너무 커요.')
  const rawManifest = entries['manifest.json']
  if (!rawManifest) throw new Error('BA Plana Report 백업 파일이 아니에요 (manifest.json 없음).')
  let manifest: BackupManifest
  try {
    manifest = JSON.parse(strFromU8(rawManifest)) as BackupManifest
  } catch {
    throw new Error('백업 정보(manifest.json)가 손상됐어요.')
  }
  if (manifest.format !== BACKUP_FORMAT && !LEGACY_BACKUP_FORMATS.includes(manifest.format)) throw new Error('BA Plana Report 백업 파일이 아니에요.')
  if (!Number.isInteger(manifest.version) || manifest.version < 1) throw new Error('백업 정보(manifest.json)가 손상됐어요.')
  if (manifest.version > BACKUP_VERSION) throw new Error('더 새 버전의 앱에서 만든 백업이에요. 앱을 업데이트한 뒤 가져와 주세요.')
  if (!Array.isArray(manifest.files) || manifest.files.length > MAX_ENTRIES) throw new Error('백업 정보(manifest.json)가 손상됐어요.')

  const files = new Map<string, Uint8Array>()
  for (const f of manifest.files) {
    if (!f || typeof f.path !== 'string' || !isBackupPath(f.path)) throw new Error(`백업에 허용되지 않는 파일이 있어요: ${String(f?.path)}`)
    if (files.has(f.path)) throw new Error(`백업 정보에 같은 파일이 두 번 있어요: ${f.path}`)
    const data = entries[f.path]
    if (!data) throw new Error(`백업에서 파일이 빠졌어요: ${f.path}`)
    if (data.length !== f.size || (await sha256Hex(data)) !== f.sha256) throw new Error(`백업 파일이 손상됐어요: ${f.path}`)
    files.set(f.path, data)
  }
  if (!files.has('data.json')) throw new Error('백업에 기록(data.json)이 없어요.')
  // 공식 시즌 목록은 백업 당시의 캐시일 뿐이다 (복원 뒤 서버에서 다시 받는다). 전투가 가리키는 시즌을 확인하는 데만 쓴다
  const official = parseJson(files, 'official-seasons.json')
  let officialIds = new Set<string>()
  if (official !== undefined) {
    checkContent('official-seasons.json', official, (v) => {
      officialIds = new Set(normalizeOfficialList(v).seasons.map((s) => s.id))
    })
  }
  const data = parseJson(files, 'data.json')
  checkContent('data.json', data, (v) => assertDataFile(v, officialIds))
  const roster = parseJson(files, 'roster.json')
  if (roster !== undefined) checkContent('roster.json', roster, assertRosterFile)
  const settings = parseJson(files, 'settings.json')
  if (settings !== undefined) checkContent('settings.json', settings, assertSettingsFile)
  // 예전 백업에는 없다 (복원하면 상대 기록이 비어 있는 상태가 된다)
  const opponents = parseJson(files, 'opponents.json')
  if (opponents !== undefined) checkContent('opponents.json', opponents, normalizeOpponents)
  // 4 이전 백업에는 없다 (복원하면 내 부대가 비어 있는 상태가 된다. 웹에서 로그인했으면 다음 동기화가 계정의 부대를 다시 받는다)
  const squads = parseJson(files, 'squads.json')
  if (squads !== undefined) checkContent('squads.json', squads, normalizeSquads)
  // 5 이전 백업에는 없다 (복원하면 인연 기록이 비어 있는 상태. 로그인했으면 다음 동기화가 계정의 기록을 다시 받는다)
  const bond = parseJson(files, 'bond-log.json')
  if (bond !== undefined) checkContent('bond-log.json', bond, normalizeBondLog)
  return { manifest, files, battles: (data as { battles: unknown[] }).battles.length }
}
