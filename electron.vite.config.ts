import { resolve } from 'node:path'
import { defineConfig } from 'electron-vite'
import react from '@vitejs/plugin-react'
import { cspPlugin } from './csp.config'

export default defineConfig({
  main: {},
  preload: {},
  renderer: {
    plugins: [react(), cspPlugin('electron')],
    // 플랫폼마다 다른 부분(작업 스레드 생성, 시작 준비)은 이 한 파일로 갈아 끼운다
    resolve: { alias: { '@platform': resolve('src/renderer/src/platform/electron.ts') } },
    publicDir: resolve('src/renderer/public'),
    worker: { format: 'es' },
  },
})
