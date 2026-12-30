// Electron: preload가 내놓은 다리(window.baDesktop)로 window.api를 조립한다.
// - 계정 동기화 엔진(platform/cloud.ts)은 웹과 같은 코드를 여기 렌더러에서 돌린다. 서버 요청·로그인 창·데이터 적용은 메인이 맡는다
// - 기록을 바꾸는 호출 뒤에는 동기화를 예약하고, 백업 복원은 동기화를 멈춘 채로 한다 (웹 webApi.ts와 같은 규칙)
// 작업 스레드는 인라인(blob)으로 만든다. file://로 연 화면에서 별도 파일 Worker는 막히기 쉽기 때문이다.

import RecognizeWorker from '../workers/recognize.worker?worker&inline'
import type { BaApi, CloudFetchResult, DesktopBridge } from '../../../preload/api'
import { createCloud, type CloudEnv } from './cloud'
import type { Platform } from './types'

/** 기록을 바꾸는 호출 (뒤에 동기화를 예약한다). 이미지·당번처럼 기기에만 두는 것은 빠진다 */
const CHANGES = [
  'saveSettings',
  'syncRoster',
  'updateStudent',
  'createSeason',
  'renameSeason',
  'deleteSeason',
  'ensureScratchSeason',
  'moveSeasonBattles',
  'grantBond',
  'saveSquad',
  'deleteSquad',
  'saveOpponent',
  'deleteOpponent',
  'mergeOpponents',
  'linkBattle',
  'linkBattles',
  'applyLinks',
  'resetStudentAliases',
  'updateBattle',
  'updateStudentKeys',
  'deleteBattle',
] as const satisfies ReadonlyArray<keyof BaApi>

let setup: Promise<void> | null = null

/**
 * 데이터 폴더마다 다른 이름: 폴더를 옮기거나 여러 폴더를 쓸 때 동기화 상태가 섞이지 않게 (Windows 경로는 대소문자를 가리지 않는다).
 * 같은 자리에 다른 데이터(다른 dataId)가 들어오는 것은 CloudEnv.datasetTag로 동기화할 때마다 확인한다
 */
async function datasetId(path: string): Promise<string> {
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(path.toLowerCase())))
  return [...hash.slice(0, 8)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

function toResponse(r: CloudFetchResult): Response {
  const empty = r.status === 204 || r.status === 205 || r.status === 304
  return new Response(empty ? null : (r.body as BodyInit), { status: r.status, headers: r.contentType ? { 'Content-Type': r.contentType } : {} })
}

async function start(): Promise<void> {
  const bridge = window.baDesktop
  if (!bridge) throw new Error('앱을 준비하지 못했어요. 다시 실행해 주세요.')
  const base = bridge.api
  const info = await base.getInfo()
  const id = await datasetId(info.paths?.primary ?? '')
  const env: CloudEnv = {
    async fetch(path, init) {
      if (init.body !== undefined && init.body !== null && typeof init.body !== 'string') throw new Error('지원하지 않는 요청이에요.')
      const headers = Object.fromEntries(new Headers(init.headers).entries())
      return toResponse(await bridge.cloud.request(path, { method: init.method ?? 'GET', headers, body: init.body ?? null }))
    },
    login: () => bridge.cloud.login(),
    cancelLogin: () => void bridge.cloud.cancelLogin(),
    takeLoginResult: () => null,
    afterSignOut: () => bridge.cloud.clear(),
    metaDb: `ba-plana-report-sync:${id}`,
    vaultDb: `ba-plana-report-vault:${id}`,
    lastSyncKey: `ba.lastSyncedAt:${id}`,
    // 복원·폴더 바꿔치기로 바뀔 수 있으므로 동기화할 때마다 묻는다
    datasetTag: async () => (await base.getInfo()).dataId,
    deviceName: 'PC 앱 · Windows',
    // 서버와 앱의 동기화 판이 정확히 같아야 한다. 앱은 새로고침으로 바뀌지 않는다
    outdatedMessage: '동기화 방식이 바뀌었어요. 새 버전의 앱을 내려받으면 다시 동기화돼요. 이 PC의 기록은 그대로 있어요.',
  }
  const { cloud, hooks } = createCloud(bridge.cloud, env)

  const api: BaApi = {
    ...base,
    platform: 'electron',
    cloud,
    saveBattle: async (input, imageJpeg, force) => {
      const r = await base.saveBattle(input, imageJpeg, force)
      if (r.record) hooks.noteLocalChange()
      return r
    },
    ownUsedStudents: async () => {
      const s = await base.ownUsedStudents()
      if (s) hooks.noteLocalChange()
      return s
    },
    importBackup: async (zip) => {
      // 복원한 내용에 없다고 서버 기록을 지우지 않도록, 바꾸기 전에 동기화를 멈추고 다음 동기화를 병합 모드로 표시한다
      try {
        await hooks.prepareRestore()
        const r = await base.importBackup(zip)
        await hooks.restored()
        return r
      } finally {
        hooks.finishRestore()
      }
    },
  }
  const methods = api as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>
  for (const name of CHANGES) {
    const fn = base[name] as (...args: unknown[]) => Promise<unknown>
    methods[name] = async (...args) => {
      const v = await fn(...args)
      hooks.noteLocalChange()
      return v
    }
  }
  window.api = api
}

export const platform: Platform = {
  init() {
    setup ??= start().catch((e: unknown) => {
      setup = null
      throw e
    })
    return setup
  },
  createRecognizeWorker: () => new RecognizeWorker(),
}

declare global {
  interface Window {
    /** preload가 내놓은 다리 (Electron만) */
    baDesktop?: DesktopBridge
  }
}
