// 웹 버전 빌드 (Cloudflare Pages 등 정적 호스팅용). Electron과 같은 화면 코드를 쓰고 '@platform'만 웹 구현으로 바꾼다.
//   npm run dev:web    개발 서버
//   npm run build:web  dist-web/ 에 결과물 (_headers 포함)
// 정적 파일은 .web-public/ 에 모아 publicDir로 쓴다: 공용 아이콘, 서비스 워커, OCR 작업 스레드·엔진·한국어 데이터.

import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import { cspPlugin, webHeaders, webSecurityHeaders } from './csp.config'

const pkg = JSON.parse(readFileSync('package.json', 'utf8')) as { version: string }
const tesseractVersion = (JSON.parse(readFileSync('node_modules/tesseract.js/package.json', 'utf8')) as { version: string }).version
const coreVersion = (JSON.parse(readFileSync('node_modules/tesseract.js-core/package.json', 'utf8')) as { version: string }).version
/** 한국어 학습 데이터 (@tesseract.js-data/kor의 폴더 이름이 데이터 버전) */
const korDataDir = 'node_modules/@tesseract.js-data/kor/4.0.0_best_int'
const engDataDir = 'node_modules/@tesseract.js-data/eng/4.0.0_best_int'
/** 작업 스레드·엔진·학습 데이터 버전이 모두 경로에 들어가므로 _headers에서 오래 캐시해도 안전하다 */
const tesseractDir = `tesseract/${tesseractVersion}-core${coreVersion}-kor${korDataDir.split('/').pop()}-eng${engDataDir.split('/').pop()}`

const publicDir = resolve('.web-public')

/** 크기가 다를 때만 복사 (개발 서버를 켤 때마다 수 MB를 다시 쓰지 않게) */
function copyIfChanged(from: string, to: string): void {
  if (existsSync(to) && statSync(to).size === statSync(from).size) return
  mkdirSync(dirname(to), { recursive: true })
  cpSync(from, to)
}

/** .web-public/ 준비. OCR은 LSTM 전용 엔진만 쓰므로(OEM 1) 그 세 가지(일반·SIMD·relaxed SIMD)만 올린다 */
function webAssets(): Plugin {
  return {
    name: 'ba-web-assets',
    config() {
      // 예전 버전 OCR 폴더는 지운다
      const tess = join(publicDir, 'tesseract')
      if (existsSync(tess)) {
        for (const name of readdirSync(tess)) {
          if (`tesseract/${name}` !== tesseractDir) rmSync(join(tess, name), { recursive: true, force: true })
        }
      }
      cpSync('src/renderer/public', publicDir, { recursive: true })
      cpSync('web/sw.js', join(publicDir, 'sw.js'))
      cpSync('web/privacy.html', join(publicDir, 'privacy.html'))
      copyIfChanged('node_modules/tesseract.js/dist/worker.min.js', join(publicDir, tesseractDir, 'worker.min.js'))
      for (const variant of ['lstm', 'simd-lstm', 'relaxedsimd-lstm']) {
        const file = `tesseract-core-${variant}.wasm.js`
        copyIfChanged(join('node_modules/tesseract.js-core', file), join(publicDir, tesseractDir, 'core', file))
      }
      copyIfChanged(join(korDataDir, 'kor.traineddata.gz'), join(publicDir, tesseractDir, 'lang', 'kor.traineddata.gz'))
      copyIfChanged(join(engDataDir, 'eng.traineddata.gz'), join(publicDir, tesseractDir, 'lang', 'eng.traineddata.gz'))
    },
  }
}

/** Cloudflare Pages가 읽는 보안·캐시 헤더 */
function pagesHeaders(): Plugin {
  return {
    name: 'ba-pages-headers',
    apply: 'build',
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: '_headers', source: webHeaders() })
    },
  }
}

export default defineConfig({
  root: resolve('src/renderer'),
  base: '/',
  publicDir,
  plugins: [webAssets(), react(), cspPlugin('web'), pagesHeaders()],
  resolve: { alias: { '@platform': resolve('src/renderer/src/platform/web.ts') } },
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version),
    __TESSERACT_DIR__: JSON.stringify(tesseractDir),
  },
  worker: { format: 'es' },
  build: {
    outDir: resolve('dist-web'),
    emptyOutDir: true,
    target: 'es2022',
    // Pretendard 가변 글꼴(2MB)은 한 파일로 둔다
    chunkSizeWarningLimit: 1500,
  },
  server: { port: 5180, strictPort: true },
  // 미리보기는 배포(_headers)와 같은 보안 헤더로 띄워, CSP 아래에서도 작업 스레드·OCR이 도는지 확인할 수 있게 한다
  preview: { port: 5181, strictPort: true, headers: webSecurityHeaders() },
})
