// OCR (웹). Electron과 같은 tesseract.js를 브라우저에서 돌린다: 학생 이름(한국어)과 상대 닉네임(한국어·영어 따로).
// 작업 스레드·엔진(WASM)·학습 데이터는 모두 이 사이트에 함께 올린 파일을 쓴다 (외부 CDN에서 코드를 받지 않는다).
// 처음 쓸 때 한 번만 불러오고, 실패하면 null을 돌린다. 읽은 글자는 어디에도 보내지 않는다.

import type Tesseract from 'tesseract.js'
import type { OcrRead } from '../../../preload/api'

/** vite.web.config.ts가 tesseract 파일을 복사해 두는 곳 (버전이 경로에 들어 있어 오래 캐시해도 된다) */
const base = new URL(`${import.meta.env.BASE_URL}${__TESSERACT_DIR__}/`, location.origin).href

/** 학생 이름은 한국어, 닉네임은 한국어+영어 한 모델과 한국어만 (src/main/ocr.ts와 같다) */
type Lang = 'kor' | 'kor+eng'
const workers = new Map<Lang, Promise<Tesseract.Worker>>()

function getWorker(lang: Lang): Promise<Tesseract.Worker> {
  let w = workers.get(lang)
  if (!w) {
    w = (async () => {
      const { default: T } = await import('tesseract.js/dist/tesseract.esm.min.js')
      const worker = await T.createWorker(lang, T.OEM.LSTM_ONLY, {
        workerPath: `${base}worker.min.js`,
        // blob Worker 대신 같은 출처 파일로 띄운다 (CSP worker-src 'self', 응답 헤더의 CSP가 그대로 적용됨)
        workerBlobURL: false,
        corePath: `${base}core`,
        langPath: `${base}lang`,
        gzip: true,
        // 학습 데이터는 브라우저 HTTP 캐시에 맡긴다 (따로 IndexedDB에 두지 않음)
        cacheMethod: 'none',
      })
      await worker.setParameters({ tessedit_pageseg_mode: T.PSM.SINGLE_LINE })
      return worker
    })()
    w.catch(() => workers.delete(lang))
    workers.set(lang, w)
  }
  return w
}

async function read(lang: Lang, png: Uint8Array): Promise<OcrRead | null> {
  try {
    const w = await getWorker(lang)
    const { data } = await w.recognize(new Blob([png as BlobPart], { type: 'image/png' }))
    const text = data.text.replace(/\s+/g, ' ').trim()
    return text ? { text, confidence: data.confidence } : null
  } catch {
    return null
  }
}

/** 학생 이름 한 줄 (공백 없이) */
export async function ocrLine(png: Uint8Array): Promise<string | null> {
  const r = await read('kor', png)
  return r ? r.text.replace(/\s+/g, '') || null : null
}

/** 상대 닉네임 한 줄: 한국어+영어 모델과 한국어 모델로 차례로 읽는다 */
export async function ocrNickname(png: Uint8Array): Promise<{ mixed: OcrRead | null; kor: OcrRead | null }> {
  const mixed = await read('kor+eng', png)
  const kor = await read('kor', png)
  return { mixed, kor }
}
