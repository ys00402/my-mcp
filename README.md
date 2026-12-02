# my-mcp

클로드에 커넥터로 연결해서 쓰는 개인 MCP 서버예요. Cloudflare Workers에서 24시간 돌아가요.

```
클로드 ⇄ my-mcp ⇄ 법제처 Open API
                ⇄ 공공데이터포털 (실거래가 · 건축물대장)
                ⇄ 브이월드 (주소→PNU · 토지이용계획 · 공시지가)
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

## 비밀값 (Cloudflare → Workers → my-mcp → Settings → Variables and Secrets)

| 이름 | 내용 |
| --- | --- |
| `MCP_PATH_SECRET` | 접속 주소에 들어가는 비밀 문자열 (길고 랜덤하게) |
| `LAW_OC` | open.law.go.kr 가입 이메일의 @ 앞부분 |
| `DATA_GO_KR_KEY` | 공공데이터포털 일반 인증키 (Decoding) |
| `VWORLD_KEY` | 브이월드 인증키 |
| `VWORLD_DOMAIN` | (선택) 브이월드 키에 등록한 서비스 URL |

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
