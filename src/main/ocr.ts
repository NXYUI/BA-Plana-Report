// OCR (Electron). 학생 이름은 초상화 점수가 애매한 칸에만 보조로, 상대 닉네임은 상대 정리에서 내가 붙인 상대 이름과 맞춰 볼 때 쓴다.
// 학습 데이터(한국어·영어)는 앱에 함께 넣어 두고 그 폴더에서 읽는다. 실행 중에 내려받지 않고, 읽은 글자는 어디에도 보내지 않는다.
// 실패하면 null을 돌려준다 (학생 이름은 초상화 결과만, 닉네임은 직접 고르기로).

import { createWorker, PSM, type Worker } from 'tesseract.js'
import type { OcrRead } from '../preload/api'

/** 학생 이름은 한국어, 닉네임은 한국어+영어 한 모델(한글·영문 닉네임 모두)과 한국어만(긴 한글 닉네임 보조) */
type Lang = 'kor' | 'kor+eng'
const workers = new Map<Lang, Promise<Worker>>()

function getWorker(lang: Lang, langPath: string): Promise<Worker> {
  let w = workers.get(lang)
  if (!w) {
    w = (async () => {
      const worker = await createWorker(lang, 1, { langPath, cacheMethod: 'none', gzip: true })
      await worker.setParameters({ tessedit_pageseg_mode: PSM.SINGLE_LINE })
      return worker
    })()
    w.catch(() => workers.delete(lang))
    workers.set(lang, w)
  }
  return w
}

async function read(lang: Lang, png: Uint8Array, langPath: string): Promise<OcrRead | null> {
  try {
    const w = await getWorker(lang, langPath)
    const { data } = await w.recognize(Buffer.from(png))
    const text = data.text.replace(/\s+/g, ' ').trim()
    return text ? { text, confidence: data.confidence } : null
  } catch {
    return null
  }
}

/** 학생 이름 한 줄 (공백 없이) */
export async function ocrLine(png: Uint8Array, langPath: string): Promise<string | null> {
  const r = await read('kor', png, langPath)
  return r ? r.text.replace(/\s+/g, '') || null : null
}

/**
 * 상대 닉네임 한 줄: 한국어+영어 모델과 한국어 모델로 따로 읽어 둘 다 돌려준다 (어느 쪽이 맞는지는 상대 이름과 맞춰 보며 고른다).
 * 내 기록 30장 실측: 한국어+영어가 28장(영문 포함) 정확, 정확할 때 신뢰도 대부분 84~93. 영어만으로는 한글을 못 읽어 쓰지 않는다
 */
export async function ocrNickname(png: Uint8Array, langPaths: { kor: string; korEng: string }): Promise<{ mixed: OcrRead | null; kor: OcrRead | null }> {
  // 한 작업 스레드씩 차례로 (동시에 돌리면 메모리만 더 쓴다)
  const mixed = await read('kor+eng', png, langPaths.korEng)
  const kor = await read('kor', png, langPaths.kor)
  return { mixed, kor }
}

export async function disposeOcr(): Promise<void> {
  const all = [...workers.values()]
  workers.clear()
  await Promise.all(all.map(async (w) => (await w).terminate().catch(() => undefined)))
}
