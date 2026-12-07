/**
 * my-mcp — 윤성님 개인 MCP 서버 (Cloudflare Workers)
 *
 * 클로드 ⇄ 이 서버 ⇄ 법제처 Open API / 공공데이터포털 / 브이월드
 *
 * 접속 주소:  https://<워커주소>/mcp/<MCP_PATH_SECRET>
 * 필요한 비밀값(Secrets, Cloudflare 대시보드에서 등록):
 *   MCP_PATH_SECRET  주소에 넣는 비밀 문자열 (아무도 모르게 길고 랜덤하게)
 *   LAW_OC           법제처 Open API OC (open.law.go.kr 가입 이메일의 @ 앞부분)
 *   DATA_GO_KR_KEY   공공데이터포털 일반 인증키 (Decoding 키)
 *   VWORLD_KEY       브이월드 인증키
 *   VWORLD_DOMAIN    (선택) 브이월드 키 발급 때 등록한 서비스 URL
 *   GEMINI_API_KEY   구글 AI 스튜디오(aistudio.google.com/apikey)에서 발급한 제미나이 API 키
 *   GEMINI_MODEL     (선택) 기본 제미나이 모델. 없으면 gemini-3.8-flash
 *   TTS_MODEL        (선택) 음성 생성 모델. 없으면 gemini-3.8-flash-tts
 */

const SERVER_INFO = { name: 'my-mcp', version: '0.5.0' };
const MAX_TEXT = 20000;

/* ===================== 공용 도우미 ===================== */

function cut(text, n = MAX_TEXT) {
  text = String(text ?? '');
  return text.length > n ? text.slice(0, n) + `\n…(이하 ${text.length - n}자 생략)` : text;
}

function need(env, name, label) {
  if (!env[name]) throw new UserError(`${label} 키(${name})가 서버에 등록되지 않았어요. Cloudflare 대시보드 → Settings → Variables and Secrets에서 등록해 주세요.`);
  return env[name];
}

class UserError extends Error {}

async function getText(url, init) {
  const r = await fetch(url, { ...init, headers: { 'user-agent': 'my-mcp/0.1', ...(init?.headers || {}) } });
  const body = await r.text();
  if (!r.ok) throw new UserError(`외부 API 오류 ${r.status}: ${body.slice(0, 300)}`);
  return body;
}

async function getJSON(url) {
  const body = await getText(url);
  try { return JSON.parse(body); }
  catch { throw new UserError(`JSON이 아닌 응답이 왔어요 (키·도메인 등록을 확인해 주세요): ${body.slice(0, 300)}`); }
}

/** 아주 단순한 XML <item> 파서 (공공데이터포털 응답용) */
function xmlItems(xml) {
  const err = xml.match(/<returnAuthMsg>([^<]*)<\/returnAuthMsg>|<resultMsg>([^<]*)<\/resultMsg>/);
  const code = xml.match(/<resultCode>([^<]*)<\/resultCode>/)?.[1];
  if (code && !/^0+$/.test(code)) throw new UserError(`공공데이터포털 오류(${code}): ${err?.[1] || err?.[2] || ''}`);
  if (/SERVICE_KEY_IS_NOT_REGISTERED|SERVICE KEY IS NOT REGISTERED/i.test(xml)) throw new UserError('공공데이터포털 인증키가 이 API에 등록되지 않았어요. 해당 API 활용신청을 확인해 주세요.');
  const items = [];
  for (const m of xml.matchAll(/<item>([\s\S]*?)<\/item>/g)) {
    const o = {};
    for (const f of m[1].matchAll(/<([A-Za-z0-9_]+)>([\s\S]*?)<\/\1>/g)) o[f[1]] = f[2].trim();
    items.push(o);
  }
  const total = Number(xml.match(/<totalCount>(\d+)<\/totalCount>/)?.[1] ?? items.length);
  return { items, total };
}

/** 공공데이터포털 응답(JSON 또는 XML) → items 배열 */
function parseDataGoKr(text) {
  const t = text.trim();
  if (t.startsWith('{')) {
    const d = JSON.parse(t);
    const res = d.response || d;
    const code = res.header?.resultCode;
    if (code && !/^0+$/.test(String(code))) throw new UserError(`공공데이터포털 오류(${code}): ${res.header?.resultMsg || ''}`);
    const items = res.body?.items?.item;
    const arr = items == null || items === '' ? [] : Array.isArray(items) ? items : [items];
    return { items: arr.map(o => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, v == null ? '' : String(v).trim()]))), total: Number(res.body?.totalCount ?? arr.length) };
  }
  return xmlItems(t);
}

const asArray = v => (v == null ? [] : Array.isArray(v) ? v : [v]);
const pad = (v, n) => String(v ?? '').replace(/\D/g, '').padStart(n, '0').slice(-n);

/* ===================== 지역코드 (시군구 5자리) ===================== */

const LAWD = {
  '종로구': '11110', '서울 중구': '11140', '용산구': '11170', '성동구': '11200', '광진구': '11215',
  '동대문구': '11230', '중랑구': '11260', '성북구': '11290', '강북구': '11305', '도봉구': '11320',
  '노원구': '11350', '은평구': '11380', '서대문구': '11410', '마포구': '11440', '양천구': '11470',
  '강서구': '11500', '구로구': '11530', '금천구': '11545', '영등포구': '11560', '동작구': '11590',
  '관악구': '11620', '서초구': '11650', '강남구': '11680', '송파구': '11710', '강동구': '11740',
  '안양 만안구': '41171', '안양 동안구': '41173', '군포시': '41410', '의왕시': '41430',
  '성남 수정구': '41131', '성남 중원구': '41133', '성남 분당구': '41135',
  '광명시': '41210', '시흥시': '41390', '안산 상록구': '41271', '안산 단원구': '41273',
};

function lawdCode(input) {
  const s = String(input || '').trim();
  if (/^\d{5}$/.test(s)) return s;
  const key = Object.keys(LAWD).find(k => k === s || k.replace(/\s/g, '') === s.replace(/\s/g, '') || k.endsWith(s) || s.endsWith(k.split(' ').pop()));
  if (key) return LAWD[key];
  throw new UserError(`"${s}"의 지역코드를 몰라요. 시군구 5자리 코드(예: 강남구 11680)를 직접 넣거나, 주소로 address_to_pnu 도구를 먼저 써서 앞 5자리를 쓰세요.`);
}

/* ===================== 법제처 ===================== */

const LAW_BASE = 'https://www.law.go.kr/DRF';
const LAW_TARGETS = {
  법령: { target: 'law', root: 'LawSearch', list: 'law', name: '법령명한글', id: '법령일련번호', extra: ['법령구분명', '시행일자', '소관부처명'] },
  판례: { target: 'prec', root: 'PrecSearch', list: 'prec', name: '사건명', id: '판례일련번호', extra: ['사건번호', '선고일자', '법원명'] },
  자치법규: { target: 'ordin', root: 'OrdinSearch', list: 'law', name: '자치법규명', id: '자치법규일련번호', extra: ['지자체기관명', '시행일자'] },
  해석례: { target: 'expc', root: 'Expc', list: 'expc', name: '안건명', id: '법령해석례일련번호', extra: ['안건번호', '회신일자', '회신기관명'] },
  행정규칙: { target: 'admrul', root: 'AdmRulSearch', list: 'admrul', name: '행정규칙명', id: '행정규칙일련번호', extra: ['소관부처명', '시행일자'] },
};

async function lawSearch(env, { 종류 = '법령', 검색어, 개수 = 10 }) {
  const oc = need(env, 'LAW_OC', '법제처');
  const t = LAW_TARGETS[종류] || LAW_TARGETS['법령'];
  if (!검색어) throw new UserError('검색어를 넣어 주세요.');
  const url = `${LAW_BASE}/lawSearch.do?OC=${encodeURIComponent(oc)}&target=${t.target}&type=JSON&display=${Math.min(Number(개수) || 10, 50)}&query=${encodeURIComponent(검색어)}`;
  const d = await getJSON(url);
  const root = d[t.root] || Object.values(d)[0] || {};
  const rows = asArray(root[t.list] || Object.values(root).find(Array.isArray));
  if (!rows.length) return `"${검색어}"로 찾은 ${종류}가 없어요.`;
  const lines = rows.map((r, i) => `${i + 1}. ${r[t.name] || '(이름 없음)'}  [일련번호 ${r[t.id] ?? '-'}]` +
    t.extra.filter(k => r[k]).map(k => ` · ${k} ${r[k]}`).join(''));
  return `${종류} 검색 "${검색어}" — 총 ${root.totalCnt ?? rows.length}건 중 ${rows.length}건\n` + lines.join('\n') +
    `\n\n본문은 law_text 도구에 id(일련번호)와 kind를 넣어 조회하세요.`;
}

