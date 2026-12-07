# my-mcp

클로드에 커넥터로 연결해서 쓰는 개인 MCP 서버예요. Cloudflare Workers에서 24시간 돌아가요.

```
클로드 ⇄ my-mcp ⇄ 법제처 Open API
                ⇄ 공공데이터포털 (실거래가 · 건축물대장)
                ⇄ 브이월드 (주소→PNU · 토지이용계획 · 공시지가)
                ⇄ 구글 제미나이 (교차검증·다른 관점)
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

### 제미나이 무료 등급 주의
- 무료 등급은 보낸 내용이 구글 제품 개선에 쓰일 수 있어요. 개인정보·업무 기밀은 보내지 마세요.
- 하루 호출 한도가 작아요. 남은 한도: https://aistudio.google.com/rate-limit (매일 미국 태평양 자정에 초기화)
- 기본 모델 한도가 차거나(429) 구글 서버가 혼잡하거나(503) 30초 안에 답하지 않으면 `gemini-3.5-flash-lite`로 한 번 자동 재시도해요 (모델을 직접 지정한 경우는 제외).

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
