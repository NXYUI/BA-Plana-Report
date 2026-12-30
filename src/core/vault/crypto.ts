// 상대 기록 금고의 암호 도구 (WebCrypto, 브라우저·Worker·Node 모두). docs/opponent-vault.md
// - 마스터(32B 무작위)에서 HKDF로 항목 열쇠(AES-256-GCM)·항목 이름 열쇠(HMAC)·증명 값을 만든다 (salt = 금고 ID)
// - 항목: 무작위 96비트 IV, 128비트 태그, AAD = "ba-vault/1|사용자|금고|세대|항목 ID" (다른 자리로 옮겨 붙이지 못하게)
// - 마스터는 비밀번호(PBKDF2-SHA256)와 복구 코드(HKDF)로 각각 감싸 서버에 둔다. 비밀번호가 맞는지는 풀기 성공 여부로만 안다

import { PASSWORD_MIN, PBKDF2_ITERATIONS, type VaultKeys } from './model'

const enc = new TextEncoder()
const dec = new TextDecoder()
const subtle = () => globalThis.crypto.subtle

export function b64u(bytes: Uint8Array): string {
  let s = ''
  for (const b of bytes) s += String.fromCharCode(b)
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}
export function fromB64u(s: string): Uint8Array {
  const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4))
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}
export const toHex = (bytes: Uint8Array) => [...bytes].map((x) => x.toString(16).padStart(2, '0')).join('')
const random = (n: number) => globalThis.crypto.getRandomValues(new Uint8Array(n))

/** 열쇠 재료로 쓸 바이트 (WebCrypto 타입이 ArrayBuffer 기반 배열을 요구한다) */
const buf = (b: Uint8Array): Uint8Array<ArrayBuffer> => new Uint8Array(b)

export const newMaster = () => random(32)

/** 한 금고·세대의 항목을 잠그고 푸는 열쇠 묶음 */
export interface VaultKeyset {
  enc: CryptoKey
  id: CryptoKey
  /** 메인 전용 작업 때 서버에 보내는 증명 (hex). 서버에는 그 SHA-256(verifier)만 있다 */
  proof: string
  verifier: string
}

async function hkdfBase(material: Uint8Array): Promise<CryptoKey> {
  return subtle().importKey('raw', buf(material), 'HKDF', false, ['deriveKey', 'deriveBits'])
}
const hkdf = (salt: string, info: string) => ({ name: 'HKDF', hash: 'SHA-256', salt: enc.encode(salt), info: enc.encode(info) })

export async function deriveKeyset(master: Uint8Array, vaultId: string): Promise<VaultKeyset> {
  const base = await hkdfBase(master)
  const [encKey, idKey, proofBits] = await Promise.all([
    subtle().deriveKey(hkdf(vaultId, 'ba-vault/enc'), base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']),
    subtle().deriveKey(hkdf(vaultId, 'ba-vault/id'), base, { name: 'HMAC', hash: 'SHA-256', length: 256 }, false, ['sign']),
    subtle().deriveBits(hkdf(vaultId, 'ba-vault/verifier'), base, 256),
  ])
  const proof = new Uint8Array(proofBits)
  return { enc: encKey, id: idKey, proof: toHex(proof), verifier: toHex(new Uint8Array(await subtle().digest('SHA-256', proof))) }
}

/** 항목의 서버 ID: HMAC(항목 이름 열쇠, 논리 키) — 서버는 어느 상대·전투인지 모른다 */
export async function itemIdOf(keys: VaultKeyset, logicalKey: string): Promise<string> {
  return toHex(new Uint8Array(await subtle().sign('HMAC', keys.id, enc.encode(logicalKey))))
}

export const itemAad = (userId: string, vaultId: string, epoch: number, itemId: string) => `ba-vault/1|${userId}|${vaultId}|${epoch}|${itemId}`

export async function seal(key: CryptoKey, aad: string, plaintext: string): Promise<string> {
  const iv = random(12)
  const ct = new Uint8Array(await subtle().encrypt({ name: 'AES-GCM', iv, additionalData: enc.encode(aad), tagLength: 128 }, key, enc.encode(plaintext)))
  const out = new Uint8Array(12 + ct.length)
  out.set(iv)
  out.set(ct, 12)
  return b64u(out)
}

/** 풀기. 열쇠·AAD가 맞지 않거나 바뀐 암호문이면 null */
export async function open(key: CryptoKey, aad: string, data: string): Promise<string | null> {
  try {
    const raw = fromB64u(data)
    if (raw.length < 12 + 16) return null
    const pt = await subtle().decrypt({ name: 'AES-GCM', iv: raw.slice(0, 12), additionalData: enc.encode(aad), tagLength: 128 }, key, raw.slice(12))
    return dec.decode(pt)
  } catch {
    return null
  }
}

// ── 비밀번호·복구 코드 ─────────────────────────────────

/** 흔한 비밀번호(소문자, 공백 뺀 모양). 길이 규칙을 지나도 이것이면 막는다 */
const COMMON = new Set([
  '123456789012',
  '1234567890123',
  'qwertyuiopas',
  'qwerty123456',
  'password1234',
  'passwordpassword',
  'abcdefghijkl',
  'abc123abc123',
  'iloveyou1234',
  'aaaaaaaaaaaa',
  '111111111111',
  'bluearchive',
  'bluearchive1234',
  'bluearchive12',
  '블루아카이브블루아카이브',
])

/** 비밀번호 규칙: 12자 이상, 같은 글자만 반복하지 않고, 흔한 비밀번호가 아니다. 맞으면 null, 아니면 알릴 말 */
export function passwordProblem(pw: string): string | null {
  const chars = [...pw.normalize('NFC')]
  if (chars.length < PASSWORD_MIN) return `${PASSWORD_MIN}자 이상으로 정해 주세요. 띄어 쓴 문장도 좋아요.`
  if (new Set(chars).size <= 2) return '같은 글자만 반복한 비밀번호는 쓸 수 없어요.'
  const plain = chars.join('').toLowerCase().replace(/\s+/g, '')
  if (COMMON.has(plain) || /^(?:0123456789|1234567890|9876543210)+\d*$/.test(plain)) return '너무 흔한 비밀번호예요. 나만 아는 문장으로 정해 주세요.'
  return null
}

async function passwordKek(password: string, salt: Uint8Array, iter: number): Promise<CryptoKey> {
  const base = await subtle().importKey('raw', enc.encode(password.normalize('NFC')), 'PBKDF2', false, ['deriveKey'])
  return subtle().deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt: buf(salt), iterations: iter }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'])
}

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'