function joCode(조문) {
  // "제6조" → 000600, "제6조의2" → 000602
  const m = String(조문 || '').match(/(\d+)\s*조(?:\s*의\s*(\d+))?/);
  if (!m) return null;
  return String(m[1]).padStart(4, '0') + String(m[2] || 0).padStart(2, '0');
}

function flattenArticles(law) {
  const units = asArray(law?.조문?.조문단위);
  const out = [];
  for (const u of units) {
    if (u.조문여부 && u.조문여부 !== '조문') { if (u.조문내용) out.push(`\n${String(u.조문내용).trim()}`); continue; }
    let s = String(u.조문내용 || '').trim();
    for (const h of asArray(u.항)) {
      if (h.항내용) s += `\n  ${String(h.항내용).trim()}`;
      for (const ho of asArray(h.호)) {
        if (ho.호내용) s += `\n    ${String(ho.호내용).trim()}`;
        for (const mok of asArray(ho.목)) if (mok.목내용) s += `\n      ${String(asArray(mok.목내용).join(' ')).trim()}`;
      }
    }
    out.push(s);
  }
  return out.join('\n\n');
}

async function lawBody(env, { 종류 = '법령', 일련번호, 조문 }) {
  const oc = need(env, 'LAW_OC', '법제처');
  const t = LAW_TARGETS[종류] || LAW_TARGETS['법령'];
  if (!일련번호) throw new UserError('일련번호를 넣어 주세요. 먼저 law_search로 찾을 수 있어요.');
  const idParam = t.target === 'law' ? 'MST' : 'ID';
  let url = `${LAW_BASE}/lawService.do?OC=${encodeURIComponent(oc)}&target=${t.target}&type=JSON&${idParam}=${encodeURIComponent(일련번호)}`;
  const jo = t.target === 'law' ? joCode(조문) : null;
  if (jo) url += `&JO=${jo}`;
  const d = await getJSON(url);
  if (t.target === 'law') {
    const law = d.법령 || d;
    const info = law.기본정보 || {};
    const head = `${info.법령명_한글 || info.법령명한글 || ''} (시행 ${info.시행일자 || '-'}, 공포 ${info.공포일자 || '-'})`;
    const body = flattenArticles(law);
    return cut(`${head}\n${'-'.repeat(30)}\n${body || JSON.stringify(law).slice(0, MAX_TEXT)}\n\n출처: 국가법령정보센터 (법적 판단은 원문 확인)`);
  }
  // 판례·해석례 등은 주요 항목만 정리
  const obj = Object.values(d)[0] || d;
  const pick = ['사건명', '사건번호', '선고일자', '법원명', '판시사항', '판결요지', '참조조문', '안건명', '질의요지', '회답', '이유', '자치법규명', '조문'];
  const parts = pick.filter(k => obj[k]).map(k => `【${k}】\n${typeof obj[k] === 'string' ? obj[k].replace(/<br\s*\/?>/gi, '\n') : JSON.stringify(obj[k])}`);
  return cut((parts.length ? parts.join('\n\n') : JSON.stringify(obj)) + '\n\n출처: 국가법령정보센터');
}

/* ===================== 공공데이터포털: 실거래가 ===================== */

const RTMS = {
  아파트: 'https://apis.data.go.kr/1613000/RTMSDataSvcAptTrade/getRTMSDataSvcAptTrade',
  연립다세대: 'https://apis.data.go.kr/1613000/RTMSDataSvcRHTrade/getRTMSDataSvcRHTrade',
};

async function realTrade(env, { 유형 = '아파트', 지역, 계약년월, 단지명, 동 }) {
  const key = need(env, 'DATA_GO_KR_KEY', '공공데이터포털');
  const base = RTMS[유형] || RTMS['아파트'];
  const code = lawdCode(지역);
  const ym = pad(계약년월, 6);
  if (!/^\d{6}$/.test(ym) || ym === '000000') throw new UserError('계약년월은 6자리(예: 202611)로 넣어 주세요.');
  const url = `${base}?serviceKey=${encodeURIComponent(key)}&LAWD_CD=${code}&DEAL_YMD=${ym}&pageNo=1&numOfRows=1000`;
  let { items, total } = xmlItems(await getText(url));
  if (단지명) items = items.filter(i => (i.aptNm || i.mhouseNm || '').includes(단지명));
  if (동) items = items.filter(i => (i.umdNm || '').includes(동));
  if (!items.length) return `${지역}(${code}) ${ym} ${유형} 거래가 없어요${단지명 ? ` (단지명 "${단지명}")` : ''}.`;
  items.sort((a, b) => (Number(b.dealDay) || 0) - (Number(a.dealDay) || 0));
  const groups = {};
  for (const i of items) {
    if (i.cdealType) continue;
    const k = `${i.umdNm || ''} ${i.aptNm || i.mhouseNm || '-'}`;
    const v = Number(String(i.dealAmount || '').replace(/,/g, '')) || 0;
    (groups[k] ||= []).push(v);
  }
  const summary = Object.entries(groups).sort((a, b) => b[1].length - a[1].length).slice(0, 15)
    .map(([k, v]) => `• ${k}: ${v.length}건, ${(Math.min(...v) / 10000).toFixed(2)}~${(Math.max(...v) / 10000).toFixed(2)}억`).join('\n');
  const rows = items.slice(0, 200).map(i => {
    const name = i.aptNm || i.mhouseNm || '-';
    const amt = (i.dealAmount || '').replace(/,/g, '').trim();
    const eok = amt ? `${(Number(amt) / 10000).toFixed(2)}억` : '-';
    return `${i.dealYear}.${pad(i.dealMonth, 2)}.${pad(i.dealDay, 2)} | ${i.umdNm || ''} ${i.jibun || ''} | ${name} | ${i.excluUseAr || '-'}㎡ | ${i.floor || '-'}층 | ${eok}` +
      (i.cdealType ? ' | 해제' : '') + (i.dealingGbn ? ` | ${i.dealingGbn}` : '');
  });
  return cut(`${유형} 매매 실거래 — ${지역}(${code}) ${ym}, 전체 ${total}건 중 조건에 맞는 ${items.length}건\n` +
    `[거래 많은 단지 요약 (해제 제외)]\n${summary}\n\n[상세 — 최근 계약일 순]\n` +
    `계약일 | 동·지번 | 단지 | 전용면적 | 층 | 거래금액\n` + rows.join('\n') +
    (items.length > 200 ? `\n…외 ${items.length - 200}건 (단지명·동으로 좁혀서 다시 조회하세요)` : '') + '\n\n출처: 국토교통부 실거래가 공개시스템(공공데이터포털)');
}

/* ===================== 브이월드: 주소 → PNU ===================== */

/** 브이월드 호출: https가 막히면 http로 한 번 더 시도 */
async function vworldJSON(pathAndQuery) {
  const errs = [];
  for (const proto of ['https', 'http']) {
    try {
      const r = await fetch(`${proto}://api.vworld.kr${pathAndQuery}`, { headers: { 'user-agent': 'Mozilla/5.0 (my-mcp)', referer: 'https://ys00402.github.io/' } });
      const body = await r.text();
      if (!r.ok) { errs.push(`${proto} ${r.status}`); continue; }
      try { return JSON.parse(body); } catch { errs.push(`${proto} JSON 아님: ${body.slice(0, 120)}`); }
    } catch (e) { errs.push(`${proto} ${e.message}`); }
  }
  throw new UserError(`브이월드 접속 실패 (${errs.join(' / ')}). 브이월드가 해외(Cloudflare) 서버 접속을 막고 있어요. 국내 중계 서버를 연결하면 해결돼요.`);
}

