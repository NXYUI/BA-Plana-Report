// 가져오기의 상대 제안: 인식한 리포트의 상대 닉네임을 기기 안에서 읽고(src/renderer/src/lib/nicknameOcr.ts) 프로필 그림을 비교해
// 이 시즌의 내 상대 이름과 맞춰 본다 (상대 정리의 자동 분류와 같은 규칙, src/shared/nicknameMatch.ts classifySort).
// - 이름과 프로필이 모두 맞으면(confirmed) 가져오기 화면이 상대를 미리 골라 두고(바꿀 수 있다), 이름만 맞으면 제안만 한다
// - 익명으로 읽히면 아무것도 제안하지 않는다 (앱이 익명을 벗기지 않는다)
// - 그림 특징은 맞춰 본 뒤 바로 버린다. 읽은 닉네임은 "새 상대로" 버튼에 쓰려고 가져오기 항목에만 들고 있다가 상대를 정하거나
//   저장하거나 목록에서 빼면 버린다. 어느 쪽도 저장하거나 보내지 않는다. 남는 것은 사용자가 확인한 연결(과 만든 상대 이름)뿐
// 켜고 끄기는 이 기기에만 기억한다 (성능·선택의 문제라 동기화하지 않는다)

import type { BattleRecord } from '../../../shared/types'
import { isAnonymousName, resolveLinks, type Opponent, type OpponentsFile } from '../../../shared/opponents'
import { looksSameProfile, type HeaderFeatures } from '../../../shared/headerMatch'
import { classifySort, matchNickname, type SortHint } from '../../../shared/nicknameMatch'
import { battleTime } from '../../../shared/stats'
import { readNicknameOf } from './nicknameOcr'
import { headerFeatures, headerFeaturesOf } from './headerFeatures'

const KEY = 'ba.importNicknameOcr'
/** 가져올 때 상대 닉네임을 읽을지 (기본 켬) */
export function importNicknameOcrOn(): boolean {
  try {
    return localStorage.getItem(KEY) !== 'off'
  } catch {
    return true
  }
}
export function setImportNicknameOcr(on: boolean): void {
  try {
    localStorage.setItem(KEY, on ? 'on' : 'off')
  } catch {
    // 저장소를 못 쓰면 이번 실행 동안만 (기본값)
  }
}

/** 이 시즌의 이름 있는 상대(익명 제외) */
export const seasonOpponents = (file: OpponentsFile, seasonId: string): Opponent[] =>
  file.opponents.filter((o) => o.seasonId === seasonId && !isAnonymousName(o.name))

/** 마지막으로 만든 프로필 (같은 상대 파일·전투 목록·시즌이면 가져오기의 여러 장이 함께 쓴다) */
let last: { file: OpponentsFile; battles: BattleRecord[]; seasonId: string; profiles: Promise<Map<string, HeaderFeatures[]>> } | null = null
function profilesFor(file: OpponentsFile, battles: BattleRecord[], seasonId: string): Promise<Map<string, HeaderFeatures[]>> {
  if (!last || last.file !== file || last.battles !== battles || last.seasonId !== seasonId) {
    last = { file, battles, seasonId, profiles: profilesOf(file, battles, seasonId) }
  }
  return last.profiles
}

/** 상대마다 연결된 최근 전투 이미지(최대 6장)의 프로필 특징. 특징은 headerFeatures가 이미지마다 한 번만 뽑는다 */
async function profilesOf(file: OpponentsFile, battles: BattleRecord[], seasonId: string): Promise<Map<string, HeaderFeatures[]>> {
  const { byBattle } = resolveLinks(file, battles)
  const out = new Map<string, HeaderFeatures[]>()
  for (const b of [...battles].sort((x, y) => battleTime(y).localeCompare(battleTime(x)))) {
    const o = byBattle.get(b.id)
    if (!o || o.seasonId !== seasonId || !b.image || isAnonymousName(o.name)) continue
    const have = out.get(o.id) ?? []
    if (have.length >= 6) continue
    const f = await headerFeatures(b.image)
    if (f) out.set(o.id, [...have, f])
  }
  return out
}

/**
 * 가져오는 리포트 한 장(인식한 패널 JPEG)의 상대 제안. 이 시즌에 이름 있는 상대가 없으면 읽지도 않는다(none).
 * 읽은 글자·특징은 이 함수 안에서만 쓰고 남기지 않는다
 */
export async function suggestOpponent(panelJpeg: Uint8Array, file: OpponentsFile, battles: BattleRecord[], seasonId: string): Promise<SortHint> {
  const opponents = seasonOpponents(file, seasonId)
  if (!opponents.length) return { kind: 'none' }
  const panel = new Blob([panelJpeg as BlobPart], { type: 'image/jpeg' })
  const [reads, f] = await Promise.all([readNicknameOf(panel), headerFeaturesOf(panel)])
  const match = matchNickname(reads ? [reads.mixed, reads.kor] : [], opponents)
  const profiles = await profilesFor(file, battles, seasonId)
  const withImages = new Set([...profiles].filter(([, v]) => v.length).map(([k]) => k))
  const like = f ? opponents.filter((o) => (profiles.get(o.id) ?? []).some((g) => looksSameProfile(f, g))) : []
  return classifySort(match, like, withImages)
}
