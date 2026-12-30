// 인식 Worker와 주고받는 얇은 클라이언트. Worker는 앱 전체에서 하나만 띄운다.
// - 후보(학생 특징)를 올릴 때마다 세대 번호를 붙여, 늦게 끝난 옛 요청이 새 후보를 덮지 못하게 한다
// - Worker가 죽어 새로 만들면 마지막 후보를 자동으로 다시 올린다
// - 인식 하나가 너무 오래 걸리면(손상·초대형 이미지) Worker를 끊고 오류로 돌려준다

import { platform } from '@platform'
import type { CandidateSpec, RecognizeOutput, WorkerRequest, WorkerResponse } from '../workers/recognize.worker'
import type { Roster, ServerRegion } from '../../../shared/types'
import { dataUrl } from '../../../preload/api'

type Pending = { resolve: (v: WorkerResponse) => void; reject: (e: Error) => void }

const RECOGNIZE_TIMEOUT_MS = 60_000

let worker: Worker | null = null
let nextId = 1
let generation = 0
let lastSpecs: CandidateSpec[] | null = null
const pending = new Map<number, Pending>()

function dropWorker(reason: string): void {
  for (const p of pending.values()) p.reject(new Error(reason))
  pending.clear()
  worker?.terminate()
  worker = null
}

function getWorker(): Worker {
  if (!worker) {
    worker = platform.createRecognizeWorker()
    worker.onmessage = (e: MessageEvent<WorkerResponse>) => {
      const p = pending.get(e.data.reqId)
      if (!p) return
      pending.delete(e.data.reqId)
      if (e.data.type === 'error') p.reject(new Error(e.data.message))
      else p.resolve(e.data)
    }
    worker.onerror = (e) => dropWorker(e.message || '인식 작업이 중단됐어요.')
    // 새로 만든 Worker에는 후보가 없다: 마지막 후보를 먼저 다시 올린다 (메시지는 순서대로 처리된다)
    if (lastSpecs) {
      const reqId = nextId++
      pending.set(reqId, { resolve: () => undefined, reject: () => undefined })
      worker.postMessage({ type: 'candidates', reqId, gen: generation, candidates: lastSpecs } satisfies WorkerRequest)
    }
  }
  return worker
}

function request(msg: WorkerRequest, transfer: Transferable[] = [], timeoutMs?: number): Promise<WorkerResponse> {
  return new Promise((resolve, reject) => {
    const timer = timeoutMs
      ? setTimeout(() => {
          if (!pending.has(msg.reqId)) return
          dropWorker('인식이 너무 오래 걸려서 멈췄어요. 이미지가 손상됐거나 너무 클 수 있어요.')
        }, timeoutMs)
      : null
    pending.set(msg.reqId, {
      resolve: (v) => {
        if (timer) clearTimeout(timer)
        resolve(v)
      },
      reject: (e) => {
        if (timer) clearTimeout(timer)
        reject(e)
      },
    })
    getWorker().postMessage(msg, transfer)
  })
}

/** 서버에 출시된 학생만 후보로 넘긴다 (빈 슬롯 오인을 줄이고 속도도 빠르다) */
export function candidateSpecs(roster: Roster, server: ServerRegion): CandidateSpec[] {
  return roster.students
    .filter((s) => (server === 'jp' ? s.released.jp : s.released.global))
    .map((s) => ({
      key: s.key,
      name: s.name,
      baseName: s.baseName,
      squad: s.squad,
      iconUrls: s.icons.map(dataUrl),
      refUrls: s.refs.map(dataUrl),
    }))
}

/** 후보를 올린다. 더 새 요청이 있으면 이 요청의 결과는 버려지고 { stale: true }를 돌려준다 */
export async function loadCandidates(specs: CandidateSpec[]): Promise<{ loaded: number; missing: string[]; stale: boolean }> {
  const gen = ++generation
  lastSpecs = specs
  const res = await request({ type: 'candidates', reqId: nextId++, gen, candidates: specs })
  if (res.type !== 'candidates') throw new Error('예상하지 못한 응답이에요.')
  return { loaded: res.loaded, missing: res.missing, stale: gen !== generation || res.stale }
}

export async function recognizeBytes(bytes: ArrayBuffer): Promise<RecognizeOutput> {
  // 원본은 해시·재시도에 다시 쓰므로 복사본을 넘긴다
  const copy = bytes.slice(0)
  const res = await request({ type: 'recognize', reqId: nextId++, bytes: copy }, [copy], RECOGNIZE_TIMEOUT_MS)
  if (res.type !== 'recognize') throw new Error('예상하지 못한 응답이에요.')
  return res.output
}