function vworldParams(env) {
  const key = need(env, 'VWORLD_KEY', '브이월드');
  return `key=${encodeURIComponent(key)}` + (env.VWORLD_DOMAIN ? `&domain=${encodeURIComponent(env.VWORLD_DOMAIN)}` : '');
}

async function addressToPnu(env, 주소) {
  if (!주소) throw new UserError('주소(지번 주소 권장, 예: 서울 강남구 대치동 316)를 넣어 주세요.');
  const tryOne = async (category) => {
    const d = await vworldJSON(`/req/search?service=search&request=search&version=2.0&size=5&type=address&category=${category}&format=json&query=${encodeURIComponent(주소)}&${vworldParams(env)}`);
    const st = d?.response?.status;
    if (st === 'ERROR') throw new UserError(`브이월드 오류: ${d.response.error?.text || JSON.stringify(d.response.error)}`);
    return asArray(d?.response?.result?.items);
  };
  let items = await tryOne('parcel');
  if (!items.length) items = await tryOne('road');
  const found = items.map(i => ({ pnu: String(i.id || ''), 주소: i.address?.parcel || i.address?.road || i.title || '' }))
    .filter(i => /^\d{19}$/.test(i.pnu));
  if (!found.length) throw new UserError(`"${주소}"의 필지(PNU)를 찾지 못했어요. 지번 주소로 다시 넣어 보세요.`);
  return found;
}

function splitPnu(pnu) {
  return { sigunguCd: pnu.slice(0, 5), bjdongCd: pnu.slice(5, 10), platGbCd: pnu[10] === '2' ? '1' : '0', bun: pnu.slice(11, 15), ji: pnu.slice(15, 19) };
}

async function resolvePnu(env, { 주소, PNU }) {
  if (PNU && /^\d{19}$/.test(String(PNU))) return { pnu: String(PNU), 주소: 주소 || '' };
  return (await addressToPnu(env, 주소))[0];
}

/* ===================== 공공데이터포털: 건축물대장 ===================== */

async function buildingRegister(env, args) {
  const key = need(env, 'DATA_GO_KR_KEY', '공공데이터포털');
  const { pnu, 주소 } = await resolvePnu(env, args);
  const p = splitPnu(pnu);
  const op = args.종류 === '총괄' ? 'getBrRecapTitleInfo' : 'getBrTitleInfo';
  const url = `https://apis.data.go.kr/1613000/BldRgstHubService/${op}?serviceKey=${encodeURIComponent(key)}` +
    `&sigunguCd=${p.sigunguCd}&bjdongCd=${p.bjdongCd}&platGbCd=${p.platGbCd}&bun=${p.bun}&ji=${p.ji}&numOfRows=50&pageNo=1&_type=json`;
  const { items, total } = parseDataGoKr(await getText(url));
  if (!items.length) return `${주소 || pnu} — 건축물대장(${op === 'getBrTitleInfo' ? '표제부' : '총괄표제부'}) 정보가 없어요.`;
  const F = [
    ['bldNm', '건물명'], ['dongNm', '동'], ['mainPurpsCdNm', '주용도'], ['strctCdNm', '구조'],
    ['platArea', '대지면적㎡'], ['archArea', '건축면적㎡'], ['totArea', '연면적㎡'], ['bcRat', '건폐율%'], ['vlRat', '용적률%'],
    ['grndFlrCnt', '지상층'], ['ugrndFlrCnt', '지하층'], ['hhldCnt', '세대수'], ['fmlyCnt', '가구수'], ['hoCnt', '호수'],
    ['useAprDay', '사용승인일'], ['heit', '높이m'], ['rideUseElvtCnt', '승용승강기'], ['totPkngCnt', '총주차'],
  ];
  const blocks = items.slice(0, 20).map((it, i) => `■ ${i + 1}. ${it.newPlatPlc || it.platPlc || ''}\n` +
    F.filter(([k]) => it[k] && it[k] !== '0' && it[k] !== ' ').map(([k, l]) => `  ${l}: ${it[k]}`).join('\n'));
  return cut(`건축물대장 ${op === 'getBrTitleInfo' ? '표제부' : '총괄표제부'} — ${주소 || ''} (PNU ${pnu}), ${total}건\n\n` + blocks.join('\n\n') +
    '\n\n출처: 국토교통부 건축HUB(공공데이터포털)');
}

/* ===================== 브이월드: 토지이용계획 · 공시지가 ===================== */

/** 브이월드 NED 데이터 API 호출 (공공데이터포털 NSDI 대체 API는 폐기됨) */
async function nsdiOrVworld(env, _unused, vworldOp, query) {
  need(env, 'VWORLD_KEY', '브이월드');
  return vworldJSON(`/ned/data/${vworldOp}?${query}&${vworldParams(env)}`);
}

async function landUse(env, args) {
  const { pnu, 주소 } = await resolvePnu(env, args);
  const d = await nsdiOrVworld(env, 'LandUseService/attr/getLandUseAttr', 'getLandUseAttr', `pnu=${pnu}&format=json&numOfRows=100&pageNo=1`);
  const rows = asArray(d?.landUses?.field);
  if (!rows.length) return `${주소 || pnu} — 토지이용계획 정보가 없어요. 원문: ${JSON.stringify(d).slice(0, 400)}`;
  const seen = new Set();
  const lines = rows.map(r => {
    const nm = r.prposAreaDstrcCodeNm || r.prposAreaDstrcNm || '';
    const cf = r.cnflcAtNm || r.cnflcAt || '';
    const k = nm + cf; if (seen.has(k)) return null; seen.add(k);
    return `• ${nm}${cf ? ` (${cf})` : ''}`;
  }).filter(Boolean);
  return cut(`토지이용계획 — ${주소 || ''} (PNU ${pnu})\n` + lines.join('\n') +
    '\n\n출처: 국토교통부 토지이용규제정보(브이월드). 지구단위계획 세부 내용은 토지이음(eum.go.kr)에서 확인하세요.');
}

async function landPrice(env, args) {
  const { pnu, 주소 } = await resolvePnu(env, args);
  const year = args.기준년도 ? `&stdrYear=${pad(args.기준년도, 4)}` : '';
  const d = await nsdiOrVworld(env, 'IndvdLandPriceService/attr/getIndvdLandPriceAttr', 'getIndvdLandPriceAttr', `pnu=${pnu}${year}&format=json&numOfRows=20&pageNo=1`);
  const rows = asArray(d?.indvdLandPrices?.field);
  if (!rows.length) return `${주소 || pnu} — 개별공시지가 정보가 없어요. 원문: ${JSON.stringify(d).slice(0, 400)}`;
  rows.sort((a, b) => Number(b.stdrYear) - Number(a.stdrYear));
  const lines = rows.map(r => `${r.stdrYear}년 ${r.stdrMt || ''}월 기준: ${Number(r.pblntfPclnd || 0).toLocaleString('ko-KR')}원/㎡`);
  return cut(`개별공시지가 — ${주소 || ''} (PNU ${pnu})\n` + lines.join('\n') + '\n\n출처: 국토교통부 개별공시지가(브이월드)');
}

/* ===================== 구글 제미나이 ===================== */

const GEMINI_BASE = 'https://generativelanguage.googleapis.com/v1beta/models';
const GEMINI_DEFAULT = 'gemini-3.8-flash';
// 무료 등급에서 쓸 수 있는 모델 (ai.google.dev 가격표 기준, 2026-12 확인)
const GEMINI_FREE_MODELS = ['gemini-3.8-flash', 'gemini-3.6-flash', 'gemini-3.5-flash-lite', 'gemini-3.1-flash-lite'];
const GEMINI_FALLBACK = 'gemini-3.5-flash-lite'; // 하루 한도가 넉넉한 쪽
// 클로드 커넥터는 도구 응답을 약 60초만 기다림 → 그 전에 끊고 알기 쉬운 안내를 돌려줌
const GEMINI_DEADLINE_MS = 50000;
// 생각(thinking) 단계가 길면 60초를 넘김. 3.8-flash 기본값은 medium → 기본을 low로 낮춤
const GEMINI_THINKING_LEVELS = ['minimal', 'low', 'medium', 'high'];
const GEMINI_THINKING_DEFAULT = 'low';

class GeminiTimeout extends Error {}

