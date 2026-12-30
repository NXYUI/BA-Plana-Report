// 배포 전 확인 (docs/deploy-web.md 5·7)
// - wrangler.jsonc의 OWNER_DISCORD_IDS에 주인 Discord ID가 있는가. 비어 있으면 주인이 없어서, 권한 목록이 빈 운영 서버에서는 아무도 관리 화면에 들어오지 못한다
// - 비밀값 DISCORD_ID_KEY가 있는가. 없으면 Discord ID를 키 해시로 바꿀 수 없어 로그인을 받지 않는다 (worker/ids.ts)
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'

const text = readFileSync('wrangler.jsonc', 'utf8')
const m = /"OWNER_DISCORD_IDS"\s*:\s*"([^"]*)"/.exec(text)
const ids = (m?.[1] ?? '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean)
const bad = ids.filter((id) => !/^\d{5,25}$/.test(id))
if (!ids.length || bad.length) {
  console.error(
    !ids.length
      ? 'wrangler.jsonc의 OWNER_DISCORD_IDS가 비어 있어요. 주인 Discord ID를 넣은 뒤 배포해 주세요 (docs/deploy-web.md 7).'
      : `OWNER_DISCORD_IDS에 Discord ID가 아닌 값이 있어요: ${bad.join(', ')}`,
  )
  process.exit(1)
}
console.log(`주인 ${ids.length}명 확인`)

let names
try {
  const out = execFileSync('npx', ['wrangler', 'secret', 'list', '--format', 'json'], { encoding: 'utf8', shell: process.platform === 'win32', stdio: ['ignore', 'pipe', 'pipe'] })
  names = JSON.parse(out.slice(out.indexOf('['))).map((s) => s.name)
} catch (e) {
  console.error(`비밀값 목록을 읽지 못했어요 (로그인·네트워크 확인): ${e.message.split('\n')[0]}`)
  process.exit(1)
}
if (!names.includes('DISCORD_ID_KEY')) {
  console.error('비밀값 DISCORD_ID_KEY가 없어요. docs/deploy-web.md 5단계대로 만들어 넣은 뒤 배포해 주세요 (없으면 로그인을 받지 않아요).')
  process.exit(1)
}
console.log('DISCORD_ID_KEY 확인')
