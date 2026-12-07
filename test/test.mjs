// 외부 API를 흉내 내서 MCP 프로토콜과 파싱을 점검하는 간단한 테스트
import worker, { _internal } from '../src/index.js';
import assert from 'node:assert/strict';

const env = { MCP_PATH_SECRET: 's3cret', LAW_OC: 'test', DATA_GO_KR_KEY: 'k+/=', VWORLD_KEY: 'vk', GEMINI_API_KEY: 'gk' };
let geminiMode = 'ok';
const geminiReqs = [];
const ttsReqs = [];
let ttsMode = 'ok';
const calls = [];
globalThis.fetch = async (url, init) => {
  url = String(url); calls.push(url);
  const ok = (b, type='application/json') => new Response(typeof b === 'string' ? b : JSON.stringify(b), { headers: { 'content-type': type } });
  if (url.includes('lawSearch.do')) return ok({ LawSearch: { totalCnt: '1', law: { 법령명한글: '도시 및 주거환경정비법', 법령일련번호: '270000', 시행일자: '20260101', 법령구분명: '법률' } } });
  if (url.includes('lawService.do')) return ok({ 법령: { 기본정보: { 법령명_한글: '도시 및 주거환경정비법', 시행일자: '20260101' }, 조문: { 조문단위: [{ 조문여부: '조문', 조문내용: '제35조(조합설립인가 등)', 항: [{ 항내용: '① 시장·군수등…', 호: [{ 호내용: '1. 정관' }] }] }] } } });
  if (url.includes('RTMSDataSvcAptTrade')) return ok(`<response><header><resultCode>000</resultCode><resultMsg>OK</resultMsg></header><body><items><item><aptNm>은마</aptNm><dealAmount>  250,000</dealAmount><dealYear>2026</dealYear><dealMonth>11</dealMonth><dealDay>3</dealDay><umdNm>대치동</umdNm><jibun>316</jibun><excluUseAr>84.43</excluUseAr><floor>10</floor></item></items><totalCount>1</totalCount></body></response>`, 'application/xml');
  if (url.includes('req/search')) return ok({ response: { status: 'OK', result: { items: [{ id: '1168010600103160000', address: { parcel: '서울특별시 강남구 대치동 316' } }] } } });
  if (url.includes('BldRgstHubService')) return ok(`<response><header><resultCode>00</resultCode></header><body><items><item><bldNm>은마아파트</bldNm><mainPurpsCdNm>공동주택</mainPurpsCdNm><vlRat>204.25</vlRat><grndFlrCnt>14</grndFlrCnt><hhldCnt>4424</hhldCnt><useAprDay>19791206</useAprDay><platPlc>서울특별시 강남구 대치동 316</platPlc></item></items><totalCount>1</totalCount></body></response>`);
  if (url.includes('getLandUseAttr')) return ok({ landUses: { field: [{ prposAreaDstrcCodeNm: '제3종일반주거지역', cnflcAtNm: '포함' }, { prposAreaDstrcCodeNm: '제3종일반주거지역', cnflcAtNm: '포함' }] } });
  if (url.includes('getIndvdLandPriceAttr')) return ok({ indvdLandPrices: { field: [{ stdrYear: '2025', stdrMt: '01', pblntfPclnd: '30000000' }, { stdrYear: '2026', stdrMt: '01', pblntfPclnd: '32000000' }] } });
  if (url.includes('generativelanguage.googleapis.com/v1beta/voices')) {
    ttsReqs.push({ url, headers: init?.headers });
    return ok({ voices: [{ id: 'voice_riko123', displayName: 'Riko', languageCode: 'en-US', gender: 'FEMALE', description: 'warm narrator' }] });
  }
  if (url.includes('-tts:generateContent')) {
    const body = JSON.parse(init.body);
    ttsReqs.push({ url, headers: init.headers, body });
    if (ttsMode === 'legacy' && body.generationConfig.speechConfig.voiceConfig.voice) return new Response(JSON.stringify({ error: { code: 400, message: 'Invalid JSON payload received. Unknown name "voice"' } }), { status: 400 });
    if (ttsMode === '429') return new Response(JSON.stringify({ error: { code: 429, message: 'Quota exceeded' } }), { status: 429 });
    // 가짜 소리: 글자 수만큼 샘플(16비트) → WAV
    const n = body.contents[0].parts[0].text.length;
    const pcm = new Uint8Array(n * 2).map((_, i) => i % 251);
    const wav = _internal.pcmToWav([pcm], 24000, 1, 16);
    const data = Buffer.from(ttsMode === 'pcm' ? pcm : wav).toString('base64');
    return ok({ candidates: [{ content: { parts: [{ inlineData: { mimeType: ttsMode === 'pcm' ? 'audio/L16;codec=pcm;rate=24000' : 'audio/wav', data } }] }, finishReason: 'STOP' }] });
  }
  if (url.includes('generativelanguage.googleapis.com')) {
    geminiReqs.push({ url, headers: init.headers, body: JSON.parse(init.body) });
    if (geminiMode === 'slow-primary' && url.includes('gemini-3.8-flash')) return new Promise((_, rej) => init.signal.addEventListener('abort', () => rej(new DOMException('aborted', 'AbortError'))));
    if (geminiMode === 'slow') return new Promise((_, rej) => init.signal.addEventListener('abort', () => rej(new DOMException('aborted', 'AbortError'))));
    if (geminiMode === '503-then-ok' && url.includes('gemini-3.8-flash')) return new Response(JSON.stringify({ error: { code: 503, message: 'high demand' } }), { status: 503 });
    if (geminiMode === '429' || (geminiMode === '429-then-ok' && url.includes('gemini-3.8-flash'))) return new Response(JSON.stringify({ error: { code: 429, message: 'Quota exceeded' } }), { status: 429 });
    return ok({ candidates: [{ content: { parts: [{ text: '생각 중', thought: true }, { text: '제미나이 답변입니다.' }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 7 } });
  }
  return new Response('unexpected', { status: 500 });
};

const post = async (body, path = '/mcp/s3cret') => worker.fetch(new Request('https://x.dev' + path, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: JSON.stringify(body) }), env);
const call = async (name, args) => (await (await post({ jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name, arguments: args } })).json()).result;

// 1) 비밀주소
assert.equal((await post({ jsonrpc: '2.0', id: 1, method: 'initialize' }, '/mcp/wrong')).status, 404);
// 2) initialize / notification / tools/list
const init = await (await post({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } })).json();
assert.equal(init.result.serverInfo.name, 'my-mcp');
assert.equal((await post({ jsonrpc: '2.0', method: 'notifications/initialized' })).status, 202);
const list = await (await post({ jsonrpc: '2.0', id: 2, method: 'tools/list' })).json();
console.log('도구:', list.result.tools.map(t => t.name).join(', '));
// 3) 각 도구
// 클로드 규칙 검사: 도구 이름/입력값 이름은 영문·숫자·_.- 만
for (const t of list.result.tools) {
  assert.match(t.name, /^[a-zA-Z0-9_-]{1,64}$/, '도구 이름: ' + t.name);
  for (const k of Object.keys(t.inputSchema.properties || {})) assert.match(k, /^[a-zA-Z0-9_.-]{1,64}$/, `${t.name} 입력값: ${k}`);
}
for (const [n, a] of [
  ['law_search', { query: '도시정비법' }],
  ['law_text', { id: '270000', article: '제35조' }],
  ['apt_trade', { region: '강남구', deal_ymd: '202611' }],
  ['building_register', { address: '서울 강남구 대치동 316' }],
  ['land_use_plan', { address: '서울 강남구 대치동 316' }],
  ['land_price', { pnu: '1168010600103160000' }],
  ['address_to_pnu', { address: '대치동 316' }],
  ['ask_gemini', { question: '서울의 수도는?', system: '한국어로' }],
]) {
  const r = await call(n, a);
  assert.ok(!r.isError, n + ': ' + r.content[0].text);
  console.log(`\n### ${n}\n` + r.content[0].text);
}
// 4) 오류 처리
const bad = await call('apt_trade', { region: '없는구', deal_ymd: '202611' });
assert.ok(bad.isError);
assert.ok(calls.some(u => u.includes('JO=003500')), '조문코드');
assert.ok(calls.some(u => u.includes('platGbCd=0&bun=0316&ji=0000')), 'PNU 분해');
assert.ok(calls.some(u => u.includes('serviceKey=k%2B%2F%3D')), '키 인코딩');
// 5) 제미나이: 키는 주소가 아니라 헤더로, 생각(thought) 부분은 빼고, 한도 초과 시 대체 모델
const g0 = geminiReqs[0];
assert.ok(g0.url.endsWith('/models/gemini-3.8-flash:generateContent') && !g0.url.includes('gk'), '키가 URL에 없어야 함');
assert.equal(g0.headers['x-goog-api-key'], 'gk');
assert.equal(g0.body.systemInstruction.parts[0].text, '한국어로');
assert.equal(g0.body.generationConfig.thinkingConfig.thinkingLevel, 'low', '생각 기본값 low');
geminiMode = '429-then-ok';
let g = await call('ask_gemini', { question: 'q' });
assert.ok(!g.isError && g.content[0].text.includes('gemini-3.5-flash-lite로 대신'), g.content[0].text);
assert.ok(!g.content[0].text.includes('생각 중'));
g = await call('ask_gemini', { question: 'q', model: 'gemini-3.8-flash' });
assert.ok(g.isError && g.content[0].text.includes('무료 한도'), '모델 지정 시 대체 안 함');
geminiMode = '503-then-ok';
g = await call('ask_gemini', { question: 'q' });
assert.ok(!g.isError && g.content[0].text.includes('혼잡해서(503)'), g.content[0].text);
g = await call('ask_gemini', { question: 'q', model: 'gemini-3.8-flash' });
assert.ok(g.isError && g.content[0].text.includes('혼잡해요(503)'));
geminiMode = 'ok';
g = await call('ask_gemini', { question: 'q', thinking: 'minimal' });
assert.equal(geminiReqs.at(-1).body.generationConfig.thinkingConfig.thinkingLevel, 'minimal');
assert.ok(/생각 minimal · [\d.]+초/.test(g.content[0].text), g.content[0].text);
g = await call('ask_gemini', { question: 'q', thinking: 'max' });
assert.ok(g.isError && g.content[0].text.includes('thinking 값'));
// 시간 초과: 클로드 60초 제한 전에 끊고 안내
geminiMode = 'slow';
const slowRes = await (await worker.fetch(new Request('https://x.dev/mcp/s3cret', { method: 'POST', body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'ask_gemini', arguments: { question: 'q' } } }) }), { ...env, GEMINI_TIMEOUT_MS: '50' })).json();
assert.ok(slowRes.result.isError && slowRes.result.content[0].text.includes('초 안에 오지 않아'), JSON.stringify(slowRes));
geminiMode = 'slow-primary';
const slow2 = await (await worker.fetch(new Request('https://x.dev/mcp/s3cret', { method: 'POST', body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'ask_gemini', arguments: { question: 'q' } } }) }), { ...env, GEMINI_TIMEOUT_MS: '200' })).json();
assert.ok(!slow2.result.isError && slow2.result.content[0].text.includes('답하지 않아서 gemini-3.5-flash-lite로 대신'), JSON.stringify(slow2));
geminiMode = 'ok';
g = await (await post({ jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name: 'ask_gemini', arguments: { question: 'q' } } })).json();
const noKey = await (await worker.fetch(new Request('https://x.dev/mcp/s3cret', { method: 'POST', body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'ask_gemini', arguments: { question: 'q' } } }) }), { ...env, GEMINI_API_KEY: '' })).json();
assert.ok(noKey.result.isError && noKey.result.content[0].text.includes('GEMINI_API_KEY'));
const home = await (await worker.fetch(new Request('https://x.dev/'), env)).text();
assert.ok(home.includes('GEMINI_API_KEY: 등록됨') && !home.includes('gk\n'));