async function geminiOnce(key, model, body, ms) {
  if (ms <= 0) throw new GeminiTimeout();
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), ms);
  let r, text;
  try {
    r = await fetch(`${GEMINI_BASE}/${encodeURIComponent(model)}:generateContent`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-goog-api-key': key },
      body: JSON.stringify(body),
      signal: ctl.signal,
    });
    text = await r.text();
  } catch (e) {
    if (ctl.signal.aborted) throw new GeminiTimeout();
    throw e;
  } finally { clearTimeout(timer); }
  let d; try { d = JSON.parse(text); } catch { d = null; }
  return { status: r.status, d, text };
}

function geminiErrorMessage(status, d, text, model) {
  const msg = d?.error?.message || text.slice(0, 300);
  if (status === 400 && /API key/i.test(msg)) return `제미나이 API 키가 올바르지 않아요. Cloudflare의 GEMINI_API_KEY 값을 다시 확인해 주세요. (${msg})`;
  if (status === 403) return `제미나이 API 접근이 거부됐어요(403). 키가 막혔거나 해당 프로젝트에서 API가 꺼져 있을 수 있어요. (${msg})`;
  if (status === 404) return `"${model}" 모델을 찾지 못했어요. 모델 이름을 확인해 주세요. 무료 모델 예: ${GEMINI_FREE_MODELS.join(', ')} (${msg})`;
  if (status === 503) return `구글 제미나이 서버가 지금 혼잡해요(503). 잠시 뒤 다시 시도하거나 model을 ${GEMINI_FALLBACK}로 지정해 보세요. (${msg})`;
  if (status === 429) return `제미나이 무료 한도를 다 썼어요(429). 하루 한도는 미국 태평양 시간 자정(한국 오후 4~5시)에 초기화돼요. 남은 한도는 aistudio.google.com/rate-limit 에서 볼 수 있어요. (${msg})`;
  return `제미나이 API 오류 ${status}: ${msg}`;
}

async function askGemini(env, { 질문, 지시, 모델, 최대길이, 생각 }) {
  const key = need(env, 'GEMINI_API_KEY', '제미나이');
  if (!질문 || !String(질문).trim()) throw new UserError('제미나이에게 물어볼 질문(question)을 넣어 주세요.');
  const model = String(모델 || env.GEMINI_MODEL || GEMINI_DEFAULT).trim().replace(/^models\//, '');
  const body = {
    contents: [{ role: 'user', parts: [{ text: String(질문) }] }],
    generationConfig: { maxOutputTokens: Math.min(Math.max(Number(최대길이) || 4096, 256), 16384) },
  };
  if (지시) body.systemInstruction = { parts: [{ text: String(지시) }] };
  const level = String(생각 || GEMINI_THINKING_DEFAULT).trim().toLowerCase();
  if (!GEMINI_THINKING_LEVELS.includes(level)) throw new UserError(`thinking 값은 ${GEMINI_THINKING_LEVELS.join(', ')} 중 하나로 넣어 주세요.`);
  body.generationConfig.thinkingConfig = { thinkingLevel: level };

  const deadline = Number(env.GEMINI_TIMEOUT_MS) || GEMINI_DEADLINE_MS; // 테스트용으로만 바꿈
  const started = Date.now();
  const left = () => deadline - (Date.now() - started);
  // 기본 모델은 제한 시간의 60%(30초)까지만 기다리고, 남은 20초로 flash-lite(긴 검수 약 15초)에 넘김
  const primaryMs = Math.round(deadline * 0.6);
  let used = model;
  let res, note = '';
  // 사용자가 모델을 따로 고르지 않았으면, 기본 모델이 한도 초과(429)·혼잡(503)·느림(30초 초과)일 때 flash-lite로 한 번 더 시도
  const canFallback = !모델 && model !== GEMINI_FALLBACK;
  try {
    let why = '';
    try {
      res = await geminiOnce(key, model, body, canFallback ? Math.min(left(), primaryMs) : left());
      if (res.status === 429) why = '무료 한도가 차서';
      if (res.status === 503) why = '구글 서버가 혼잡해서(503)';
    } catch (e) {
      if (!(e instanceof GeminiTimeout) || !canFallback) throw e;
      why = `${Math.round(primaryMs / 1000)}초 안에 답하지 않아서`;
    }
    if (why && canFallback) {
      const second = await geminiOnce(key, GEMINI_FALLBACK, body, left());
      if (second.status === 200 || !res) { note = `\n(참고: ${model}이(가) ${why} ${GEMINI_FALLBACK}로 대신 답했어요.)`; used = GEMINI_FALLBACK; res = second; }
    }
  } catch (e) {
    if (e instanceof GeminiTimeout) throw new UserError(`제미나이 답이 ${deadline / 1000}초 안에 오지 않아 중단했어요(클로드는 약 60초까지만 기다려요). 질문을 나눠 보내거나, thinking을 minimal/low로, max_tokens를 줄이거나, model을 ${GEMINI_FALLBACK}로 바꿔 다시 시도해 주세요.`);
    throw e;
  }
  const secs = ((Date.now() - started) / 1000).toFixed(1);
  if (res.status !== 200) throw new UserError(geminiErrorMessage(res.status, res.d, res.text, used));

  const d = res.d || {};
  if (d.promptFeedback?.blockReason) throw new UserError(`제미나이가 질문을 거절했어요 (사유: ${d.promptFeedback.blockReason}).`);
  const cand = d.candidates?.[0];
  const answer = asArray(cand?.content?.parts).filter(p => p.text && !p.thought).map(p => p.text).join('').trim();
  if (!answer) throw new UserError(`제미나이가 빈 답을 보냈어요 (종료 사유: ${cand?.finishReason || '알 수 없음'}).`);
  const cutNote = cand?.finishReason === 'MAX_TOKENS' ? '\n…(최대 길이에 닿아 답이 잘렸어요. max_tokens를 늘려 다시 물어보세요.)' : '';
  const u = d.usageMetadata;
  const usage = u ? ` · 토큰 입력 ${u.promptTokenCount ?? '-'} / 출력 ${u.candidatesTokenCount ?? '-'}` : '';
  return cut(`${answer}${cutNote}${note}\n\n— 답변: Google ${used} (Gemini API${usage} · 생각 ${level} · ${secs}초)`);
}

/* ===================== 구글 제미나이 음성 생성(TTS) ===================== */
// 공식 문서: https://ai.google.dev/gemini-api/docs/generate-content/speech-generation (2026-12 확인)
//  - 요청: contents[].parts[].text = 읽을 대본 그대로, parts[].speech_metadata.style = 말투 지시
//          generationConfig.responseModalities = ["AUDIO"], speechConfig.voiceConfig.voice = 목소리
//  - 응답: candidates[0].content.parts[0].inlineData.data (base64). 기본 WAV(24kHz·모노·16비트)
//  - 출력 한도 16,384토큰 = 25토큰/초 → 요청 1번에 최대 약 10분

const TTS_DEFAULT_MODEL = 'gemini-3.8-flash-tts';
const TTS_DEFAULT_VOICE = 'Riko';
const TTS_DEFAULT_STYLE = 'Calm, steady podcast narration at an even, moderate pace';
// 기본(프리빌트) 목소리 30종 — 이 밖의 이름은 확장 목소리 라이브러리(GET /v1beta/voices)에서 찾아 ID로 바꿈
const TTS_PREBUILT = ['Zephyr', 'Puck', 'Charon', 'Kore', 'Fenrir', 'Leda', 'Orus', 'Aoede', 'Callirrhoe', 'Autonoe',
  'Enceladus', 'Iapetus', 'Umbriel', 'Algieba', 'Despina', 'Erinome', 'Algenib', 'Rasalgethi', 'Laomedeia', 'Achernar',
  'Alnilam', 'Schedar', 'Gacrux', 'Pulcherrima', 'Achird', 'Zubenelgenubi', 'Vindemiatrix', 'Sadachbia', 'Sadaltager', 'Sulafat'];
const TTS_MAX_CHARS = 2000;     // 장면 하나가 이보다 길면 문장 단위로 다시 나눔
const TTS_INLINE_MAX_CHARS = 900; // inline은 커넥터 시간 제한 때문에 더 짧게
const TTS_URL_LIMIT = 14000;    // Workers URL 한도 16KB보다 조금 작게
const TTS_WORDS_PER_SEC = 2.5;  // 길이 어림용 (영어 내레이션 평균)

/** 대본 → 장면 배열. [Scene 1] / Scene 2: / # 제목 / --- 줄로 나누고, 표시가 없으면 빈 줄(문단)로 나눔 */
function splitScenes(script, maxChars = TTS_MAX_CHARS) {
  const lines = String(script || '').replace(/\r/g, '').split('\n');
  // 장면 표시 줄: [Scene 1 - Dawn] / Scene 2: Night (짧은 제목만) / # 제목 / --- 등. 문장(마침표 등)이 붙은 줄은 대본으로 봄
  const marker = /^\s*(?:\[\s*scene\b[^\]]*\]|\(?\s*scene\s*\d+\s*\)?\s*(?:[:\-–—]\s*[^.!?]{0,40})?|#{1,6}\s.*|-{3,}|={3,}|\*{3,})\s*$/i;
  const hasMarker = lines.some(l => marker.test(l));
  let blocks = [];
  if (hasMarker) {
    let cur = [];
    for (const l of lines) {
      if (marker.test(l)) { if (cur.join('').trim()) blocks.push(cur.join('\n')); cur = []; }
      else cur.push(l);
    }
    if (cur.join('').trim()) blocks.push(cur.join('\n'));
  } else {
    blocks = String(script || '').replace(/\r/g, '').split(/\n\s*\n/);
  }
  blocks = blocks.map(b => b.replace(/\s*\n\s*/g, ' ').trim()).filter(Boolean);
  const out = [];
  for (const b of blocks) {
    if (b.length <= maxChars) { out.push(b); continue; }
    const sentences = b.match(/[^.!?…]+[.!?…]+["')\]]*\s*|[^.!?…]+$/g) || [b];
    let cur = '';
    for (const s of sentences) {
      if (cur && (cur + s).length > maxChars) { out.push(cur.trim()); cur = ''; }
      if (s.length > maxChars) { for (let i = 0; i < s.length; i += maxChars) out.push(s.slice(i, i + maxChars).trim()); continue; }
      cur += s;
    }
    if (cur.trim()) out.push(cur.trim());
  }
  return out;
}

const estSeconds = text => Math.round(String(text).split(/\s+/).filter(Boolean).length / TTS_WORDS_PER_SEC);
const mmss = s => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}`;

/** 확장 목소리 라이브러리 목록 (GET /v1beta/voices). 응답 모양이 문서에 없어 여러 이름을 모두 받아줌 */
async function listVoices(key, { search, pageSize = 50 } = {}) {
  const qs = new URLSearchParams({ page_size: String(pageSize) });
  if (search) qs.set('search', search);
  const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/voices?${qs}`, { headers: { 'x-goog-api-key': key } });
  const text = await r.text();
  let d; try { d = JSON.parse(text); } catch { d = null; }
  if (r.status !== 200) throw new UserError(geminiErrorMessage(r.status, d, text, 'voices'));
  const arr = asArray(d?.voices || d?.items || Object.values(d || {}).find(Array.isArray));
  return arr.map(v => ({
    id: String(v.id || v.voiceId || v.voice_id || String(v.name || '').split('/').pop() || ''),
    name: String(v.displayName || v.display_name || v.name || v.id || ''),
    lang: v.languageCode || v.language_code || '', accent: v.accent || '', gender: v.gender || '', pitch: v.pitch || '',
    desc: v.description || '',
  }));
}

