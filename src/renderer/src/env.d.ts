/// <reference types="vite/client" />
import type { BaApi } from '../../preload/api'

declare global {
  interface Window {
    api: BaApi
  }
  /** 웹 빌드: package.json의 버전 (vite.web.config.ts define) */
  const __APP_VERSION__: string
  /** 웹 빌드: OCR 파일을 올려 둔 경로 (예: tesseract/7.0.0-core7.0.0) */
  const __TESSERACT_DIR__: string
}

