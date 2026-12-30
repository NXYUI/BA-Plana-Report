export const SLOT_COUNT = 6
export const STRIKER_COUNT = 4

/** 데이터 폴더 이름 (포터블 exe 옆, %APPDATA% 미러 모두) */
export const DATA_DIR_NAME = 'BA-DATA'
export const APP_DIR_NAME = 'BA Plana Report'
/** 예전 이름(최근 것부터). 이 이름의 %APPDATA% 미러가 있으면 새 이름으로 옮긴다 */
export const LEGACY_APP_DIR_NAMES = ['BA Combat', 'BA Tactical Analyzer']

/** 공식 시즌 목록을 받지 못했을 때 기록을 모아 두는 시즌 이름 (나중에 공식 시즌으로 옮긴다) */
export const SCRATCH_SEASON_NAME = '임시 기록'

/** 웹 버전 주소. 데스크톱 앱은 여기서 공식 시즌 목록을 받고, 로그인하면 이 서버와 동기화한다. 자체 서버를 운영할 때는 본인 서버 주소로 바꾼다 */
export const SITE_URL = 'https://example.invalid'
export const OFFICIAL_SEASONS_URL = `${SITE_URL}/api/seasons`

/** 보유 학생은 설정 레코드(동기화 8KB 한도)에 들어가므로 이만큼까지 */
export const OWNED_MAX = 800
/** 즐겨찾기도 같은 설정 레코드에 들어가므로 보유 학생과 합쳐서 OWNED_MAX명까지 (core/validate.ts okKeyTotal) */
export const FAVORITES_MAX = 100

/** 커뮤니티 초대 링크 (예: Discord). 비워 두면 화면에서 숨기고 GitHub 링크만 보여 준다 */
export const COMMUNITY_URL: string = ''
/** 배포 리포 (내려받기·README) */
export const PROJECT_URL = 'https://github.com/NXYUI/BA-Plana-Report'
/** 개인정보 안내 (데스크톱 앱은 기본 브라우저로 연다. 자체 서버를 두지 않은 기본값은 README의 개인정보 보호 절) */
export const PRIVACY_URL = SITE_URL.endsWith('.invalid') ? `${PROJECT_URL}#개인정보-보호` : `${SITE_URL}/privacy.html`
/** 앱에서 외부 브라우저로 열어도 되는 주소. 이 밖의 주소는 열지 않는다 */
export const EXTERNAL_LINKS: readonly string[] = [COMMUNITY_URL, PROJECT_URL, PRIVACY_URL].filter(Boolean)