/** 목소리 이름 → API에 넣을 값. 기본 30종·voice_ ID는 그대로, 그 밖(예: Riko)은 라이브러리에서 이름으로 찾아 ID로 */
async function resolveVoice(key, voice) {
  const v = String(voice || TTS_DEFAULT_VOICE).trim();
  const pre = TTS_PREBUILT.find(p => p.toLowerCase() === v.toLowerCase());
  if (pre) return { voice: pre, label: pre };
  if (/^voice(key)?_/i.test(v)) return { voice: v, label: v };
  const found = await listVoices(key, { search: v });
  const hit = found.find(f => f.name.toLowerCase() === v.toLowerCase() || f.id.toLowerCase() === v.toLowerCase())
    || found.find(f => f.name.toLowerCase().startsWith(v.toLowerCase()));
  if (!hit || !hit.id) {
    throw new UserError(`"${v}" 목소리를 찾지 못했어요. tts_voices 도구로 목소리 목록을 검색하거나, 기본 목소리(예: ${TTS_PREBUILT.slice(0, 6).join(', ')}) 중에서 골라 주세요.` +
      (found.length ? ` 비슷한 결과: ${found.slice(0, 5).map(f => `${f.name}(${f.id})`).join(', ')}` : ''));
  }
  return { voice: hit.id, label: `${hit.name} (${hit.id})` };
}

function ttsBody(text, voice, style, legacyVoice = false) {
  const part = { text: String(text) };
  if (style) part.speech_metadata = { style: String(style) };
  return {
    contents: [{ role: 'user', parts: [part] }],
    generationConfig: {
      responseModalities: ['AUDIO'],
      speechConfig: { voiceConfig: legacyVoice ? { prebuiltVoiceConfig: { voiceName: voice } } : { voice } },
    },
  };
}

/** 장면 하나 생성 → { b64, mime } (base64를 풀지 않고 그대로 돌려줌: Workers CPU 절약) */
async function ttsOnce(env, { text, voice, style, model, ms = 300000 }) {
  const key = need(env, 'GEMINI_API_KEY', '제미나이');
  const started = Date.now();
  const left = () => ms - (Date.now() - started);
  try { return await ttsTry(key, { text, voice, style, model }, left); }
  catch (e) {
    if (e instanceof GeminiTimeout) throw new UserError(`음성이 ${Math.round(ms / 1000)}초 안에 오지 않아 중단했어요(클로드는 약 60초까지만 기다려요). max_chars를 줄여 장면을 더 잘게 나누거나 delivery="link"로 받아 주세요.`);
    throw e;
  }
}

async function ttsTry(key, { text, voice, style, model }, left) {
  let res = await geminiOnce(key, model, ttsBody(text, voice, style), left());
  // 문서 예시가 두 가지 형식(voice / prebuiltVoiceConfig.voiceName)이라, 앞의 형식이 거부되면 다른 형식으로 한 번 더
  if (res.status === 400 && /voice/i.test(res.d?.error?.message || res.text) && !/^voice(key)?_/i.test(voice)) {
    const second = await geminiOnce(key, model, ttsBody(text, voice, style, true), left());
    if (second.status === 200) res = second;
  }
  if (res.status !== 200) {
    if (res.status === 404) throw new UserError(`"${model}" 음성 모델을 찾지 못했어요. 기본값 ${TTS_DEFAULT_MODEL}을 쓰거나 TTS_MODEL 값을 확인해 주세요. (${res.d?.error?.message || res.text.slice(0, 200)})`);
    throw new UserError(geminiErrorMessage(res.status, res.d, res.text, model));
  }
  const d = res.d || {};
  if (d.promptFeedback?.blockReason) throw new UserError(`제미나이가 대본을 거절했어요 (사유: ${d.promptFeedback.blockReason}).`);
  const cand = d.candidates?.[0];
  const p = asArray(cand?.content?.parts).find(x => x.inlineData?.data || x.inline_data?.data);
  const inline = p?.inlineData || p?.inline_data;
  if (!inline) throw new UserError(`음성이 오지 않았어요 (종료 사유: ${cand?.finishReason || '알 수 없음'}). 대본이 너무 길면 장면을 더 잘게 나눠 주세요.`);
  return { b64: inline.data, mime: inline.mimeType || inline.mime_type || 'audio/wav', finish: cand?.finishReason };
}

