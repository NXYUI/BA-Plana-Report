// 학생 명부 동기화: 미러(raw → jsDelivr) → SchaleDB 순서로 받고, 실패하거나 데이터가 이상하면 다음으로 넘어간다.

import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DataStore } from '../src/main/store'
import { AppService, type ServiceOptions } from '../src/core/service'
import { STUDENT_DATA_SOURCES } from '../src/shared/roster'

/** 학생 목록. 기본은 프로필 속성이 있는 지금 형식, old면 속성 없는 옛 형식 */
const students = (n: number, old = false) =>
  Array.from({ length: n }, (_, i) => ({
    Id: 10000 + i,
    Name: `학생${i}`,
    SquadType: i % 3 ? 'Main' : 'Support',
    IsReleased: [true, true, true],
    DefaultOrder: i,
    ...(old ? {} : { BulletType: 'Explosion', ArmorType: 'LightArmor', WeaponType: 'SR', Cover: true, Range: 750, Position: 'Back', TacticRole: 'DamageDealer', School: 'Abydos' }),
  }))

async function service(options?: ServiceOptions) {
  const root = mkdtempSync(join(tmpdir(), 'ba-sync-'))
  const store = new DataStore(join(root, 'BA-DATA'), join(root, 'mirror', 'BA-DATA'))
  await store.init()
  return new AppService(store, options)
}

/** 가장 작은 WebP 머리 (앱은 RIFF····WEBP만 확인한다) */
const WEBP = new Uint8Array([...'RIFF'].map((c) => c.charCodeAt(0)).concat([4, 0, 0, 0], [...'WEBPVP8 '].map((c) => c.charCodeAt(0))))
/** 학생 아이콘 주소인가 (data 브랜치 icons/student/ 또는 SchaleDB images/student/icon/) */
const isIcon = (u: string) => u.includes('/icons/student/') || u.includes('/images/student/icon/')

/** url → 응답. 목록에 없는 아이콘 주소는 작은 이미지로 응답 */
function stubFetch(
  routes: Record<string, (init?: RequestInit) => Response | Promise<Response>>,
  icon?: (init: RequestInit | undefined, url: string) => Response | Promise<Response>,
) {
  const calls: string[] = []
  vi.stubGlobal('fetch', async (input: string | URL, init?: RequestInit) => {
    const url = String(input)
    calls.push(url)
    if (routes[url]) return routes[url](init)
    if (isIcon(url)) return icon ? icon(init, url) : new Response(WEBP)
    return new Response('not found', { status: 404 })
  })
  return calls
}

/** 응답하지 않고 멈춰 있다가, 요청이 취소되면(시간 초과) 그때 실패하는 서버 */
const hang = (init?: RequestInit) =>
  new Promise<Response>((_, reject) => {
    const signal = init?.signal
    if (!signal) return
    signal.addEventListener('abort', () => reject(signal.reason ?? new Error('aborted')))
  })

const [raw, jsdelivr, schale] = STUDENT_DATA_SOURCES.map((s) => s.url)
const json = (body: unknown) => () => new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } })

afterEach(() => vi.unstubAllGlobals())

describe('학생 명부 동기화 출처', () => {
  it('미러가 되면 미러에서 받고 SchaleDB 목록은 부르지 않는다', async () => {
    const calls = stubFetch({ [raw]: json(students(150)) })
    const roster = await (await service()).syncRoster(() => {})
    expect(roster.source).toBe('mirror')
    expect(roster.students).toHaveLength(150)
    expect(calls).not.toContain(schale)
  })

  it('raw가 안 되면 jsDelivr 미러로 넘어간다', async () => {
    const calls = stubFetch({ [jsdelivr]: json(students(150)) })
    const roster = await (await service()).syncRoster(() => {})
    expect(roster.source).toBe('mirror')
    expect(calls.slice(0, 2)).toEqual([raw, jsdelivr])
  })

  it('미러가 모두 안 되면 SchaleDB에서 직접 받는다', async () => {
    stubFetch({ [schale]: json(students(150)) })
    const roster = await (await service()).syncRoster(() => {})
    expect(roster.source).toBe('schaledb')
  })

  it('속성이 없는 옛 형식(오래된 CDN 캐시 등)이면 다음 곳을 먼저 받는다', async () => {
    stubFetch({ [raw]: json(students(150, true)), [jsdelivr]: json(students(150, true)), [schale]: json(students(150)) })
    const roster = await (await service()).syncRoster(() => {})
    expect(roster.source).toBe('schaledb')
    expect(roster.students.every((s) => s.forms?.[0].weapon === 'SR')).toBe(true)
  })

  it('옛 형식밖에 없으면 그것이라도 쓴다 (속성은 비어 있음)', async () => {
    stubFetch({ [jsdelivr]: json(students(150, true)) })
    const roster = await (await service()).syncRoster(() => {})
    expect(roster.source).toBe('mirror')
    expect(roster.students).toHaveLength(150)
    expect(roster.students[0].forms).toBeUndefined()
  })

  it('미러 데이터가 이상하게 적으면 믿지 않고 다음으로 넘어간다', async () => {
    stubFetch({ [raw]: json(students(5)), [jsdelivr]: json({ broken: true }), [schale]: json(students(150)) })
    const roster = await (await service()).syncRoster(() => {})
    expect(roster.source).toBe('schaledb')
    expect(roster.students).toHaveLength(150)
  })

  it('모두 실패하면 이유를 모아 알려 주고 기존 명부는 그대로 둔다', async () => {
    stubFetch({})
    const svc = await service()
    await expect(svc.syncRoster(() => {})).rejects.toThrow(/학생 목록을 받지 못했어요.*raw\.githubusercontent\.com.*cdn\.jsdelivr\.net.*schaledb\.com/)
    expect((await svc.getRoster()).students).toHaveLength(0)
  })
})

