// 테스트용 로컬 D1 (wrangler getPlatformProxy + 마이그레이션).
// miniflare가 고른 임의 포트가 가끔 fetch가 막는 포트("bad port")라 준비가 실패한다. 그러면 테스트가 실패가 아니라
// "건너뜀"으로 끝나 문제를 숨기므로, 몇 번 다시 시도하고 그래도 안 되면 오류를 그대로 낸다.

import { execFileSync } from 'node:child_process'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { getPlatformProxy } from 'wrangler'
import type { D1Like } from '../worker/d1Repo'

export async function startLocalD1(prefix: string): Promise<{ db: D1Like; dispose: () => Promise<void> }> {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  execFileSync(process.execPath, ['node_modules/wrangler/bin/wrangler.js', 'd1', 'migrations', 'apply', 'DB', '--local', '--persist-to', dir], { stdio: 'ignore' })
  let last: unknown
  for (let attempt = 0; attempt < 5; attempt++) {
    let proxy: Awaited<ReturnType<typeof getPlatformProxy>> | undefined
    try {
      proxy = await getPlatformProxy({ persist: { path: join(dir, 'v3') } })
      const db = (proxy.env as { DB: D1Like }).DB
      // 실제로 질의가 되는지까지 본다
      await db.prepare('SELECT 1 AS ok').first()
      const p = proxy
      return { db, dispose: () => p.dispose() }
    } catch (e) {
      last = e
      await proxy?.dispose().catch(() => undefined)
    }
  }
  throw last
}