function b64ToBytes(b64) {
  if (typeof Uint8Array.fromBase64 === 'function') return Uint8Array.fromBase64(b64);
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** WAV(또는 헤더 없는 PCM) → { pcm, rate, channels, bits } */
function wavToPcm(bytes, mime = '') {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = (o) => String.fromCharCode(bytes[o], bytes[o + 1], bytes[o + 2], bytes[o + 3]);
  if (bytes.length >= 12 && tag(0) === 'RIFF' && tag(8) === 'WAVE') {
    let rate = 24000, channels = 1, bits = 16, o = 12;
    while (o + 8 <= bytes.length) {
      const id = tag(o); let size = dv.getUint32(o + 4, true);
      if (id === 'fmt ') { channels = dv.getUint16(o + 10, true); rate = dv.getUint32(o + 12, true); bits = dv.getUint16(o + 22, true); }
      if (id === 'data') {
        if (size === 0 || size === 0xffffffff || o + 8 + size > bytes.length) size = bytes.length - o - 8; // 스트리밍식 헤더 대비
        return { pcm: bytes.subarray(o + 8, o + 8 + size), rate, channels, bits };
      }
      o += 8 + size + (size % 2);
    }
    throw new UserError('WAV 안에서 소리 데이터(data)를 찾지 못했어요.');
  }
  const rate = Number(String(mime).match(/rate=(\d+)/)?.[1]) || 24000;
  return { pcm: bytes, rate, channels: 1, bits: 16 };
}

function pcmToWav(chunks, rate = 24000, channels = 1, bits = 16) {
  const len = chunks.reduce((n, c) => n + c.length, 0);
  const out = new Uint8Array(44 + len);
  const dv = new DataView(out.buffer);
  const w = (o, s) => { for (let i = 0; i < 4; i++) out[o + i] = s.charCodeAt(i); };
  w(0, 'RIFF'); dv.setUint32(4, 36 + len, true); w(8, 'WAVE');
  w(12, 'fmt '); dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, channels, true);
  dv.setUint32(24, rate, true); dv.setUint32(28, rate * channels * bits / 8, true); dv.setUint16(32, channels * bits / 8, true); dv.setUint16(34, bits, true);
  w(36, 'data'); dv.setUint32(40, len, true);
  let o = 44; for (const c of chunks) { out.set(c, o); o += c.length; }
  return out;
}

/** 장면 하나의 base64 결과를 그대로 WAV base64로 (이미 WAV면 손대지 않음) */
function b64AsWav(b64, mime) {
  if (/wav/i.test(mime) || String(b64).startsWith('UklGR')) return b64; // 'RIFF'
  const { pcm, rate, channels, bits } = wavToPcm(b64ToBytes(b64), mime);
  const wav = pcmToWav([pcm], rate, channels, bits);
  let s = ''; for (let i = 0; i < wav.length; i += 0x8000) s += String.fromCharCode(...wav.subarray(i, i + 0x8000));
  return btoa(s);
}

function audioLink(origin, secret, { texts, voice, style, model }) {
  const qs = new URLSearchParams();
  qs.set('v', voice); if (style) qs.set('s', style); if (model !== TTS_DEFAULT_MODEL) qs.set('m', model);
  for (const t of texts) qs.append('t', t);
  return `${origin}/audio/${encodeURIComponent(secret)}/?${qs}`;
}

