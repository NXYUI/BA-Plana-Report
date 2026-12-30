// 금고 항목의 평문 모양 (잠그기 전, 푼 뒤). 기기 안에서만 다룬다. docs/opponent-vault.md
// - 상대 하나: 논리 키 "o:<상대 ID>"
// - 전투 하나의 연결 상태: 논리 키 "l:<전투 ID>", to = 상대 ID | "excluded"(익명이라 뺌) | null(없음).
//   연결 상태는 지우지 않는다: 풀면 null로 남긴다 (지운 항목 ID는 서버가 다시 받지 않으므로, 다시 연결할 수 있게)

import { hashDto } from '../sync/model'
import { EXCLUDED, OPPONENT_LIMITS, type Opponent, type OpponentsFile } from '../../shared/opponents'

export type VaultOpponent = { t: 'o'; id: string; seasonId: string; name: string; note: string; createdAt: string }
export type VaultLink = { t: 'l'; b: string; to: string | null }
export type VaultItem = VaultOpponent | VaultLink

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

export const itemKey = (it: VaultItem): string => (it.t === 'o' ? `o:${it.id}` : `l:${it.b}`)
export const hashItem = (it: VaultItem): string => hashDto(it)
export const isLinkKey = (k: string) => k.startsWith('l:')

/** 푼 항목 검사 (다른 기기가 올린 것이라도 모양이 틀리면 받지 않는다) */
export function normalizeItem(v: unknown): VaultItem {
  if (!isObj(v)) throw new Error('잘못된 금고 항목')
  if (v.t === 'o') {
    if (!UUID.test(String(v.id)) || !UUID.test(String(v.seasonId))) throw new Error('잘못된 금고 항목: 상대 ID')
    if (typeof v.name !== 'string' || !v.name.trim() || v.name.length > OPPONENT_LIMITS.name) throw new Error('잘못된 금고 항목: 이름')
    if (typeof v.note !== 'string' || v.note.length > OPPONENT_LIMITS.note) throw new Error('잘못된 금고 항목: 메모')
    if (typeof v.createdAt !== 'string' || v.createdAt.length > 40) throw new Error('잘못된 금고 항목: 시각')
    return { t: 'o', id: v.id as string, seasonId: v.seasonId as string, name: v.name, note: v.note, createdAt: v.createdAt }
  }
  if (v.t === 'l') {
    if (!UUID.test(String(v.b))) throw new Error('잘못된 금고 항목: 전투 ID')
    const to = v.to === null || v.to === EXCLUDED || UUID.test(String(v.to)) ? (v.to as string | null) : null
    if (v.to !== null && to === null) throw new Error('잘못된 금고 항목: 연결')
    return { t: 'l', b: v.b as string, to }
  }
  throw new Error('잘못된 금고 항목: 종류')
}

export const opponentItem = (o: Opponent): VaultOpponent => ({ t: 'o', id: o.id, seasonId: o.seasonId, name: o.name, note: o.note, createdAt: o.createdAt })

/**
 * 이 기기의 상대 기록을 항목으로. knownLinks(서버에 연결 상태가 있는 전투 키)는 지금 연결이 없어도 null 상태로 넣고,
 * parked(아직 이 기기에 없는 전투·상대를 가리켜 맡아 둔 연결)는 그 값을 이 기기의 값으로 본다
 */
export function localItems(file: OpponentsFile, knownLinks: Iterable<string>, parked: Record<string, VaultItem>): Map<string, VaultItem> {
  const out = new Map<string, VaultItem>()
  for (const o of file.opponents) out.set(`o:${o.id}`, opponentItem(o))
  for (const [b, to] of Object.entries(file.links)) out.set(`l:${b}`, { t: 'l', b, to })
  for (const b of file.excluded) out.set(`l:${b}`, { t: 'l', b, to: EXCLUDED })
  for (const k of knownLinks) if (isLinkKey(k) && !out.has(k)) out.set(k, { t: 'l', b: k.slice(2), to: null })
  for (const [k, it] of Object.entries(parked)) {
    const cur = out.get(k)
    // 맡아 둔 값은 이 기기가 아직 나타낼 수 없는 연결이다 (이 기기에서 그 뒤 새로 정했으면 그쪽)
    if (!cur || (cur.t === 'l' && cur.to === null)) out.set(k, it)
  }
  return out
}

/** 금고에서 받은 변경 하나. expect는 계획할 때의 이 기기 항목 해시(없으면 null) — 그사이 바뀌었으면 건너뛴다 */
export interface VaultPatchItem {
  key: string
  op: 'upsert' | 'delete'
  data?: VaultItem
  expect: string | null
}

/** 데스크톱 앱: 렌더러의 금고 엔진이 IPC로 보낸 적용 목록을 메인에서 다시 검사한다 (항목은 푼 뒤와 같은 검사를 한 번 더) */
export function normalizeVaultPatch(v: unknown): VaultPatchItem[] {
  if (!Array.isArray(v) || v.length > 200_000) throw new Error('잘못된 금고 변경')
  return v.map((it: unknown): VaultPatchItem => {
    if (!isObj(it)) throw new Error('잘못된 금고 변경')
    const { key, op, data, expect } = it
    if (typeof key !== 'string' || !/^[ol]:/.test(key) || key.length > 80) throw new Error('잘못된 금고 변경: 키')
    if (expect !== null && !(typeof expect === 'string' && expect.length <= 128)) throw new Error('잘못된 금고 변경: 해시')
    if (op === 'delete') return { key, op, expect }
    if (op !== 'upsert') throw new Error('잘못된 금고 변경: 종류')
    const item = normalizeItem(data)
    if (itemKey(item) !== key) throw new Error('잘못된 금고 변경: 키')
    return { key, op, data: item, expect }
  })
}