// 6) 음성(tts)
const { splitScenes, wavToPcm } = _internal;
const script = `[Scene 1]\nMars has a day that is a little longer than ours.\nIt lasts 24 hours and 39 minutes.\n\n---\nScene 2: Night\nAt night the sky turns dark blue.\n\n# Scene 3\nDawn on Mars is blue.`;
assert.deepEqual(splitScenes(script), ['Mars has a day that is a little longer than ours. It lasts 24 hours and 39 minutes.', 'At night the sky turns dark blue.', 'Dawn on Mars is blue.']);
assert.deepEqual(splitScenes('First paragraph.\n\nSecond paragraph.'), ['First paragraph.', 'Second paragraph.']);
assert.deepEqual(splitScenes('Scene 2: The sun rises. It is cold.'), ['Scene 2: The sun rises. It is cold.'], '문장이 붙은 줄은 대본으로');
const long = splitScenes('One two three. Four five six. Seven eight nine.', 20);
assert.ok(long.length === 3 && long.every(x => x.length <= 20), '긴 장면은 문장 단위로: ' + JSON.stringify(long));

// 6-1) 링크 방식(기본): 목소리 Riko → 라이브러리 ID, 링크 3개 + 전체 링크, 이 단계에선 음성 생성 안 함
let t = await call('tts', { script });
assert.ok(!t.isError, t.content[0].text);
let txt = t.content[0].text;
console.log('\n### tts (link)\n' + txt);
assert.ok(txt.includes('Riko (voice_riko123)') && txt.includes('gemini-3.8-flash-tts') && txt.includes('장면 3개'));
assert.ok(ttsReqs[0].url.includes('/v1beta/voices?') && ttsReqs[0].url.includes('search=Riko') && ttsReqs[0].headers['x-goog-api-key'] === 'gk' && !ttsReqs[0].url.includes('gk'));
assert.ok(!ttsReqs.some(r => r.url.includes(':generateContent')), '링크 방식은 다운로드 때 생성');
const links = [...txt.matchAll(/https:\/\/x\.dev\/audio\/s3cret\/\?\S+/g)].map(m => m[0]);
assert.equal(links.length, 4, '장면 3 + 전체 1');
// 장면 링크 다운로드 → WAV
let r = await worker.fetch(new Request(links[0]), env);
assert.equal(r.status, 200); assert.equal(r.headers.get('content-type'), 'audio/wav');
let wav = new Uint8Array(await r.arrayBuffer());
let parsed = wavToPcm(wav);
assert.equal(parsed.rate, 24000); assert.equal(parsed.channels, 1); assert.equal(parsed.bits, 16);
assert.equal(parsed.pcm.length, splitScenes(script)[0].length * 2);
const req0 = ttsReqs.find(x => x.url.includes(':generateContent'));
assert.ok(req0.url.endsWith('/models/gemini-3.8-flash-tts:generateContent'));
assert.deepEqual(req0.body.generationConfig.responseModalities, ['AUDIO']);
assert.equal(req0.body.generationConfig.speechConfig.voiceConfig.voice, 'voice_riko123');
assert.ok(/podcast/i.test(req0.body.contents[0].parts[0].speech_metadata.style));
// 전체 링크 → 장면 3개를 이어 붙인 한 파일
r = await worker.fetch(new Request(links[3]), env);
parsed = wavToPcm(new Uint8Array(await r.arrayBuffer()));
assert.equal(parsed.pcm.length, splitScenes(script).join('').length * 2, '이어 붙인 길이');
// 헤더 없는 PCM이 와도 WAV로
ttsMode = 'pcm';
r = await worker.fetch(new Request(links[1]), env);
parsed = wavToPcm(new Uint8Array(await r.arrayBuffer()));
assert.equal(parsed.pcm.length, splitScenes(script)[1].length * 2);
// 비밀주소가 틀리면 404, 한도 초과면 오류 문구
assert.equal((await worker.fetch(new Request(links[0].replace('s3cret', 'nope')), env)).status, 404);
ttsMode = '429';
r = await worker.fetch(new Request(links[0]), env);
assert.equal(r.status, 502); assert.ok((await r.text()).includes('무료 한도'));

