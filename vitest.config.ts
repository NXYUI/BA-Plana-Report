import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    environment: 'node',
    testTimeout: 120_000,
    // 초상화 테스트는 준비 단계에서 학생 아이콘 수백 개를 읽는다 (병렬 실행 시 10초 기본값을 넘길 수 있음)
    hookTimeout: 120_000,
  },
})
