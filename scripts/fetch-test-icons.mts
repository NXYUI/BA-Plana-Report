// 테스트용: SchaleDB 학생 데이터와 아이콘 전체를 tests/.cache에 받아 둔다(이미 있으면 건너뜀).
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { SCHALEDB_STUDENTS_URL, schaleIconUrl } from '../src/shared/roster'
mkdirSync('tests/.cache/icons', { recursive: true })
const res = await fetch(SCHALEDB_STUDENTS_URL)
const raw: unknown = await res.json()
writeFileSync('tests/.cache/students.kr.json', JSON.stringify(raw))
const list: any[] = Array.isArray(raw) ? raw : Object.values(raw as Record<string, unknown>)
let fetched = 0
const queue = list.map((s: any) => s.Id as number).filter((id) => !existsSync(`tests/.cache/icons/${id}.webp`))
async function worker() {
  for (let id = queue.shift(); id !== undefined; id = queue.shift()) {
    const r = await fetch(schaleIconUrl(id))
    if (r.ok) { writeFileSync(`tests/.cache/icons/${id}.webp`, Buffer.from(await r.arrayBuffer())); fetched++ }
    else console.log('fail', id, r.status)
  }
}
await Promise.all(Array.from({ length: 4 }, worker))
console.log(`students ${list.length}, fetched ${fetched} new icons`)
