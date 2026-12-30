// 별칭 프리셋: 누구나 받는 공개 목록과 관리자 편집 (migrations/0005_alias_presets.sql).
// 앱은 이 목록을 검색에만 쓰고, 사용자가 그 학생의 별칭을 고치면 자기 목록을 쓴다.

import { normalizeAlias } from '../src/core/sync/model'
import type { D1Like } from './d1Repo'

/** 학생 수와 전체 크기 상한 (공개 응답이 커지지 않게) */
export const PRESET_LIMITS = { students: 3000, totalBytes: 256 * 1024 } as const
const KEY = /^\d{1,7}$/

export class PresetError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message)
  }
}

/** 공개 응답 {version, presets: {키: [별칭]}}. 판 번호와 목록을 한 트랜잭션에서 읽고 JSON은 SQL이 만든다 */
export async function aliasPresetsResponse(db: D1Like): Promise<string> {
  const [meta, rows] = await db.batch([
    db.prepare("SELECT value FROM app_meta WHERE key = 'alias_presets_version'"),
    db.prepare('SELECT json_group_object(student_key, json(aliases)) AS presets FROM alias_presets'),
  ])
  const version = ((meta.results as Array<{ value: number }> | undefined)?.[0]?.value ?? 0) as number
  const presets = ((rows.results as Array<{ presets: string | null }> | undefined)?.[0]?.presets ?? '{}') as string
  return `{"version":${version},"presets":${presets}}`
}

/** 관리자: 한 학생의 프리셋을 정한다. 빈 목록이면 지운다. 내용이 같으면 아무것도 쓰지 않는다(판 번호 그대로) */
export async function saveAliasPreset(db: D1Like, adminUserId: string, key: string, body: unknown, now = Date.now()): Promise<{ key: string; aliases: string[] }> {
  if (!KEY.test(key)) throw new PresetError('학생을 찾지 못했어요.', 404)
  let aliases: string[]
  try {
    aliases = normalizeAlias(body).aliases
  } catch (e) {
    throw new PresetError((e as Error).message.replace(/^잘못된 동기화 데이터: /, '잘못된 별칭: '))
  }
  const json = JSON.stringify(aliases)
  const cur = await db.prepare('SELECT aliases FROM alias_presets WHERE student_key = ?').bind(key).first<{ aliases: string }>()
  if ((cur?.aliases ?? '[]') === json) return { key, aliases }

  const bump = db.prepare("UPDATE app_meta SET value = value + 1 WHERE key = 'alias_presets_version'")
  if (!aliases.length) {
    await db.batch([db.prepare('DELETE FROM alias_presets WHERE student_key = ?').bind(key), bump])
    return { key, aliases }
  }
  // 상한은 쓰는 문장 안에서 본다 (관리자 둘이 동시에 써도 넘지 않게)
  await db.batch([
    db
      .prepare(
        `INSERT INTO alias_presets (student_key, aliases, updated_at, updated_by)
         SELECT ?1, ?2, ?3, ?4
         WHERE (EXISTS (SELECT 1 FROM alias_presets WHERE student_key = ?1) OR (SELECT count(*) FROM alias_presets) < ?5)
           AND (SELECT coalesce(sum(length(CAST(aliases AS BLOB))), 0) FROM alias_presets WHERE student_key != ?1) + length(CAST(?2 AS BLOB)) <= ?6
         ON CONFLICT (student_key) DO UPDATE SET aliases = excluded.aliases, updated_at = excluded.updated_at, updated_by = excluded.updated_by`,
      )
      .bind(key, json, now, adminUserId, PRESET_LIMITS.students, PRESET_LIMITS.totalBytes),
    bump,
  ])
  const after = await db.prepare('SELECT aliases FROM alias_presets WHERE student_key = ?').bind(key).first<{ aliases: string }>()
  if (after?.aliases !== json) throw new PresetError('별칭 프리셋이 너무 많아요. 쓰지 않는 프리셋을 정리해 주세요.', 409)
  return { key, aliases }
}