describe('원격 응답 제한', () => {
  it('학생 목록이 크기 제한을 넘으면 그 출처는 버리고 다음으로 넘어간다', async () => {
    const big = JSON.stringify(students(150)) + ' '.repeat(10_000)
    stubFetch({ [raw]: () => new Response(big), [schale]: json(students(150)) })
    const roster = await (await service({ listMaxBytes: 8_000 + JSON.stringify(students(150)).length })).syncRoster(() => {})
    expect(roster.source).toBe('schaledb')
  })

  it('학생 목록 응답이 멈추면 시간 제한 뒤 다음 출처로 넘어간다', async () => {
    stubFetch({ [raw]: hang, [jsdelivr]: hang, [schale]: json(students(150)) })
    const roster = await (await service({ listTimeoutMs: 50 })).syncRoster(() => {})
    expect(roster.source).toBe('schaledb')
  })

  it('아이콘이 멈추거나 너무 크면 건너뛰고 명부는 저장한 뒤 빠진 개수를 알려 준다', async () => {
    let n = 0
    stubFetch({ [raw]: json(students(150)) }, (init) => (++n % 2 ? hang(init) : new Response(new Uint8Array(2048))))
    const svc = await service({ iconTimeoutMs: 30, iconMaxBytes: 1024 })
    await expect(svc.syncRoster(() => {})).rejects.toThrow(/아이콘 150개를 받지 못했어요/)
    expect((await svc.getRoster()).students).toHaveLength(150)
  })

  it('아이콘 받기 전체 시간이 다 되면 남은 아이콘은 다음 동기화로 미룬다', async () => {
    const slowIcon = () => new Promise<Response>((r) => setTimeout(() => r(new Response(WEBP)), 5))
    const first = stubFetch({ [raw]: json(students(150)) }, slowIcon)
    const svc = await service({ iconBudgetMs: 30 })
    const err = (await svc.syncRoster(() => {}).catch((e: Error) => e)) as Error
    const left = Number(/아이콘 (\d+)개를 받지 못했어요/.exec(err.message)?.[1])
    expect(left).toBeGreaterThan(0)
    expect(left).toBeLessThan(150)
    // 시간 제한 뒤에는 요청하지 않으므로, 요청한 아이콘은 모두 받은 것이다
    const got = new Set(first.filter(isIcon))
    expect(got.size).toBe(150 - left)
    // 다음 동기화는 이미 받은 아이콘을 다시 요청하지 않는다
    const second = stubFetch({ [raw]: json(students(150)) }, slowIcon)
    await svc.syncRoster(() => {}).catch(() => undefined)
    const again = second.filter(isIcon)
    expect(again.length).toBeGreaterThan(0)
    expect(again.filter((u) => got.has(u))).toEqual([])
  })
})

describe('학생 아이콘 출처', () => {
  const host = (u: string) => new URL(u).host

  it('아이콘도 data 브랜치에서 먼저 받고, 그 파일이 없을 때(404)만 다음 곳에서 받는다', async () => {
    // 10000번만 data 브랜치에 없다
    const calls = stubFetch({ [raw]: json(students(150)) }, (_, url) =>
      url.includes('/10000.webp') && !url.includes('schaledb') ? new Response('not found', { status: 404 }) : new Response(WEBP),
    )
    await (await service()).syncRoster(() => {})
    const icons = calls.filter(isIcon)
    expect(icons.filter((u) => host(u) === 'schaledb.com')).toEqual(['https://schaledb.com/images/student/icon/10000.webp'])
    expect(icons.filter((u) => host(u) === 'raw.githubusercontent.com')).toHaveLength(150)
  })

  it('막힌 곳(시간 초과)은 그 동기화 동안 다시 묻지 않는다', async () => {
    const calls = stubFetch({ [raw]: json(students(150)) }, (init, url) => (host(url) === 'raw.githubusercontent.com' ? hang(init) : new Response(WEBP)))
    const roster = await (await service({ iconTimeoutMs: 30 })).syncRoster(() => {})
    expect(roster.students).toHaveLength(150)
    const icons = calls.filter(isIcon)
    // 동시에 받는 네 개만 막힌 곳을 기다리고, 나머지는 바로 jsDelivr에서 받는다
    expect(icons.filter((u) => host(u) === 'raw.githubusercontent.com').length).toBeLessThanOrEqual(4)
    expect(icons.filter((u) => host(u) === 'cdn.jsdelivr.net')).toHaveLength(150)
    expect(icons.filter((u) => host(u) === 'schaledb.com')).toEqual([])
  })

  it('WebP가 아닌 응답은 저장하지 않고 다음 곳에서 받는다', async () => {
    const calls = stubFetch({ [raw]: json(students(150)) }, (_, url) =>
      host(url) === 'schaledb.com' ? new Response(WEBP) : new Response('<html>blocked</html>', { headers: { 'content-type': 'text/html' } }),
    )
    const roster = await (await service()).syncRoster(() => {})
    expect(roster.students).toHaveLength(150)
    expect(calls.filter((u) => isIcon(u) && host(u) === 'schaledb.com')).toHaveLength(150)
  })
})
