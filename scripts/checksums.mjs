// 배포 파일의 SHA-256 체크섬을 release/SHA256SUMS.txt에 쓴다. (npm run dist 마지막 단계)
// 받는 사람은 PowerShell의 Get-FileHash로 같은 값인지 확인할 수 있다.

import { createHash } from 'node:crypto'
import { createReadStream, readdirSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const dir = process.argv[2] ?? 'release'
const targets = readdirSync(dir)
  .filter((name) => /\.(exe|zip|7z)$/i.test(name) && statSync(join(dir, name)).isFile())
  .sort()

if (!targets.length) {
  console.error(`${dir}에 체크섬을 만들 배포 파일이 없어요.`)
  process.exit(1)
}

const hash = (file) =>
  new Promise((resolve, reject) => {
    const h = createHash('sha256')
    createReadStream(file)
      .on('data', (chunk) => h.update(chunk))
      .on('end', () => resolve(h.digest('hex')))
      .on('error', reject)
  })

// sha256sum 형식: "<해시>  <파일 이름>"
const lines = []
for (const name of targets) lines.push(`${await hash(join(dir, name))}  ${name}`)
writeFileSync(join(dir, 'SHA256SUMS.txt'), lines.join('\n') + '\n')
console.log(lines.join('\n'))