async function tts(env, a, ctx = {}) {
  const key = need(env, 'GEMINI_API_KEY', '제미나이');
  // inline은 클로드 커넥터 응답 시간(약 60초) 안에 끝나야 해서 장면을 더 짧게(약 1분 분량) 나눔
  const maxChars = Number(a.max_chars) || (a.delivery === 'inline' ? TTS_INLINE_MAX_CHARS : TTS_MAX_CHARS);
  const scenes = (Array.isArray(a.scenes) && a.scenes.length ? a.scenes.flatMap(s => splitScenes(s, maxChars))
    : a.split === false ? [splitScenes(a.script, 1e9).join(' ')].filter(Boolean) : splitScenes(a.script, maxChars));
  if (!scenes.length) throw new UserError('읽을 영어 대본(script)을 넣어 주세요.');
  const model = String(a.model || env.TTS_MODEL || TTS_DEFAULT_MODEL).trim().replace(/^models\//, '');
  const style = a.style === '' ? '' : String(a.style || TTS_DEFAULT_STYLE);
  const { voice, label } = await resolveVoice(key, a.voice);
  const totalSec = scenes.reduce((n, s) => n + estSeconds(s), 0);
  const head = `음성 생성 — 모델 ${model} · 목소리 ${label} · 말투 "${style || '(지정 안 함)'}" · 장면 ${scenes.length}개 · 예상 길이 약 ${mmss(totalSec)}`;

  if ((a.delivery || 'link') === 'inline') {
    const idx = Math.min(Math.max(Number(a.scene) || 1, 1), scenes.length) - 1;
    const { b64, mime, finish } = await ttsOnce(env, { text: scenes[idx], voice, style, model, ms: Number(env.GEMINI_TIMEOUT_MS) || GEMINI_DEADLINE_MS });
    const wavB64 = b64AsWav(b64, mime);
    const bytes = Math.floor(wavB64.length * 3 / 4);
    const sec = Math.max(0, (bytes - 44) / 48000);
    const info = `${head}\n장면 ${idx + 1}/${scenes.length} 생성 완료 — WAV 약 ${(bytes / 1048576).toFixed(2)}MB, ${sec.toFixed(1)}초${finish && finish !== 'STOP' ? ` (종료 사유 ${finish})` : ''}\n` +
      `아래 WAV_BASE64 줄 다음의 한 줄 전체가 WAV 파일(base64)이에요. 예: sed -n '/^WAV_BASE64$/{n;p}' 결과파일 | base64 -d > scene${idx + 1}.wav` +
      (idx + 1 < scenes.length ? `\n다음 장면은 scene=${idx + 2}로 다시 호출하세요.` : '') + '\n— 음성: Google Gemini API (무료 등급은 대본이 구글 제품 개선에 쓰일 수 있음)';
    return { content: [{ type: 'text', text: `${info}\nWAV_BASE64\n${wavB64}\nEND_WAV_BASE64` }] };
  }

  const origin = ctx.origin || '';
  const secret = String(env.MCP_PATH_SECRET || '').trim();
  const links = scenes.map((t, i) => `${i + 1}. (${mmss(estSeconds(t))}) ${audioLink(origin, secret, { texts: [t], voice, style, model })}`);
  const all = audioLink(origin, secret, { texts: scenes, voice, style, model });
  return `${head}\n\n` +
    `[장면별 WAV 링크] 링크를 열 때(다운로드할 때) 음성이 만들어져요. 같은 링크를 다시 열면 새로 생성되니(무료 한도 사용, 목소리 결도 조금 달라짐) 한 번만 받으세요.\n` +
    links.join('\n') +
    (all.length <= TTS_URL_LIMIT && scenes.length > 1 ? `\n\n[전체 한 파일로 이어 붙인 WAV]\n${all}` : scenes.length > 1 ? '\n\n(대본이 길어 전체 한 파일 링크는 만들지 않았어요. 장면별로 받아 이어 붙이세요.)' : '') +
    `\n\n받는 방법 예: curl -L -o scene1.wav "<링크>" · 이어 붙이기: ffmpeg -f concat -safe 0 -i list.txt -c copy narration.wav\n` +
    `링크에 서버 비밀주소가 들어 있으니 남에게 공유하지 마세요. 인터넷이 막힌 환경(예: 클라우드 작업공간)에서는 delivery="inline"으로 장면별 호출하세요.\n` +
    `— 음성: Google Gemini API (무료 등급은 대본이 구글 제품 개선에 쓰일 수 있음)`;
}

/** /audio/<비밀주소>/?v=&s=&m=&t=(여러 개) → 장면을 차례로 생성해 하나의 WAV로 */
async function audioDownload(env, url) {
  const p = url.searchParams;
  const texts = p.getAll('t').map(s => s.trim()).filter(Boolean);
  if (!texts.length) return new Response('대본(t)이 없어요.', { status: 400, headers: { 'content-type': 'text/plain; charset=utf-8' } });
  const voice = p.get('v') || TTS_DEFAULT_VOICE;
  const style = p.has('s') ? p.get('s') : TTS_DEFAULT_STYLE;
  const model = p.get('m') || env.TTS_MODEL || TTS_DEFAULT_MODEL;
  try {
    const chunks = []; let fmt = null;
    for (const text of texts) {
      const { b64, mime } = await ttsOnce(env, { text, voice, style, model });
      const w = wavToPcm(b64ToBytes(b64), mime);
      fmt ||= w; chunks.push(w.pcm);
    }
    const wav = pcmToWav(chunks, fmt.rate, fmt.channels, fmt.bits);
    return new Response(wav, { headers: { 'content-type': 'audio/wav', 'content-disposition': 'attachment; filename="narration.wav"', 'cache-control': 'no-store', ...CORS } });
  } catch (e) {
    const msg = e instanceof UserError ? e.message : `서버 내부 오류: ${e?.message || e}`;
    return new Response(msg, { status: e instanceof UserError ? 502 : 500, headers: { 'content-type': 'text/plain; charset=utf-8', ...CORS } });
  }
}

async function ttsVoices(env, a) {
  const key = need(env, 'GEMINI_API_KEY', '제미나이');
  const list = await listVoices(key, { search: a.search, pageSize: Math.min(Number(a.count) || 30, 100) });
  const lines = list.map((v, i) => `${i + 1}. ${v.name}${v.id && v.id !== v.name ? ` [${v.id}]` : ''}` +
    [v.gender, v.lang, v.accent, v.pitch].filter(Boolean).map(x => ` · ${x}`).join('') + (v.desc ? ` — ${v.desc}` : ''));
  return cut(`목소리 목록${a.search ? ` (검색 "${a.search}")` : ''} — ${list.length}개\n` + (lines.join('\n') || '(결과 없음)') +
    `\n\n기본 목소리 30종: ${TTS_PREBUILT.join(', ')}\n출처: Gemini API 목소리 라이브러리(GET /v1beta/voices)`);
}

/* ===================== 도구 목록 ===================== */
// 클로드 규칙: 도구 이름·입력값 이름은 영문/숫자/_/-/. 만 가능 (설명은 한글 OK)

const addressProps = {
  address: { type: 'string', description: '지번 주소 권장 (예: 서울 강남구 대치동 316). pnu를 알면 생략 가능' },
  pnu: { type: 'string', description: '필지고유번호(PNU) 19자리 (선택)' },
};
const toPnuArgs = a => ({ 주소: a.address, PNU: a.pnu });

const TOOLS = [
  {
    name: 'law_search',
    description: '[법령 검색] 법제처 국가법령정보에서 법령·판례·자치법규(조례)·법령해석례·행정규칙을 검색합니다. 결과의 일련번호(id)로 law_text를 호출해 본문을 보세요.',
    inputSchema: { type: 'object', properties: {
      query: { type: 'string', description: '검색어. 예: 도시 및 주거환경정비법, 서울특별시 도시 및 주거환경정비 조례, 조합설립 동의' },
      kind: { type: 'string', enum: Object.keys(LAW_TARGETS), description: '종류 (기본값 법령)' },
      count: { type: 'number', description: '결과 개수 (최대 50, 기본 10)' },
    }, required: ['query'] },
    run: (env, a) => lawSearch(env, { 종류: a.kind, 검색어: a.query, 개수: a.count }),
  },
  {
    name: 'law_text',
    description: '[법령 본문] 법령 전문 또는 특정 조문, 판례·해석례·자치법규 본문을 조회합니다. 법령은 article(예: 제35조)을 넣으면 그 조만 가져옵니다.',
    inputSchema: { type: 'object', properties: {
      id: { type: 'string', description: 'law_search 결과의 일련번호 (법령은 법령일련번호=MST)' },
      kind: { type: 'string', enum: Object.keys(LAW_TARGETS), description: '종류 (기본값 법령)' },
      article: { type: 'string', description: '조문 (법령만). 예: 제35조, 제6조의2' },
    }, required: ['id'] },
    run: (env, a) => lawBody(env, { 종류: a.kind, 일련번호: a.id, 조문: a.article }),
  },
  {
    name: 'apt_trade',
    description: '[실거래가] 국토교통부 아파트·연립다세대 매매 실거래가를 월 단위로 조회합니다.',
    inputSchema: { type: 'object', properties: {
      region: { type: 'string', description: '시군구 이름(예: 강남구, 안양 동안구) 또는 5자리 코드(예: 11680)' },
      deal_ymd: { type: 'string', description: '계약년월 6자리. 예: 202611' },
      house_type: { type: 'string', enum: Object.keys(RTMS), description: '주택 유형 (기본값 아파트)' },
      complex: { type: 'string', description: '(선택) 단지명 일부로 거르기' },
      dong: { type: 'string', description: '(선택) 법정동 이름으로 거르기. 예: 대치동' },
    }, required: ['region', 'deal_ymd'] },
    run: (env, a) => realTrade(env, { 유형: a.house_type, 지역: a.region, 계약년월: a.deal_ymd, 단지명: a.complex, 동: a.dong }),
  },
  {
    name: 'building_register',
    description: '[건축물대장] 주소(또는 PNU)로 건축물대장 표제부/총괄표제부를 조회합니다. 용도·구조·연면적·건폐율·용적률·층수·세대수·사용승인일 등.',
    inputSchema: { type: 'object', properties: {
      ...addressProps,
      sheet: { type: 'string', enum: ['표제부', '총괄'], description: '대장 종류 (기본값 표제부)' },
    } },
    run: (env, a) => buildingRegister(env, { ...toPnuArgs(a), 종류: a.sheet }),
  },
  {
    name: 'land_use_plan',
    description: '[토지이용계획] 주소(또는 PNU)로 용도지역·지구·구역 등 토지이용계획을 조회합니다.',
    inputSchema: { type: 'object', properties: { ...addressProps } },
    run: (env, a) => landUse(env, toPnuArgs(a)),
  },
  {
    name: 'land_price',
    description: '[공시지가] 주소(또는 PNU)로 개별공시지가(원/㎡) 연도별 이력을 조회합니다.',
    inputSchema: { type: 'object', properties: { ...addressProps, year: { type: 'string', description: '(선택) 기준년도. 예: 2026' } } },
    run: (env, a) => landPrice(env, { ...toPnuArgs(a), 기준년도: a.year }),
  },
  {
    name: 'address_to_pnu',
    description: '[주소→PNU] 주소를 필지고유번호(PNU 19자리)로 바꿉니다. 앞 5자리는 시군구코드, 다음 5자리는 법정동코드입니다.',
    inputSchema: { type: 'object', properties: { address: { type: 'string', description: '주소. 예: 서울 강남구 대치동 316' } }, required: ['address'] },
    run: async (env, a) => (await addressToPnu(env, a.address)).map(i => `${i.주소} → PNU ${i.pnu} (시군구 ${i.pnu.slice(0, 5)}, 법정동 ${i.pnu.slice(5, 10)})`).join('\n'),
  },
  {
    name: 'ask_gemini',
    description: '[제미나이] 구글 Gemini에게 질문하고 답을 받아옵니다. 교차검증·다른 관점 비교용. 무료 등급은 입력 내용이 구글 제품 개선에 쓰일 수 있으니 개인정보(이름·연락처·주민번호·소유자명부 등)나 업무 기밀은 보내지 말고, 필요하면 익명화해서 보내세요. 하루 호출 한도가 작으니 꼭 필요할 때만 쓰세요.',
    inputSchema: { type: 'object', properties: {
      question: { type: 'string', description: '제미나이에게 보낼 질문 전문. 앞 대화를 모르니 필요한 맥락을 모두 담으세요.' },
      system: { type: 'string', description: '(선택) 역할·답변 방식 지시. 예: 한국어로 간결하게, 근거를 함께' },
      model: { type: 'string', description: `(선택) 모델 이름. 기본 ${GEMINI_DEFAULT}. 무료 모델: ${GEMINI_FREE_MODELS.join(', ')}` },
      max_tokens: { type: 'number', description: '(선택) 답변 최대 토큰 (기본 4096, 최대 16384)' },
      thinking: { type: 'string', enum: GEMINI_THINKING_LEVELS, description: `(선택) 생각 깊이. 기본 ${GEMINI_THINKING_DEFAULT}. 깊을수록 느려져 60초 제한에 걸릴 수 있어요. minimal은 flash-lite·3.6-flash만 지원` },
    }, required: ['question'] },
    run: (env, a) => askGemini(env, { 질문: a.question, 지시: a.system, 모델: a.model, 최대길이: a.max_tokens, 생각: a.thinking }),
  },
  {
    name: 'tts',
    description: '[음성 생성] 영어 대본을 구글 Gemini TTS로 읽어 WAV(24kHz·모노)로 만듭니다. 장면 표시([Scene 1], ---, # 제목)나 빈 줄로 장면을 나눠 생성합니다. delivery="link"(기본)는 장면별·전체 WAV 다운로드 링크를, delivery="inline"은 장면 하나의 WAV를 base64로 바로 돌려줍니다(인터넷이 막힌 작업공간용, scene으로 장면 번호 지정). 무료 등급은 대본이 구글 제품 개선에 쓰일 수 있으니 개인정보는 넣지 마세요.',
    inputSchema: { type: 'object', properties: {
      script: { type: 'string', description: '읽을 영어 대본 전문. 장면은 [Scene 1] / --- / # 제목 줄이나 빈 줄로 구분' },
      scenes: { type: 'array', items: { type: 'string' }, description: '(선택) 장면별 대본 배열. 주면 script 대신 사용' },
      voice: { type: 'string', description: `(선택) 목소리 이름 또는 voice_ ID. 기본 ${TTS_DEFAULT_VOICE}. 기본 30종 외 이름은 목소리 라이브러리에서 찾아 씀 (tts_voices로 검색)` },
      style: { type: 'string', description: `(선택) 말투 지시(짧게). 기본 "${TTS_DEFAULT_STYLE}". 빈 문자열이면 지시 없음` },
      delivery: { type: 'string', enum: ['link', 'inline'], description: '(선택) link=다운로드 링크(기본), inline=장면 하나를 base64 WAV로 바로' },
      scene: { type: 'number', description: '(inline 전용) 몇 번째 장면을 만들지 (1부터, 기본 1)' },
      split: { type: 'boolean', description: '(선택) false면 장면을 나누지 않고 한 번에 생성 (약 10분 이하)' },
      max_chars: { type: 'number', description: `(선택) 장면 하나의 최대 글자 수, 넘으면 문장 단위로 나눔 (기본 link ${TTS_MAX_CHARS}, inline ${TTS_INLINE_MAX_CHARS})` },
      model: { type: 'string', description: `(선택) 음성 모델. 기본 ${TTS_DEFAULT_MODEL}` },
    } },
    run: (env, a, ctx) => tts(env, a, ctx),
  },
  {
    name: 'tts_voices',
    description: '[음성 목록] Gemini TTS에서 쓸 수 있는 목소리를 검색합니다(이름·ID·성별·억양·설명). tts 도구의 voice에 이름이나 ID를 넣으세요.',
    inputSchema: { type: 'object', properties: {
      search: { type: 'string', description: '(선택) 검색어. 예: Riko, British, narrator, female' },
      count: { type: 'number', description: '(선택) 최대 개수 (기본 30, 최대 100)' },
    } },
    run: (env, a) => ttsVoices(env, a),
  },
];

/* ===================== MCP (Streamable HTTP, stateless) ===================== */

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'POST, GET, OPTIONS',
  'access-control-allow-headers': 'content-type, accept, mcp-session-id, mcp-protocol-version, authorization',
  'access-control-expose-headers': 'mcp-session-id',
};

