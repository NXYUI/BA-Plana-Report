// 파일 저장소. 모든 쓰기를 기본 폴더와 미러 폴더 양쪽에 원자적으로(임시 파일 → 이름 바꾸기) 기록한다.
// JSON은 덮어쓰기 전에 직전 판을 .bak으로 남긴다.
// 시작할 때 data.json의 dataId(데이터 묶음)와 revision(저장 횟수)으로 어느 쪽이 최신인지 정해 맞춘다.

import { promises as fs, constants as fsc } from 'node:fs'
import { join, dirname, relative, sep } from 'node:path'
import type { MirrorStatus } from '../shared/types'
import { type Storage, isDataPath, isDataShape } from '../core/storage'

const MARKER = 'data.json'

async function exists(p: string): Promise<boolean> {
  try {
    await fs.access(p, fsc.F_OK)
    return true
  } catch {
    return false
  }
}

async function isValidJson(file: string): Promise<boolean> {
  try {
    JSON.parse(await fs.readFile(file, 'utf8'))
    return true
  } catch {
    return false
  }
}

/** JSON을 덮기 전 직전 판을 .bak으로 남긴다. 직전 판이 이미 깨져 있으면 멀쩡한 .bak을 덮지 않는다 */
async function backupJson(file: string): Promise<void> {
  if (file.endsWith('.json') && (await exists(file)) && (await isValidJson(file))) await fs.copyFile(file, `${file}.bak`)
}

