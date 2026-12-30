// 앱 데이터 저장소 계약. Electron은 파일(BA-DATA + 미러), 웹은 IndexedDB로 구현한다.
// 경로는 항상 '/'로 구분한 데이터 폴더 기준 상대 경로다.

export interface Storage {
  readJson<T>(rel: string, fallback: T): Promise<T>
  writeJson(rel: string, value: unknown): Promise<void>
  readFile(rel: string): Promise<Uint8Array | null>
  writeFile(rel: string, data: string | Uint8Array): Promise<void>
  removeFile(rel: string): Promise<void>
  fileExists(rel: string): Promise<boolean>
  /** 앱 데이터 파일 목록 (isDataPath를 통과하는 것만) */
  listFiles(): Promise<string[]>
  /**
   * 백업 복원: 지금 데이터를 주어진 파일들로 통째로 바꾼다.
   * 바꾸기 전 데이터를 보관한 위치를 돌려줄 수 있으면 돌려준다(Electron: before-restore 폴더).
   */
  replaceAll(files: Map<string, Uint8Array>): Promise<string | null>
  /** 이 기기 기록을 지울 때: 직전 판(.bak)·복원 전 보관본처럼 지운 기록이 남는 사본도 지운다 (없는 저장소는 남기지 않는다) */
  purgeHistory?(): Promise<void>
}

/** 화면에 이미지로 내보내도 되는 경로 (Electron badata://, 웹 서비스 워커 /ba-data/) */
const IMAGE_PATHS: RegExp[] = [
  /^icons\/\d{1,7}\.webp$/,
  /^refs\/\d{1,7}\/[0-9a-f-]{16,36}(-(left|right)-\d)?\.png$/,
  /^battles\/[0-9a-f-]{36}\.jpg$/,
  /^skill-icons\/[A-Za-z0-9_]{1,80}\.webp$/,
  // 학생 전신 일러스트 (당번·학생 뽑기)
  /^portraits\/\d{1,7}\.webp$/,
]
/** 앱이 만드는 파일 경로들. 백업에 넣고, 백업에서 받아들이는 것도 이 목록뿐이다 */
/** 다시 받을 수 있는 큰 캐시: 저장은 하되 백업에는 넣지 않는다 (읽을 때마다 형식을 검사한다) */
const CACHE_PATHS: RegExp[] = [
  /^student-skills\.json$/,
  /^alias-presets\.json$/,
  /^skill-icons\/[A-Za-z0-9_]{1,80}\.webp$/,
  // 학생 프로필·대사 (src/shared/bond.ts), 전신 일러스트
  /^student-bond\.json$/,
  /^portraits\/\d{1,7}\.webp$/,
]
/**
 * 이 기기에만 두는 작은 설정: 저장은 하되 백업에는 넣지 않는다 (옛 앱은 모르는 파일이 든 백업을 열지 못한다).
 * 당번(src/shared/duty.ts): 복원하면 기본값으로 돌아간다
 */
const LOCAL_PATHS: RegExp[] = [/^duty\.json$/]
const DATA_PATHS: RegExp[] = [
  /^data\.json$/,
  /^roster\.json$/,
  /^settings\.json$/,
  // 서버의 공식 시즌 목록을 받아 둔 것 (오프라인·데스크톱용 캐시)
  /^official-seasons\.json$/,
  // 상대 기록: 이 기기에만 두고 서버로 보내지 않는다 (로컬 백업에는 넣는다)
  /^opponents\.json$/,
  // 내 부대 (매치업 찾기 프리셋): 백업에 넣고, 웹에서 로그인하면 계정과 동기화한다
  /^squads\.json$/,
  // 인연 기록 (당번 근무·말 걸기·선물·생일 축하, src/shared/bondLog.ts): 백업에 넣고 계정과 동기화한다
  /^bond-log\.json$/,
  ...CACHE_PATHS,
  ...LOCAL_PATHS,
  ...IMAGE_PATHS,
]
export const isDataPath = (rel: string) => DATA_PATHS.some((re) => re.test(rel))
/** 백업에 넣고 백업에서 받아들이는 파일 (캐시·이 기기 전용 설정 제외) */
export const isBackupPath = (rel: string) => isDataPath(rel) && ![...CACHE_PATHS, ...LOCAL_PATHS].some((re) => re.test(rel))

export const isImagePath = (rel: string) => IMAGE_PATHS.some((re) => re.test(rel))

export function contentTypeOf(rel: string): string {
  if (rel.endsWith('.webp')) return 'image/webp'
  if (rel.endsWith('.png')) return 'image/png'
  if (rel.endsWith('.jpg')) return 'image/jpeg'
  if (rel.endsWith('.json')) return 'application/json'
  return 'application/octet-stream'
}

/** data.json 형태가 맞는지까지 본다 (seasons·battles가 배열이 아니면 깨진 것으로 취급) */
export function isDataShape(d: unknown): d is { dataId?: string; revision?: number; seasons: unknown[]; battles: unknown[] } {
  const x = d as { seasons?: unknown; battles?: unknown } | null
  return !!x && Array.isArray(x.seasons) && Array.isArray(x.battles)
}
