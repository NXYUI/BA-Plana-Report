// 화면 CSP. index.html의 <meta http-equiv="Content-Security-Policy">를 빌드 대상·모드에 맞게 바꿔 넣는다.
// - 개발: Vite HMR(WebSocket)과 React Refresh(인라인 스크립트)를 허용
// - Electron 배포: badata:// 이미지만 추가로 허용, 외부 접속 없음 (원격 데이터는 메인 프로세스가 받는다)
// - 웹 배포: 학생 데이터·아이콘을 받는 세 곳과 OCR WASM 실행만 추가로 허용 (Pages _headers에도 같은 값을 둔다)

import type { Plugin } from 'vite'

export type CspTarget = 'electron' | 'web'

export const WEB_CONNECT_SOURCES = ['https://raw.githubusercontent.com', 'https://cdn.jsdelivr.net', 'https://schaledb.com']

export function cspFor(target: CspTarget, dev: boolean): string {
  const devScript = dev ? " 'unsafe-inline'" : ''
  const devConnect = dev ? ' ws://localhost:* http://localhost:*' : ''
  if (target === 'electron') {
    return [
      "default-src 'self'",
      `script-src 'self'${devScript}`,
      "style-src 'self' 'unsafe-inline'",
      "img-src 'self' data: blob: badata:",
      "font-src 'self' data:",
      `connect-src 'self' badata: blob:${devConnect}`,
      "worker-src 'self' blob:",
      "object-src 'none'",
      "base-uri 'none'",
      "form-action 'none'",
    ].join('; ')
  }
  return [
    "default-src 'self'",
    // tesseract.js(OCR)의 WASM 실행
    `script-src 'self' 'wasm-unsafe-eval'${devScript}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    // 작업 스레드(인식, OCR)는 모두 같은 출처 파일로 띄우므로 blob: 작업 스레드·연결은 열지 않는다. 미리보기 <img>만 blob:을 쓴다
    `connect-src 'self' ${WEB_CONNECT_SOURCES.join(' ')}${devConnect}`,
    "worker-src 'self'",
    "frame-src 'none'",
    "manifest-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
  ].join('; ')
}

/** index.html의 CSP meta를 대상·모드에 맞는 값으로 바꾼다 */
export function cspPlugin(target: CspTarget): Plugin {
  let dev = false
  return {
    name: 'ba-csp',
    configResolved(config) {
      dev = config.command === 'serve'
    },
    transformIndexHtml: {
      order: 'pre',
      handler(html) {
        const meta = `<meta http-equiv="Content-Security-Policy" content="${cspFor(target, dev)}" />`
        if (!html.includes('<!-- csp -->')) throw new Error('index.html에 <!-- csp --> 자리가 없어요.')
        return html.replace('<!-- csp -->', meta)
      },
    },
  }
}

/**
 * 웹 배포의 모든 응답에 붙이는 보안 헤더. meta CSP로는 못 거는 frame-ancestors도 여기서 건다.
 * 작업 스레드(인식·OCR)는 문서가 아니라 자기 응답 헤더의 CSP를 따르므로 헤더로도 꼭 보내야 한다.
 */
export function webSecurityHeaders(): Record<string, string> {
  return {
    'Content-Security-Policy': `${cspFor('web', false)}; frame-ancestors 'none'`,
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
  }
}

/**
 * Cloudflare Pages의 _headers 파일 내용. 보안 헤더는 모든 경로에, 해시가 붙은 파일과 버전 경로의 OCR 파일은 오래 캐시한다.
 * 서비스 워커는 매번 새로 확인한다.
 */
export function webHeaders(): string {
  return [
    '/*',
    ...Object.entries(webSecurityHeaders()).map(([k, v]) => `  ${k}: ${v}`),
    '/assets/*',
    '  Cache-Control: public, max-age=31536000, immutable',
    '/tesseract/*',
    '  Cache-Control: public, max-age=31536000, immutable',
    '/sw.js',
    '  Cache-Control: no-cache',
    '',
  ].join('\n')
}
