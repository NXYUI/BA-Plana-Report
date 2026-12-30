// BA Plana Report 웹 서비스 워커: /ba-data/<경로> 요청을 IndexedDB(앱 데이터)에서 꺼내 이미지로 내준다.
// 그 밖의 요청은 건드리지 않는다 (오프라인 캐시 없음).
// DB 이름·버전·저장소 이름과 허용 경로는 src/renderer/src/platform/idb.ts, src/core/storage.ts와 같아야 한다.
// (tests/web-storage.test.ts가 확인한다)

const DB_NAME = 'ba-plana-report'
const DB_VERSION = 1
const FILES = 'files'

/** 이미지로 내보내도 되는 경로 (src/core/storage.ts의 IMAGE_PATHS와 같음) */
const IMAGE_PATHS = [
  /^icons\/\d{1,7}\.webp$/,
  /^refs\/\d{1,7}\/[0-9a-f-]{16,36}(-(left|right)-\d)?\.png$/,
  /^battles\/[0-9a-f-]{36}\.jpg$/,
  /^skill-icons\/[A-Za-z0-9_]{1,80}\.webp$/,
  /^portraits\/\d{1,7}\.webp$/,
]

const TYPES = { webp: 'image/webp', png: 'image/png', jpg: 'image/jpeg' }

const scopePath = new URL(self.registration.scope).pathname
const dataPrefix = `${scopePath}ba-data/`

let dbPromise = null
function openDb() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION)
      // 화면보다 먼저 열어도 같은 모양으로 만든다 (빈 DB를 만들어 버리면 화면 쪽 업그레이드가 일어나지 않는다)
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains(FILES)) req.result.createObjectStore(FILES)
      }
      req.onsuccess = () => {
        const db = req.result
        db.onversionchange = () => {
          db.close()
          dbPromise = null
        }
        resolve(db)
      }
      req.onerror = () => reject(req.error)
      req.onblocked = () => reject(new Error('blocked'))
    })
    dbPromise.catch(() => {
      dbPromise = null
    })
  }
  return dbPromise
}

async function readFile(rel) {
  const db = await openDb()
  return new Promise((resolve, reject) => {
    const req = db.transaction(FILES, 'readonly').objectStore(FILES).get(rel)
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}

/** 오류 응답도 캐시하지 않고 형식을 추측하지 않게 한다 */
const plain = (status, text) =>
  new Response(text, { status, headers: { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } })
const notFound = () => plain(404, 'not found')

async function serve(rel) {
  if (!IMAGE_PATHS.some((re) => re.test(rel))) return plain(403, 'forbidden')
  try {
    const data = await readFile(rel)
    if (!data) return notFound()
    return new Response(data, {
      headers: {
        'Content-Type': TYPES[rel.slice(rel.lastIndexOf('.') + 1)] || 'application/octet-stream',
        // 같은 경로라도 내용이 바뀔 수 있다 (기준 이미지 다시 쓰기, 백업 복원)
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      },
    })
  } catch {
    return plain(500, 'storage error')
  }
}

self.addEventListener('install', () => {
  self.skipWaiting()
})

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim())
})

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'claim') event.waitUntil(self.clients.claim())
})

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url)
  if (url.origin !== self.location.origin || event.request.method !== 'GET' || !url.pathname.startsWith(dataPrefix)) return
  let rel
  try {
    rel = decodeURIComponent(url.pathname.slice(dataPrefix.length))
  } catch {
    event.respondWith(notFound())
    return
  }
  event.respondWith(serve(rel))
})
