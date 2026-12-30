// 웹: 브라우저 안에서 공통 코어(AppService)를 IndexedDB 저장소로 돌린다.
// - 저장된 이미지(/ba-data/…)는 서비스 워커(web/sw.js)가 IndexedDB에서 꺼내 준다 → 화면과 인식 Worker가 같은 주소를 쓴다
// - 같은 데이터를 두 탭이 동시에 고치지 않도록 한 탭에서만 연다 (Web Locks)
// - 인식 Worker는 같은 출처 파일로 띄워 서비스 워커가 그 요청도 맡게 한다

import { setDataUrlBase } from '../../../preload/api'
import { IdbStorage } from './idb'
import { createWebApi } from './webApi'
import type { Platform } from './types'

const BASE = import.meta.env.BASE_URL
const TAB_LOCK = 'ba-plana-report-data'

let setup: Promise<void> | null = null
let lockHeld = false

function checkSupport(): void {
  const missing: string[] = []
  if (!window.isSecureContext) missing.push('보안 연결(HTTPS)')
  if (!('indexedDB' in window)) missing.push('IndexedDB')
  if (!('serviceWorker' in navigator)) missing.push('서비스 워커')
  if (typeof OffscreenCanvas === 'undefined') missing.push('OffscreenCanvas')
  if (!crypto?.subtle) missing.push('Web Crypto')
  if (missing.length) {
    throw new Error(`이 브라우저에서는 쓸 수 없어요 (${missing.join(', ')} 필요). 최신 Chrome·Edge·Firefox·Safari에서 열어 주세요. 사생활 보호 창에서는 저장소가 막힐 수 있어요.`)
  }
}

/** 이 탭이 데이터를 맡는다. 다른 탭이 이미 열려 있으면 실패 → 다시 시도 화면 */
async function holdTabLock(): Promise<void> {
  if (lockHeld || !navigator.locks) return
  const acquired = await new Promise<boolean>((resolve) => {
    navigator.locks
      .request(TAB_LOCK, { ifAvailable: true }, (lock) => {
        if (!lock) {
          resolve(false)
          return
        }
        resolve(true)
        // 탭이 닫힐 때까지 쥐고 있는다
        return new Promise<void>(() => undefined)
      })
      .catch(() => resolve(false))
  })
  if (!acquired) throw new Error('BA Plana Report가 이미 다른 탭에서 열려 있어요. 기록이 엇갈리지 않도록 한 번에 한 탭에서만 쓸 수 있어요. 다른 탭을 닫고 다시 시도해 주세요.')
  lockHeld = true
}

const SW_TIMEOUT_MS = 15_000

function withTimeout<T>(p: Promise<T>, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), SW_TIMEOUT_MS)
    p.then(
      (v) => {
        clearTimeout(timer)
        resolve(v)
      },
      (e: unknown) => {
        clearTimeout(timer)
        reject(e)
      },
    )
  })
}

/** 서비스 워커가 이 화면을 맡을 때까지 기다린다 (그 전에는 /ba-data/ 이미지가 보이지 않는다) */
async function serviceWorkerReady(): Promise<void> {
  const sw = navigator.serviceWorker
  const reg = await sw.register(`${BASE}sw.js`, { scope: BASE })
  // 설치·활성화가 끝나지 않으면 sw.ready는 영원히 기다리므로 시간 제한을 둔다 (실패하면 다시 시도 화면)
  const active = await withTimeout(sw.ready, '서비스 워커를 켜지 못했어요. 새로고침해 주세요. 계속되면 브라우저의 사이트 데이터 설정을 확인해 주세요.')
  if (!sw.controller) {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('서비스 워커가 화면을 맡지 못했어요. 새로고침해 주세요.')), 10_000)
      sw.addEventListener(
        'controllerchange',
        () => {
          clearTimeout(timer)
          resolve()
        },
        { once: true },
      )
      // 이미 켜져 있던 워커는 activate가 다시 오지 않으므로 직접 맡아 달라고 한다 (강력 새로고침 직후 등)
      active.active?.postMessage({ type: 'claim' })
    })
  }
  void reg.update().catch(() => undefined)
}

async function start(): Promise<void> {
  checkSupport()
  await holdTabLock()
  await serviceWorkerReady()
  const storage = await IdbStorage.open()
  setDataUrlBase(new URL(`${BASE}ba-data/`, location.origin).href)
  window.api = createWebApi(storage)
}

export const platform: Platform = {
  init() {
    setup ??= start().catch((e: unknown) => {
      setup = null
      throw e
    })
    return setup
  },
  createRecognizeWorker: () => new Worker(new URL('../workers/recognize.worker.ts', import.meta.url), { type: 'module', name: 'recognize' }),
}