/** 복구 코드: 16B 무작위를 base32(Crockford) 26자로, 4자씩 묶어 보여 준다 */
export function newRecoveryCode(): string {
  const bytes = random(16)
  let bits = 0
  let value = 0
  let out = ''
  for (const b of bytes) {
    value = (value << 8) | b
    bits += 8
    while (bits >= 5) {
      out += CROCKFORD[(value >>> (bits - 5)) & 31]
      bits -= 5
    }
  }
  if (bits > 0) out += CROCKFORD[(value << (5 - bits)) & 31]
  return out.match(/.{1,4}/g)!.join('-')
}

/** 적은 복구 코드를 바이트로 (대소문자·띄어쓰기·하이픈 무시, 헷갈리는 글자 I·L→1, O→0). 형식이 틀리면 null */
export function parseRecoveryCode(code: string): Uint8Array | null {
  const s = code.toUpperCase().replace(/[\s-]/g, '').replace(/[IL]/g, '1').replace(/O/g, '0')
  if (s.length !== 26 || [...s].some((c) => !CROCKFORD.includes(c))) return null
  const out = new Uint8Array(16)
  let bits = 0
  let value = 0
  let i = 0
  for (const c of s) {
    value = ((value << 5) | CROCKFORD.indexOf(c)) & 0xffff
    bits += 5
    if (bits >= 8) {
      if (i < 16) out[i++] = (value >>> (bits - 8)) & 0xff
      bits -= 8
    }
  }
  return i === 16 ? out : null
}

async function recoveryKek(code: Uint8Array, vaultId: string): Promise<CryptoKey> {
  return subtle().deriveKey(hkdf(vaultId, 'ba-vault/recovery'), await hkdfBase(code), { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'])
}

const keyAad = (vaultId: string, epoch: number, which: 'pw' | 'rc') => `ba-vault-key/1|${vaultId}|${epoch}|${which}`

/** 감싼 열쇠 만들기. 비밀번호와 복구 코드 중 바꾸지 않는 쪽은 지금 keys의 것을 그대로 둔다 */
export async function buildKeys(opts: {
  master: Uint8Array
  vaultId: string
  epoch: number
  password?: string
  recovery?: string
  /** 바꾸지 않는 쪽을 가져올 지금 열쇠 */
  current?: VaultKeys
  iterations?: number
}): Promise<VaultKeys> {
  const { master, vaultId, epoch, current } = opts
  let kdf = current?.kdf
  let pw = current?.pw
  if (opts.password !== undefined || !kdf || !pw) {
    if (opts.password === undefined) throw new Error('비밀번호가 필요해요.')
    const salt = random(16)
    const iter = opts.iterations ?? PBKDF2_ITERATIONS
    kdf = { alg: 'PBKDF2-SHA256', iter, salt: b64u(salt) }
    pw = await seal(await passwordKek(opts.password, salt, iter), keyAad(vaultId, epoch, 'pw'), b64u(master))
  }
  let rc = current?.rc
  if (opts.recovery !== undefined || !rc) {
    const code = opts.recovery !== undefined ? parseRecoveryCode(opts.recovery) : null
    if (!code) throw new Error('복구 코드 형식이 틀렸어요.')
    rc = await seal(await recoveryKek(code, vaultId), keyAad(vaultId, epoch, 'rc'), b64u(master))
  }
  return { v: 1, kdf, pw, rc }
}

/** 비밀번호로 마스터를 푼다 (틀리면 null) */
export async function unlockWithPassword(keys: VaultKeys, vaultId: string, epoch: number, password: string): Promise<Uint8Array | null> {
  const kek = await passwordKek(password, fromB64u(keys.kdf.salt), keys.kdf.iter)
  const master = await open(kek, keyAad(vaultId, epoch, 'pw'), keys.pw)
  return master === null ? null : fromB64u(master)
}

/** 복구 코드로 마스터를 푼다 (틀리면 null) */
export async function unlockWithRecovery(keys: VaultKeys, vaultId: string, epoch: number, code: string): Promise<Uint8Array | null> {
  const bytes = parseRecoveryCode(code)
  if (!bytes) return null
  const master = await open(await recoveryKek(bytes, vaultId), keyAad(vaultId, epoch, 'rc'), keys.rc)
  return master === null ? null : fromB64u(master)
}
