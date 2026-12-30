// 웹 저장소: 데이터 폴더의 파일들을 IndexedDB 한 곳(키 = 상대 경로, 값 = 바이트)에 둔다.
// 서비스 워커(web/sw.js)도 같은 DB를 열어 /ba-data/ 이미지를 내주므로, 이름·버전·업그레이드 내용을 바꾸면 그쪽도 함께 바꾼다.
// (tests/web-storage.test.ts가 두 곳이 같은지 확인한다)

import { isDataPath, type Storage } from '../../../core/storage'

export const DB_NAME = 'ba-plana-report'
export const DB_VERSION = 1
export const FILES = 'files'

const encoder = new TextEncoder()
const decoder = new TextDecoder()

function promised<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error ?? new Error('IndexedDB 요청이 실패했어요.'))
  })
}

function done(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve()
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB 저장이 취소됐어요.'))
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB 저장에 실패했어요.'))
  })
}

/** 저장 공간이 모자라면 알아듣기 쉬운 말로 바꾼다 */
function friendly(e: unknown): Error {
  const err = e instanceof Error ? e : new Error(String(e))
  if (err.name === 'QuotaExceededError') return new Error('브라우저 저장 공간이 모자라요. 백업 파일을 만든 뒤 오래된 시즌을 지우거나, 브라우저의 저장 공간을 늘려 주세요.')
  return err
}

/** 이미 시작한 요청이 있어도 커밋되지 않게 트랜잭션을 취소한다 (put이 동기 예외를 던진 경우 등) */
function abortQuietly(tx: IDBTransaction): void {
  try {
    tx.abort()
  } catch {
    /* 이미 끝났거나 취소됨 */
  }
}

/** 다른 뷰의 일부(subarray)를 그대로 넣으면 원본 버퍼 전체가 저장되므로 딱 맞는 사본으로 바꾼다 */
function tight(data: Uint8Array): Uint8Array {
  return data.byteOffset === 0 && data.byteLength === data.buffer.byteLength ? data : data.slice()
}

export function openDb(factory: IDBFactory = indexedDB): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = factory.open(DB_NAME, DB_VERSION)
    req.onupgradeneeded = () => {
      const db = req.result
      if (!db.objectStoreNames.contains(FILES)) db.createObjectStore(FILES)
    }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error ?? new Error('브라우저 저장소(IndexedDB)를 열지 못했어요.'))
    req.onblocked = () => reject(new Error('다른 탭이 옛 버전의 저장소를 쓰고 있어요. 다른 탭을 닫고 다시 시도해 주세요.'))
  })
}

export class IdbStorage implements Storage {
  private constructor(private db: IDBDatabase) {
    // 새 버전이 DB를 올리려 하면 막지 않고 닫는다 (이 탭은 새로고침이 필요해진다)
    db.onversionchange = () => db.close()
  }

  static async open(factory?: IDBFactory): Promise<IdbStorage> {
    return new IdbStorage(await openDb(factory))
  }

  private store(mode: IDBTransactionMode): { tx: IDBTransaction; files: IDBObjectStore } {
    const tx = this.db.transaction(FILES, mode)
    return { tx, files: tx.objectStore(FILES) }
  }

  private check(rel: string): void {
    if (!isDataPath(rel)) throw new Error(`앱 데이터가 아닌 경로예요: ${rel}`)
  }

  async readFile(rel: string): Promise<Uint8Array | null> {
    const v = await promised(this.store('readonly').files.get(rel))
    if (v === undefined) return null
    return v instanceof Uint8Array ? v : new Uint8Array(v as ArrayBuffer)
  }

  async readJson<T>(rel: string, fallback: T): Promise<T> {
    const bytes = await this.readFile(rel)
    return bytes ? (JSON.parse(decoder.decode(bytes)) as T) : fallback
  }

  writeJson(rel: string, value: unknown): Promise<void> {
    return this.writeFile(rel, JSON.stringify(value))
  }

  async writeFile(rel: string, data: string | Uint8Array): Promise<void> {
    this.check(rel)
    const { tx, files } = this.store('readwrite')
    const finished = done(tx)
    try {
      files.put(typeof data === 'string' ? encoder.encode(data) : tight(data), rel)
    } catch (e) {
      abortQuietly(tx)
      await finished.catch(() => undefined)
      throw friendly(e)
    }
    await finished.catch((e: unknown) => {
      throw friendly(e)
    })
  }

  async removeFile(rel: string): Promise<void> {
    const { tx, files } = this.store('readwrite')
    files.delete(rel)
    await done(tx)
  }

  async fileExists(rel: string): Promise<boolean> {
    return (await promised(this.store('readonly').files.count(rel))) > 0
  }

  async listFiles(): Promise<string[]> {
    const keys = await promised(this.store('readonly').files.getAllKeys())
    return keys.filter((k): k is string => typeof k === 'string' && isDataPath(k))
  }

  /**
   * 한 트랜잭션으로 비우고 채운다: 중간에 실패하면 트랜잭션을 취소해 아무것도 바뀌지 않는다.
   * (put이 동기 예외를 던지면 앞서 넣은 clear·put이 그대로 커밋되므로 반드시 abort한다.) 웹은 이전 데이터를 따로 보관하지 않는다
   */
  async replaceAll(files: Map<string, Uint8Array>): Promise<string | null> {
    for (const rel of files.keys()) this.check(rel)
    const { tx, files: store } = this.store('readwrite')
    const finished = done(tx)
    try {
      store.clear()
      for (const [rel, data] of files) store.put(tight(data), rel)
    } catch (e) {
      abortQuietly(tx)
      await finished.catch(() => undefined)
      throw friendly(e)
    }
    await finished.catch((e: unknown) => {
      throw friendly(e)
    })
    return null
  }
}
