# GeminiPopup

Google Gemini API를 사용하는 Chrome용 컴팩트 CS 답변 카드입니다.

- 문의 선택 후 **Alt+G**로 카드 열기
- 360px 카드, 표준 안내·정책 안내·초안 다듬기
- 사이트별 권한과 정책, 전송 시 개인정보 자동 마스킹

[설치 파일 다운로드](https://github.com/3ooglisten-hash/GeminiPopup/releases) · [사용 및 설치 안내](사용안내.md) · [업데이트 기록](docs/updates/)

설치한 버전은 `chrome://extensions`에서 확인합니다. 버전별 변경 내용은 `docs/updates/업데이트-<버전>.md`에 있습니다.

## 테스트

```sh
node --test tests/regression.cjs tests/options.cjs
```

브라우저 통합 테스트 실행 방법은 사용안내를 참고하세요. API 키는 확장 프로그램 설정에서 입력하며 저장소에 포함하지 않습니다.