async function atomicWrite(file: string, data: string | Uint8Array): Promise<void> {
  await fs.mkdir(dirname(file), { recursive: true })
  await backupJson(file)
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`
  await fs.writeFile(tmp, data)
  await fs.rename(tmp, file)
}

async function atomicCopy(from: string, to: string): Promise<void> {
  await fs.mkdir(dirname(to), { recursive: true })
  await backupJson(to)
  const tmp = `${to}.${process.pid}.${Date.now()}.tmp`
  await fs.copyFile(from, tmp)
  await fs.rename(tmp, to)
}

export interface DataMeta {
  state: 'missing' | 'corrupt' | 'ok'
  dataId: string | null
  revision: number
}

async function readMetaFile(file: string): Promise<DataMeta> {
  if (!(await exists(file))) return { state: 'missing', dataId: null, revision: 0 }
  try {
    const d: unknown = JSON.parse(await fs.readFile(file, 'utf8'))
    if (!isDataShape(d)) return { state: 'corrupt', dataId: null, revision: 0 }
    return { state: 'ok', dataId: d.dataId ?? null, revision: d.revision ?? 0 }
  } catch {
    return { state: 'corrupt', dataId: null, revision: 0 }
  }
}

const readMeta = (dir: string) => readMetaFile(join(dir, MARKER))

/**
 * src의 내용을 dst에 맞춘다. JSON은 항상 덮어쓰되(덮기 전 멀쩡한 dst를 .bak으로, 임시 파일 → 이름 바꾸기),
 * 이미지 등은 없거나 크기가 다를 때만 복사한다. 임시 파일·.bak·손상본은 옮기지 않는다.
 * 최신 판을 알려 주는 data.json은 맨 마지막에 복사한다: 중간에 실패하면 다음 실행에서 처음부터 다시 맞춘다
 * (먼저 복사해 버리면 판번호만 최신이 되어, 덜 복사된 쪽이 다음 실행 때 최신 쪽을 덮을 수 있다).
 */
async function syncTree(src: string, dst: string): Promise<number> {
  let copied = 0
  // 앱 데이터 파일만 옮긴다 (복원 전 보관 폴더·임시 파일 등은 미러로 복제하지 않는다)
  for (const rel of await walkDataFiles(src)) {
    if (rel === MARKER) continue
    const from = join(src, ...rel.split('/'))
    const to = join(dst, ...rel.split('/'))
    if (!rel.endsWith('.json')) {
      const [s, d] = await Promise.all([fs.stat(from), fs.stat(to).catch(() => null)])
      if (d && d.size === s.size) continue
    }
    await atomicCopy(from, to)
    copied++
  }
  const marker = join(src, MARKER)
  if (await exists(marker)) {
    await atomicCopy(marker, join(dst, MARKER))
    copied++
  }
  return copied
}

/** 데이터 폴더 안 앱 파일 목록 ('/' 구분 상대 경로, isDataPath 통과분만) */
async function walkDataFiles(root: string, dir = root): Promise<string[]> {
  const out: string[] = []
  const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => [])
  for (const e of entries) {
    const full = join(dir, e.name)
    if (e.isDirectory()) out.push(...(await walkDataFiles(root, full)))
    else if (e.isFile()) {
      const rel = relative(root, full).split(sep).join('/')
      if (isDataPath(rel)) out.push(rel)
    }
  }
  return out
}

export class DataStore implements Storage {
  primary: string
  readonly mirror: string
  readonly status: MirrorStatus = { ok: true, lastError: null, restoredFromMirror: false }
  /** 기본 폴더에 쓸 수 없어서 미러만 쓰는 중인지 */
  primaryWritable = true
  private queue: Promise<unknown> = Promise.resolve()

  constructor(primary: string, mirror: string) {
    this.primary = primary
    this.mirror = mirror
  }

  async init(): Promise<void> {
    try {
      await fs.mkdir(this.primary, { recursive: true })
      const probe = join(this.primary, '.write-test')
      await fs.writeFile(probe, 'ok')
      await fs.rm(probe)
    } catch (e) {
      // 읽기 전용 위치(예: Program Files)에서 실행하면 미러를 기본 폴더로 쓴다
      this.primaryWritable = false
      this.status.lastError = `기본 데이터 폴더에 쓸 수 없어 %APPDATA% 폴더만 사용해요: ${(e as Error).message}`
      this.primary = this.mirror
      await fs.mkdir(this.mirror, { recursive: true })
      if ((await readMeta(this.mirror)).state === 'corrupt') await this.recoverCorrupt(this.mirror, '%APPDATA%')
      return
    }

    try {
      // 양쪽 모두 깨진 파일은 먼저 각자의 직전 판(.bak)으로 되돌려 본다. 되돌릴 수 없는 손상본은 이름을 바꿔 남긴다
      let p = await readMeta(this.primary)
      if (p.state === 'corrupt') p = await this.recoverCorrupt(this.primary, '기본 폴더')
      let m = await readMeta(this.mirror)
      if (m.state === 'corrupt') m = await this.recoverCorrupt(this.mirror, '%APPDATA% 미러')

      if (p.state !== 'ok') {
        // 기본 폴더가 비었거나 복구할 수 없으면 미러에서 가져온다 (exe를 새 폴더로 옮긴 경우)
        if (m.state === 'ok') {
          await syncTree(this.mirror, this.primary)
          this.status.restoredFromMirror = true
        }
        return
      }
      if (m.state === 'ok' && m.dataId !== null && p.dataId !== null && m.dataId !== p.dataId) {
        // 다른 위치의 exe가 쓰던 데이터: 지우지 않고 옆으로 옮겨 보관한 뒤 이 데이터로 미러를 다시 만든다
        const keep = `${this.mirror}.other-${m.dataId.slice(0, 8)}-${Date.now()}`
        await fs.rename(this.mirror, keep)
        this.status.lastError = `미러 폴더에 다른 데이터가 있어서 따로 보관했어요: ${keep}`
        await this.mirrorSafely(() => syncTree(this.primary, this.mirror))
        return
      }
      if (m.state === 'ok' && m.revision > p.revision) {
        // 같은 데이터(또는 식별자가 없는 옛 형식)인데 미러가 더 최신: 예) 기본 폴더를 옛 백업으로 되돌린 경우.
        // 덮이는 기본 폴더 쪽 JSON은 .bak으로 남는다
        await syncTree(this.mirror, this.primary)
        this.status.restoredFromMirror = true
        return
      }
      await this.mirrorSafely(() => syncTree(this.primary, this.mirror))
    } catch (e) {
      this.status.ok = false
      this.status.lastError = `데이터 폴더를 맞추지 못했어요: ${(e as Error).message}`
    }
  }

  /** 깨진 data.json은 이름을 바꿔 남겨 두고, 직전 판(.bak)이 멀쩡하면 그것으로 되돌린다 */
  private async recoverCorrupt(dir: string, label: string): Promise<DataMeta> {
    const file = join(dir, MARKER)
    await fs.rename(file, `${file}.corrupt-${Date.now()}`)
    const bak = await readMetaFile(`${file}.bak`)
    if (bak.state === 'ok') {
      await atomicCopy(`${file}.bak`, file)
      this.status.lastError = `${label}의 data.json이 손상돼서 직전 판으로 되돌렸어요.`
      return bak
    }
    this.status.lastError = `${label}의 data.json이 손상됐어요. 손상된 파일은 data.json.corrupt-…로 남겨 뒀어요.`
    return { state: 'missing', dataId: null, revision: 0 }
  }

  private async mirrorSafely(fn: () => Promise<unknown>): Promise<void> {
    if (!this.primaryWritable) return
    try {
      await fn()
      this.status.ok = true
    } catch (e) {
      this.status.ok = false
      this.status.lastError = `%APPDATA% 미러에 쓰지 못했어요: ${(e as Error).message}`
    }
  }

  private enqueue<T>(job: () => Promise<T>): Promise<T> {
    const run = this.queue.then(job, job)
    this.queue = run.catch(() => undefined)
    return run
  }

  resolve(rel: string): string {
    const full = join(this.primary, rel)
    const back = relative(this.primary, full)
    if (back.startsWith('..') || back.includes(`..${sep}`)) throw new Error(`데이터 폴더 밖의 경로예요: ${rel}`)
    return full
  }

  async readJson<T>(rel: string, fallback: T): Promise<T> {
    try {
      return JSON.parse(await fs.readFile(this.resolve(rel), 'utf8')) as T
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return fallback
      throw e
    }
  }

  writeJson(rel: string, value: unknown): Promise<void> {
    return this.writeFile(rel, JSON.stringify(value, null, 2))
  }

  writeFile(rel: string, data: string | Uint8Array): Promise<void> {
    return this.enqueue(async () => {
      await atomicWrite(this.resolve(rel), data)
      await this.mirrorSafely(() => atomicWrite(join(this.mirror, rel), data))
    })
  }

  removeFile(rel: string): Promise<void> {
    return this.enqueue(async () => {
      await fs.rm(this.resolve(rel), { force: true })
      await this.mirrorSafely(() => fs.rm(join(this.mirror, rel), { force: true }))
    })
  }

  async fileExists(rel: string): Promise<boolean> {
    return exists(this.resolve(rel))
  }

  async readFile(rel: string): Promise<Uint8Array | null> {
    try {
      return new Uint8Array(await fs.readFile(this.resolve(rel)))
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null
      throw e
    }
  }

  listFiles(): Promise<string[]> {
    return walkDataFiles(this.primary)
  }

  /**
   * 로그아웃하며 이 기기 기록을 지울 때: 지금 데이터 폴더와 미러에서 지운 기록이 남는 사본을 지운다
   * (직전 판 *.json.bak, 쓰다 남은 *.tmp, 손상본 *.corrupt-…, 복원 전 보관·준비 폴더). 남겨 두면 공용 PC의 다음 사람이 읽을 수 있다.
   * 다른 데이터 묶음을 옮겨 둔 미러 옆 폴더(.other-…)는 건드리지 않는다. 지우지 못한 것이 있으면 끝까지 해 본 뒤 알린다
   */
  purgeHistory(): Promise<void> {
    return this.enqueue(async () => {
      let failed = 0
      for (const dir of [this.primary, this.mirror]) {
        const names = await fs.readdir(dir, { recursive: true }).catch(() => [] as string[])
        const doomed = names.filter(
          (n) => /^(before-restore-|\.restore-staging-)[^\\/]*$/.test(n) || n.endsWith('.json.bak') || n.endsWith('.tmp') || /\.corrupt-\d+$/.test(n),
        )
        for (const n of doomed) await fs.rm(join(dir, n), { recursive: true, force: true }).catch(() => failed++)
      }
      if (failed) throw new Error(`데이터 폴더의 사본 ${failed}개를 지우지 못했어요. 다른 프로그램이 열고 있을 수 있어요. 앱을 닫고 데이터 폴더에서 직접 지워 주세요.`)
    })
  }

  /**
   * 백업 복원. 지금 파일들은 지우지 않고 before-restore-<시각> 폴더로 옮겨 보관한 뒤 새 파일로 바꾼다.
   * 1) 새 파일을 먼저 옆 준비 폴더에 모두 쓴다 — 디스크 부족·잠김은 여기서 걸리고, 지금 데이터는 그대로다
   * 2) 지금 파일을 보관 폴더로, 준비한 파일을 제자리로 옮긴다 (같은 드라이브 안 이름 바꾸기라 빠르고 거의 실패하지 않는다)
   * 2단계에서 실패하면 옮긴 것을 모두 되돌린다. 미러는 기본 폴더가 바뀐 뒤 같은 내용으로 다시 만든다.
   */
  replaceAll(files: Map<string, Uint8Array>): Promise<string | null> {
    return this.enqueue(async () => {
      for (const rel of files.keys()) this.resolve(rel) // 경로 검사
      const stamp = new Date().toISOString().replace(/[:.]/g, '-')
      const staging = join(this.primary, `.restore-staging-${stamp}`)
      const keep = join(this.primary, `before-restore-${stamp}`)
      // data.json은 마지막에: 중간에 실패해도 "최신 판"으로 오인되지 않게
      const ordered = [...files.keys()].sort((a, b) => (a === MARKER ? 1 : b === MARKER ? -1 : 0))

      try {
        for (const rel of ordered) {
          const to = join(staging, ...rel.split('/'))
          await fs.mkdir(dirname(to), { recursive: true })
          await fs.writeFile(to, files.get(rel)!)
        }
      } catch (e) {
        await fs.rm(staging, { recursive: true, force: true }).catch(() => undefined)
        throw new Error(`복원할 파일을 쓰지 못했어요 (지금 데이터는 그대로예요): ${(e as Error).message}`)
      }

      // 직전 판(.bak)도 함께 옮긴다. 남겨 두면 새 data.json이 손상됐을 때 복원 전 데이터로 "복구"해 버린다
      const baks = (await fs.readdir(this.primary)).filter((n) => /^(data|roster|settings)\.json\.bak$/.test(n))
      const current = [...(await walkDataFiles(this.primary)), ...baks]
      const moved: string[] = []
      const placed: string[] = []
      const move = async (from: string, to: string) => {
        await fs.mkdir(dirname(to), { recursive: true })
        await fs.rename(from, to)
      }
      try {
        for (const rel of current) {
          await move(this.resolve(rel), join(keep, ...rel.split('/')))
          moved.push(rel)
        }
        for (const rel of ordered) {
          await move(join(staging, ...rel.split('/')), this.resolve(rel))
          placed.push(rel)
        }
      } catch (e) {
        // 되돌리기: 제자리에 놓은 새 파일을 치우고 보관한 파일을 다시 놓는다
        for (const rel of placed) await fs.rm(this.resolve(rel), { force: true }).catch(() => undefined)
        for (const rel of moved) await move(join(keep, ...rel.split('/')), this.resolve(rel)).catch(() => undefined)
        await fs.rm(staging, { recursive: true, force: true }).catch(() => undefined)
        await fs.rm(keep, { recursive: true, force: true }).catch(() => undefined)
        throw new Error(`복원하지 못하고 원래 데이터로 되돌렸어요: ${(e as Error).message}`)
      }
      await fs.rm(staging, { recursive: true, force: true }).catch(() => undefined)

      await this.mirrorSafely(async () => {
        for (const rel of await walkDataFiles(this.mirror)) await fs.rm(join(this.mirror, rel), { force: true })
        for (const name of ['data.json.bak', 'roster.json.bak', 'settings.json.bak']) await fs.rm(join(this.mirror, name), { force: true })
        for (const rel of ordered) await atomicWrite(join(this.mirror, rel), files.get(rel)!)
      })
      return current.length ? keep : null
    })
  }
}