// 6-2) inline 방식: 기본 목소리(프리빌트)는 목록 조회 없이, 장면 2를 base64 WAV로
ttsMode = 'ok'; ttsReqs.length = 0;
t = await call('tts', { script, voice: 'kore', delivery: 'inline', scene: 2, style: 'cheerful' });
assert.ok(!t.isError, t.content[0].text);
txt = t.content[0].text;
assert.ok(!ttsReqs.some(x => x.url.includes('/voices')), '프리빌트는 조회 안 함');
assert.equal(ttsReqs[0].body.generationConfig.speechConfig.voiceConfig.voice, 'Kore');
assert.equal(ttsReqs[0].body.contents[0].parts[0].speech_metadata.style, 'cheerful');
const b64 = txt.split('\nWAV_BASE64\n')[1].split('\nEND_WAV_BASE64')[0];
parsed = wavToPcm(new Uint8Array(Buffer.from(b64, 'base64')));
assert.equal(parsed.pcm.length, splitScenes(script)[1].length * 2);
assert.ok(txt.includes('장면 2/3') && txt.includes('scene=3'));
// 큰 결과도 잘리지 않아야 함 (20,000자 자르기 예외)
const big = 'This is a fairly long sentence for testing. '.repeat(300);
t = await call('tts', { script: big, voice: 'Kore', delivery: 'inline', split: false });
const b64big = t.content[0].text.split('\nWAV_BASE64\n')[1].split('\nEND_WAV_BASE64')[0];
assert.ok(b64big.length > 20000 && wavToPcm(new Uint8Array(Buffer.from(b64big, 'base64'))).pcm.length === big.trim().length * 2, '잘리지 않음');
// PCM으로 와도 inline 결과는 WAV
ttsMode = 'pcm';
t = await call('tts', { script: 'Hello there.', voice: 'Kore', delivery: 'inline' });
assert.ok(t.content[0].text.split('\nWAV_BASE64\n')[1].startsWith('UklGR'));
// 예전 요청 형식(prebuiltVoiceConfig)만 받는 경우 한 번 더 시도
ttsMode = 'legacy'; ttsReqs.length = 0;
t = await call('tts', { script: 'Hello there.', voice: 'Kore', delivery: 'inline' });
assert.ok(!t.isError, t.content[0].text);
assert.equal(ttsReqs[1].body.generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName, 'Kore');
ttsMode = 'ok';
// 없는 목소리 · 빈 대본
t = await call('tts', { script: 'Hi.', voice: 'Nobody' });
assert.ok(t.isError && t.content[0].text.includes('찾지 못했어요'));
t = await call('tts', { script: '   ' });
assert.ok(t.isError && t.content[0].text.includes('대본'));
// 목소리 목록
t = await call('tts_voices', { search: 'Riko' });
assert.ok(!t.isError && t.content[0].text.includes('Riko [voice_riko123]'));
console.log('\n### tts_voices\n' + t.content[0].text);

console.log('\n모든 테스트 통과 ✅');