const json = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { 'content-type': 'application/json; charset=utf-8', ...CORS } });
const rpcResult = (id, result) => ({ jsonrpc: '2.0', id, result });
const rpcError = (id, code, message) => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message } });

async function handleRpc(msg, env, ctx = {}) {
  const { id, method, params } = msg || {};
  if (id === undefined || id === null) return null; // 알림(notification)은 응답 없음
  switch (method) {
    case 'initialize':
      return rpcResult(id, {
        protocolVersion: params?.protocolVersion || '2025-06-18',
        capabilities: { tools: { listChanged: false } },
        serverInfo: SERVER_INFO,
        instructions: '윤성님 개인 MCP 서버. 법령은 law_search → law_text 순서로, 부동산 정보(apt_trade, building_register, land_use_plan, land_price)는 주소로 바로 조회하세요. ask_gemini는 구글 제미나이에게 교차검증을 맡길 때 쓰고, tts는 영어 대본을 음성(WAV)으로 만들 때 쓰세요(목소리 검색은 tts_voices). 개인정보는 보내지 마세요. 결과의 출처를 답변에 밝혀 주세요.',
      });
    case 'ping':
      return rpcResult(id, {});
    case 'tools/list':
      return rpcResult(id, { tools: TOOLS.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })) });
    case 'tools/call': {
      const tool = TOOLS.find(t => t.name === params?.name);
      if (!tool) return rpcError(id, -32602, `없는 도구: ${params?.name}`);
      try {
        const out = await tool.run(env, params?.arguments || {}, ctx);
        // 음성(inline)처럼 길이를 자르면 안 되는 결과는 { content } 그대로
        if (out && typeof out === 'object' && Array.isArray(out.content)) return rpcResult(id, out);
        return rpcResult(id, { content: [{ type: 'text', text: cut(out) }] });
      } catch (e) {
        const msgText = e instanceof UserError ? e.message : `서버 내부 오류: ${e?.message || e}`;
        return rpcResult(id, { content: [{ type: 'text', text: msgText }], isError: true });
      }
    }
    case 'resources/list': return rpcResult(id, { resources: [] });
    case 'prompts/list': return rpcResult(id, { prompts: [] });
    default:
      return rpcError(id, -32601, `지원하지 않는 메서드: ${method}`);
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });

    if (url.pathname === '/' || url.pathname === '') {
      // 값 자체는 보여주지 않고, 등록 여부와 길이만 보여줌 (설정 점검용)
      const st = k => (env[k] ? `등록됨 (${String(env[k]).length}자)` : '없음');
      const sec = env.MCP_PATH_SECRET ? String(env.MCP_PATH_SECRET) : '';
      const note = sec && sec.trim() !== sec ? ' ⚠️ 앞뒤에 공백이 있어요' : '';
      return new Response(
        `my-mcp 서버가 켜져 있어요 (버전 ${SERVER_INFO.version}). 접속 주소는 /mcp/<비밀주소> 입니다.\n도구: ${TOOLS.map(t => t.name).join(', ')}\n\n` +
        `MCP_PATH_SECRET: ${st('MCP_PATH_SECRET')}${note}\n` +
        `LAW_OC: ${st('LAW_OC')}\nDATA_GO_KR_KEY: ${st('DATA_GO_KR_KEY')}\nVWORLD_KEY: ${st('VWORLD_KEY')}\nGEMINI_API_KEY: ${st('GEMINI_API_KEY')}\nGEMINI_MODEL: ${env.GEMINI_MODEL || `(기본값 ${GEMINI_DEFAULT})`}\nTTS_MODEL: ${env.TTS_MODEL || `(기본값 ${TTS_DEFAULT_MODEL})`}\n`,
        { headers: { 'content-type': 'text/plain; charset=utf-8' } });
    }

    const au = url.pathname.match(/^\/audio\/([^/]+)\/?$/);
    if (au) {
      const sec = String(env.MCP_PATH_SECRET || '').trim();
      if (!sec || decodeURIComponent(au[1]).trim() !== sec) return new Response('Not found', { status: 404 });
      if (request.method !== 'GET') return new Response('Method Not Allowed', { status: 405, headers: { allow: 'GET', ...CORS } });
      return audioDownload(env, url);
    }

    const m = url.pathname.match(/^\/mcp\/([^/]+)\/?$/);
    if (!m) return new Response('Not found', { status: 404 });
    const secret = String(env.MCP_PATH_SECRET || '').trim();
    if (!secret || decodeURIComponent(m[1]).trim() !== secret) return new Response('Not found', { status: 404 });

    if (request.method === 'GET' || request.method === 'DELETE') {
      return new Response('Method Not Allowed', { status: 405, headers: { allow: 'POST', ...CORS } });
    }
    if (request.method !== 'POST') return new Response('Method Not Allowed', { status: 405, headers: CORS });

    let body;
    try { body = await request.json(); } catch { return json(rpcError(null, -32700, 'JSON 파싱 오류'), 400); }

    if (Array.isArray(body)) {
      const out = (await Promise.all(body.map(b => handleRpc(b, env, { origin: url.origin })))).filter(Boolean);
      return out.length ? json(out) : new Response(null, { status: 202, headers: CORS });
    }
    const res = await handleRpc(body, env, { origin: url.origin });
    return res ? json(res) : new Response(null, { status: 202, headers: CORS });
  },
};

// 테스트용 내보내기
export const _internal = { xmlItems, joCode, lawdCode, splitPnu, flattenArticles, TOOLS, handleRpc, splitScenes, wavToPcm, pcmToWav };
