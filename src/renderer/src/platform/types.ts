// 렌더러에서 플랫폼(Electron/웹)마다 다른 부분. 빌드 때 '@platform' 별칭으로 한쪽만 들어간다.

export interface Platform {
  /**
   * window.api 등을 준비한다. 웹은 서비스 워커·저장소·탭 잠금을 기다린다.
   * 성공하면 다시 불러도 바로 끝나고, 실패하면 다음에 부를 때 처음부터 다시 시도한다.
   */
  init(): Promise<void>
  /** 인식 작업 스레드 만들기 (Electron: 인라인, 웹: 같은 출처 파일이라 서비스 워커가 이미지 요청을 처리할 수 있다) */
  createRecognizeWorker(): Worker
}
