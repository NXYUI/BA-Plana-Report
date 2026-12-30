// 웹 저장소(IndexedDB)가 Electron 파일 저장소와 같은 계약을 지키는지, 서비스 워커와 같은 DB·경로 규칙을 쓰는지.

import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { DB_NAME, DB_VERSION, FILES, IdbStorage } from '../src/renderer/src/platform/idb'
import { AppService, type NewBattle } from '../src/core/service'
import { isImagePath } from '../src/core/storage'
import type { BattleSide } from '../src/shared/types'

const fresh = () => IdbStorage.open(new IDBFactory())

const side = (role: 'attack' | 'defense', outcome: 'win' | 'lose', keys: string[]): BattleSide => ({
  role,
  outcome,
  slots: keys.map((k, i) => ({ studentKey: k, damage: i })),
})
const battle = (seasonId: string, label: string): NewBattle => ({
  seasonId,
  fileHash: createHash('sha256').update(label).digest('hex'),
  panelHash: '',
  left: side('attack', 'win', ['1', '2', '3', '4', '5', '6']),
  right: side('defense', 'lose', ['7', '8', '9', '10', '11', '12']),
})

describe('IndexedDB 저장소', () => {
  it('JSON과 바이트를 읽고 쓰고, 없는 파일은 기본값/null', async () => {
    const s = await fresh()
    expect(await s.readJson('data.json', { empty: true })).toEqual({ empty: true })
    expect(await s.readFile('icons/1.webp')).toBeNull()
    await s.writeJson('settings.json', { a: 1 })
    await s.writeFile('icons/1.webp', new Uint8Array([1, 2, 3]))
    expect(await s.readJson('settings.json', null)).toEqual({ a: 1 })
    expect(await s.readFile('icons/1.webp')).toEqual(new Uint8Array([1, 2, 3]))
    expect(await s.fileExists('icons/1.webp')).toBe(true)
    await s.removeFile('icons/1.webp')
    expect(await s.fileExists('icons/1.webp')).toBe(false)
  })

  it('앱 데이터가 아닌 경로에는 쓰지 않는다', async () => {
    const s = await fresh()
    for (const rel of ['../x.json', 'notes.txt', 'icons/a.webp', 'refs/1/../../data.json']) {
      await expect(s.writeFile(rel, 'x'), rel).rejects.toThrow(/앱 데이터가 아닌/)
    }
  })

  it('큰 버퍼의 일부(subarray)를 넣어도 그 부분만 저장한다', async () => {
    const s = await fresh()
    const big = new Uint8Array(1000).fill(7)
    await s.writeFile('icons/2.webp', big.subarray(10, 13))
    const back = await s.readFile('icons/2.webp')
    expect(back?.byteLength).toBe(3)
    expect(back?.buffer.byteLength).toBe(3)
  })

  it('replaceAll은 통째로 바꾼다', async () => {
    const s = await fresh()
    await s.writeFile('icons/1.webp', new Uint8Array([1]))
    await s.writeJson('data.json', { seasons: [], battles: [] })
    const kept = await s.replaceAll(new Map([['icons/9.webp', new Uint8Array([9])]]))
    expect(kept).toBeNull()
    expect((await s.listFiles()).sort()).toEqual(['icons/9.webp'])
  })

  it('replaceAll 도중 put이 예외를 던지면 트랜잭션을 취소해 아무것도 바뀌지 않는다', async () => {
    const s = await fresh()
    await s.writeJson('data.json', { seasons: [], battles: [] })
    await s.writeFile('icons/1.webp', new Uint8Array([1]))
    const real = IDBObjectStore.prototype.put
    let calls = 0
    IDBObjectStore.prototype.put = function (this: IDBObjectStore, ...args: Parameters<IDBObjectStore['put']>) {
      if (++calls === 2) throw new DOMException('cannot clone', 'DataCloneError')
      return real.apply(this, args)
    }
    try {
      await expect(s.replaceAll(new Map([['icons/7.webp', new Uint8Array([7])], ['icons/8.webp', new Uint8Array([8])]]))).rejects.toThrow()
    } finally {
      IDBObjectStore.prototype.put = real
    }
    expect((await s.listFiles()).sort()).toEqual(['data.json', 'icons/1.webp'])
  })

  it('공통 코어를 그대로 돌릴 수 있다: 저장·중복·백업 왕복', async () => {
    const service = new AppService(await fresh())
    const season = await service.createSeason('시즌 1')
    const first = await service.saveBattle(battle(season.id, 'a'), new Uint8Array([0xff, 0xd8, 0xff]))
    expect(first.record).toBeTruthy()
    expect((await service.saveBattle(battle(season.id, 'a'), null)).duplicate).toBe('file')

    const zip = await service.exportBackup('web-test')
    const other = new AppService(await fresh())
    const r = await other.importBackup(zip)
    expect(r).toEqual({ battles: 1, previousSavedTo: null })
    const restored = await other.getData()
    expect(restored.battles[0].id).toBe(first.record!.id)
    expect(restored.battles[0].image).toBe(first.record!.image)
  })
})

describe('서비스 워커와 화면이 같은 규칙을 쓴다', () => {
  const sw = readFileSync('web/sw.js', 'utf8')

  it('DB 이름·버전·저장소 이름이 같다', () => {
    expect(sw).toContain(`const DB_NAME = '${DB_NAME}'`)
    expect(sw).toContain(`const DB_VERSION = ${DB_VERSION}`)
    expect(sw).toContain(`const FILES = '${FILES}'`)
  })

  it('이미지로 내주는 경로 규칙이 core/storage.ts와 같다', () => {
    const body = /const IMAGE_PATHS = \[([\s\S]*?)\]\n/.exec(sw)?.[1]
    expect(body).toBeTruthy()
    // eslint 없이 정규식 배열을 그대로 평가해 같은 입력에 같은 답을 내는지 본다
    const swPaths = new Function(`return [${body}]`)() as RegExp[]
    const swIsImage = (rel: string) => swPaths.some((re) => re.test(rel))
    const samples = [
      'icons/10098.webp',
      'icons/abc.webp',
      'refs/10098/0f8fad5b-d9cb-469f-a165-70867728950e-left-0.png',
      'refs/1/0f8fad5b-d9cb-469f-a165-70867728950e.png',
      'refs/1/../../data.json',
      'battles/0f8fad5b-d9cb-469f-a165-70867728950e.jpg',
      'battles/x.jpg',
      'skill-icons/COMMON_SKILLICON_FAN.webp',
      'portraits/10000.webp',
      'portraits/../data.json',
      'student-bond.json',
      'duty.json',
      'data.json',
      'roster.json',
      'settings.json',
      '../secret.png',
    ]
    for (const rel of samples) expect(swIsImage(rel), rel).toBe(isImagePath(rel))
  })
})
