# my-mcp

클로드에 커넥터로 연결해서 쓰는 개인 MCP 서버예요. Cloudflare Workers에서 24시간 돌아가요.

```
클로드 ⇄ my-mcp ⇄ 법제처 Open API
                ⇄ 공공데이터포털 (실거래가 · 건축물대장)
                ⇄ 브이월드 (주소→PNU · 토지이용계획 · 공시지가)
                ⇄ 구글 제미나이 (교차검증·다른 관점 · 영어 음성 생성)
```

## 도구

| 도구 | 하는 일 | 필요한 키 |
| --- | --- | --- |
| law_search | 법령·판례·자치법규·해석례·행정규칙 검색 | LAW_OC |
| law_text | 법령 전문/특정 조문, 판례·해석례 본문 | LAW_OC |
| apt_trade | 아파트·연립다세대 매매 실거래가 (월 단위) | DATA_GO_KR_KEY |
| building_register | 주소로 표제부/총괄표제부 | DATA_GO_KR_KEY, VWORLD_KEY |
| land_use_plan | 주소로 용도지역·지구·구역 | VWORLD_KEY |
| land_price | 주소로 개별공시지가 이력 | VWORLD_KEY |
| address_to_pnu | 주소 → PNU(필지고유번호) | VWORLD_KEY |
| ask_gemini | 구글 제미나이에게 질문하고 답 받아오기 | GEMINI_API_KEY |
| tts | 영어 대본 → WAV(24kHz·모노) 나레이션. 장면별로 생성, 다운로드 링크 또는 base64로 전달 | GEMINI_API_KEY |
| tts_voices | TTS 목소리 검색 (이름·ID·성별·억양) | GEMINI_API_KEY |

## 비밀값 (Cloudflare → Workers → my-mcp → Settings → Variables and Secrets)

| 이름 | 내용 |
| --- | --- |
| `MCP_PATH_SECRET` | 접속 주소에 들어가는 비밀 문자열 (길고 랜덤하게) |
| `LAW_OC` | open.law.go.kr 가입 이메일의 @ 앞부분 |
| `DATA_GO_KR_KEY` | 공공데이터포털 일반 인증키 (Decoding) |
| `VWORLD_KEY` | 브이월드 인증키 |
| `VWORLD_DOMAIN` | (선택) 브이월드 키에 등록한 서비스 URL |
| `GEMINI_API_KEY` | 구글 AI 스튜디오(aistudio.google.com/apikey)에서 만든 키 |
| `GEMINI_MODEL` | (선택) 기본 모델. 없으면 `gemini-3.8-flash` |
| `TTS_MODEL` | (선택) 음성 모델. 없으면 `gemini-3.8-flash-tts` |

### 제미나이 무료 등급 주의
- 무료 등급은 보낸 내용이 구글 제품 개선에 쓰일 수 있어요. 개인정보·업무 기밀은 보내지 마세요.
- 하루 호출 한도가 작아요. 남은 한도: https://aistudio.google.com/rate-limit (매일 미국 태평양 자정에 초기화)
- 기본 모델 한도가 차거나(429) 구글 서버가 혼잡하거나(503) 30초 안에 답하지 않으면 `gemini-3.5-flash-lite`로 한 번 자동 재시도해요 (모델을 직접 지정한 경우는 제외).

### 음성 생성(tts) 사용법
- 대본의 장면은 `[Scene 1]`, `Scene 2: 제목`, `# 제목`, `---` 줄이나 빈 줄로 나눠요. 장면 하나가 2,000자를 넘으면 문장 단위로 더 나눠요.
- 기본값: 목소리 `Riko`(기본 30종 밖의 이름은 목소리 라이브러리에서 찾아 ID로 바꿈), 말투 "Calm, steady podcast narration at an even, moderate pace".
- `delivery="link"`(기본): 장면별·전체 WAV 링크(`/audio/<비밀주소>/?...`)를 돌려줘요. **링크를 열 때 음성이 만들어지고**, 다시 열면 새로 만들어요(무료 한도 사용).
- `delivery="inline"`: 장면 하나(`scene`)를 만들어 WAV를 base64로 바로 돌려줘요. workers.dev 접속이 막힌 클라우드 작업공간용.
- 요청 1번 출력 한도 16,384토큰(25토큰/초) → 장면 하나는 최대 약 10분.

**키는 절대 이 저장소에 올리지 마세요.** 저장소가 공개라서 누구나 볼 수 있어요.

## 클로드에 연결

claude.ai → 사용자 지정(Customize) → 커넥터 → 커스텀 커넥터 추가 →
`https://my-mcp.<내계정>.workers.dev/mcp/<MCP_PATH_SECRET>`

주소 자체가 비밀번호 역할을 하니 남에게 알려주지 마세요.

## 개발

```bash
npm install
npm test        # 외부 API를 흉내 낸 테스트
npx wrangler dev
```
