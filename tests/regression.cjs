const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const {test} = require('node:test');
require('node:events').setMaxListeners(0);
const root = path.join(__dirname,'..');
const source = file => fs.readFileSync(path.join(root,file),'utf8');
const core = {URL}; vm.runInNewContext(source('core.js'),core);
const CS = core.CS;
const tick = () => new Promise(resolve => setImmediate(resolve));
test('mask common personal data and keep harmless symptoms', () => {
  const masked = CS.mask('이름: 홍길동\n주소: 서울시 예시로 1\na@b.com 010-1234-5678 900101-1234567\nSSD 인식 불가');
  for (const value of ['홍길동','서울시','a@b.com','010-1234','900101']) assert.ok(!masked.includes(value));
  assert.ok(masked.includes('SSD 인식 불가'));
});
test('origin permission is exact and rejects unsafe schemes/wildcards', () => {
  assert.equal(CS.originPattern('https://sell.example.com/path'),'https://sell.example.com/*');
  for (const value of ['file:///x','https://*.example.com','https://user:pass@example.com','https://example.com:8443']) assert.throws(() => CS.originPattern(value));
});
test('response joins visible parts and rejects blocked/truncated/empty output', () => {
  assert.equal(CS.parseResponse({candidates:[{finishReason:'STOP',content:{parts:[{text:'hidden',thought:true},{text:'hello '},{text:'world'}]}}]}),'hello world');
  for (const value of [{},{promptFeedback:{blockReason:'SAFETY'}},{candidates:[{finishReason:'MAX_TOKENS'}]},{candidates:[{content:{parts:[]}}]}]) assert.throws(() => CS.parseResponse(value));
});
function background(fetchImpl, storageGet, overrides={}) {
  let listener; const requests=[], sent=[];
  const event = () => ({addListener(){}});
  const chrome={runtime:{id:'test',getURL:f=>'chrome-extension://test/'+f,onMessage:{addListener(fn){listener=fn;}},onInstalled:event(),onStartup:event(),openOptionsPage:async()=>{}},permissions:{getAll:async()=>({origins:[]}),contains:async()=>true,onAdded:event(),onRemoved:event()},storage:{local:{setAccessLevel:async()=>{},get:storageGet || (async()=>({geminiApiKey:'fake-key'}))}},scripting:{getRegisteredContentScripts:async()=>[],registerContentScripts:async()=>{},unregisterContentScripts:async()=>{}},tabs:{onRemoved:event(),sendMessage:async(...args)=>{sent.push(args);return {ok:true};},query:async()=>[]},commands:{onCommand:event()},action:{onClicked:event()}};
  const context = vm.createContext({chrome,URL,AbortController,setTimeout,clearTimeout,console,TypeError,fetch:async(url,options)=>{requests.push({url,options});return fetchImpl(url,options);},...overrides});
  context.importScripts = file => vm.runInContext(source(file),context);
  vm.runInContext(source('background.js'),context);
  const sender={id:'test',tab:{id:1},frameId:0,url:'https://shop.example/',origin:'https://shop.example'};
  return {requests,sent,call:(data,custom=sender)=>new Promise(resolve=>listener(data,custom,resolve))};
}
const request = id => ({action:'generate',mode:'standard',text:'test inquiry',requestId:id});
test('background uses header key and separate system instructions',async()=>{
  const bg=background(async()=>({ok:true,json:async()=>({candidates:[{finishReason:'STOP',content:{parts:[{text:'answer'}]}}]})}));
  assert.equal((await bg.call(request('1'))).result,'answer');
  const {url,options}=bg.requests[0]; assert.ok(!url.includes('fake-key')); assert.equal(options.headers['x-goog-api-key'],'fake-key');
  const body=JSON.parse(options.body);assert.equal(body.contents[0].parts[0].text,'test inquiry');assert.ok(body.systemInstruction.parts[0].text.includes('만들어내지'));
});
test('HTTP failures and safety blocks are errors',async()=>{
  for (const status of [401,403,404,429,500]) {
    const bg=background(async()=>({ok:false,status}));assert.ok((await bg.call(request('x'))).error);
  }
  const bg=background(async()=>({ok:true,json:async()=>({promptFeedback:{blockReason:'SAFETY'}})}));assert.ok((await bg.call(request('x'))).error);
});
test('cancel during storage lookup prevents network request',async()=>{
  let release;const bg=background(async()=>{throw Error('must not fetch');},()=>new Promise(r=>{release=r;}));
  const result=bg.call(request('early'));await tick();await bg.call({action:'cancel',requestId:'early'});release({geminiApiKey:'fake-key'});
  assert.match((await result).error,/취소/);assert.equal(bg.requests.length,0);
});
test('new request aborts previous fetch; matching cancel aborts current',async()=>{
  const bg=background((url,{signal})=>new Promise((resolve,reject)=>signal.addEventListener('abort',()=>reject(Error('aborted')))));
  const first=bg.call(request('a'));await tick();const second=bg.call(request('b'));await tick();
  assert.match((await first).error,/취소/);await bg.call({action:'cancel',requestId:'b'});assert.match((await second).error,/취소/);
});
test('timeout aborts network and reports actionable error',async()=>{
  let expire;
  const bg=background((url,{signal})=>new Promise((resolve,reject)=>signal.addEventListener('abort',()=>reject(Error('aborted')))),undefined,{setTimeout(fn){expire=fn;return 1;},clearTimeout(){}});
  const result=bg.call(request('timeout'));await tick();expire();assert.match((await result).error,/시간이 초과/);
});
test('invalid request and missing key never make API calls',async()=>{
  const bg=background(async()=>{throw Error('must not fetch');},async()=>({}));
  assert.ok((await bg.call({...request('bad'),mode:'unknown'})).error);
  assert.ok((await bg.call({...request('long'),text:'x'.repeat(12001)})).error);
  assert.match((await bg.call(request('no-key'))).error,/API 키/);assert.equal(bg.requests.length,0);
});
class Element {
  constructor(){this.events={};this.style={};this.value='';this.checked=false;this.disabled=false;this.isConnected=true;this.attrs={};}
  addEventListener(type,fn,options={}) { (this.events[type]??=[]).push(fn); options.signal?.addEventListener('abort',()=>{this.events[type]=this.events[type].filter(x=>x!==fn);},{once:true}); }
  async fire(type,event={}){for(const fn of [...(this.events[type]||[])])await fn({target:this,...event});}
  appendChild(child){(this.children??=[]).push(child);}
  setAttribute(k,v){this.attrs[k]=v;} remove(){this.isConnected=false;} focus(){} select(){this.selected=true;}
  getBoundingClientRect(){return {left:16,top:24,width:480,height:600};} setPointerCapture(){} closest(){return null;}
  attachShadow(){const ids={};this.shadow={getElementById:id=>ids[id]??(ids[id]=new Element()),querySelector:()=>ids.card??(ids.card=new Element()),append(child){(this.children??=[]).push(child);}};return this.shadow;}
}
function ui() {
  let listener,id=0;const hosts=[],pending=[],messages=[];const win=new Element();win.top=win;win.innerWidth=1200;win.innerHeight=900;win.getSelection=()=>({toString:()=> 'sample'});
  const doc=new Element();doc.activeElement=new Element();doc.hasFocus=()=>true;doc.createElement=tag=>{const el=new Element();if(tag==='div')hosts.push(el);return el;};doc.documentElement={appendChild(){}};
  const context={window:win,document:doc,CS,AbortController,crypto:{randomUUID:()=>String(++id)},innerWidth:1200,innerHeight:900,confirm:()=>true,alert(){},navigator:{clipboard:{writeText:async()=>{throw Error('denied');}}},chrome:{runtime:{id:'test',onMessage:{addListener(fn){listener=fn;}},sendMessage: req=> req.action==='generate'?new Promise(resolve=>pending.push({req,resolve})):Promise.resolve({ok:true})}}};
  const originalSend = context.chrome.runtime.sendMessage; context.chrome.runtime.sendMessage = req => {messages.push(req);return originalSend(req);};
  vm.runInNewContext(source('content.js'),context);
  return {get listener(){return listener;},pending,messages,win,doc,context,hosts,collect(){listener({action:'collectSelection'},{id:'test'},()=>{});},open(text='sample'){listener({action:'showCard',text},{id:'test'},()=>{});return hosts.at(-1).shadow;},show(req){listener(req,{id:'test'},()=>{});return hosts.at(-1).shadow;}, async start(s){return s.getElementById('generate').fire('click');}};
}
test('late old-mode response cannot overwrite new-mode reply',async()=>{
  const u=ui(),s=u.open();const old=u.start(s);await tick();await s.getElementById('policy').fire('click');
  const next=u.start(s);await tick();u.pending[1].resolve({result:'policy answer'});await next;u.pending[0].resolve({result:'old answer'});await old;
  assert.equal(s.getElementById('output').value,'policy answer');
});
test('copy failure keeps card and reply; completed old copy cannot close new card',async()=>{
  const u=ui(),s=u.open();s.getElementById('output').value='edited';await s.getElementById('output').fire('input');
  await s.getElementById('copy').fire('click');assert.equal(u.hosts[0].isConnected,true);assert.equal(s.getElementById('output').value,'edited');assert.match(s.getElementById('status').textContent,/복사하지 못/);
  let finish;u.context.navigator.clipboard.writeText=()=>new Promise(r=>{finish=r;});const copying=s.getElementById('copy').fire('click');u.open('new inquiry');finish();await copying;assert.equal(u.hosts.at(-1).isConnected,true);
});
test('drafts survive close/reopen and old card listeners are removed',async()=>{
  const u=ui();let s=u.open();s.getElementById('output').value='my draft';await s.getElementById('output').fire('input');await s.getElementById('close').fire('click');s=u.open();assert.equal(s.getElementById('output').value,'');assert.equal(s.getElementById('copy').disabled,true);
  s.getElementById('reuse').value='0';await s.getElementById('reuse').fire('change');assert.equal(s.getElementById('output').value,'my draft');
  for(let i=0;i<12;i++)u.open('query '+i);
  assert.equal(u.win.events.resize.length,1);assert.equal(u.doc.events.pointerdown.length,1);
  for(const host of u.hosts.slice(0,-1))assert.equal(host.shadow.getElementById('drag').events.pointermove.length,0);
});
test('textarea selection is read and inactive frame does not submit',async()=>{
  const u=ui();u.doc.activeElement={tagName:'TEXTAREA',value:'prefix SELECT suffix',selectionStart:7,selectionEnd:13};
  u.collect();await tick();assert.equal(u.messages[0].text,'SELECT');
  u.doc.hasFocus=()=>false;u.collect();await tick();assert.equal(u.messages.length,1);
  u.doc.hasFocus=()=>true;u.doc.activeElement={tagName:'IFRAME'};u.collect();await tick();assert.equal(u.messages.length,1);
});

// ---- v4.1 추가 테스트 ----
test('mask keeps order numbers and serials but hides phone/RRN variants', () => {
  for (const value of ['주문번호 2024120112345678','SN0101234567','S/N: 0101234567','시리얼 번호 0101234567','가격 1,234,000원','날짜 2024.12.01']) assert.equal(CS.mask(value), value);
  for (const value of ['+82 10-1234-5678','01012345678','010-1234-5678','02)123-4567','0504-1234-5678','9001011234567','900101 - 1234567']) assert.match(CS.mask(value), /^\[(전화번호|주민등록번호)\]$/);
});
test('standard prompt keeps PC hardware checklist', () => {
  const prompt = CS.systemPrompt('standard');
  for (const word of ['재장착','교차 테스트','S/N','그래픽카드']) assert.ok(prompt.includes(word), word);
});
test('selection forwards quick mode setting and only top-frame anchors', async () => {
  const bg = background(async()=>{throw Error('must not fetch');}, async()=>({quickMode:true}));
  const anchor = {left:10,top:20,bottom:40};
  await bg.call({action:'selection',text:'문의',anchor,anchorId:'a1'});
  const card = bg.sent.at(-1)[1];
  assert.equal(card.quick, true); assert.deepEqual({...card.anchor}, anchor); assert.equal(card.anchorId, 'a1');
  await bg.call({action:'selection',text:'문의',anchor}, {id:'test',tab:{id:1},frameId:3,url:'https://shop.example/',origin:'https://shop.example'});
  assert.equal(bg.sent.at(-1)[1].anchor, null);
  const off = background(async()=>{throw Error('must not fetch');}, async()=>({}));
  await off.call({action:'selection',text:'문의'}); assert.equal(off.sent.at(-1)[1].quick, false);
});
test('quick mode generates immediately without checkbox; default mode still waits', async () => {
  const u = ui(), s = u.show({action:'showCard',text:'quick inquiry',quick:true});
  await tick(); assert.equal(u.pending.length, 1); assert.equal(u.pending[0].req.text, 'quick inquiry');
  
  u.pending[0].resolve({result:'fast answer'}); await tick(); assert.equal(s.getElementById('output').value, 'fast answer');
  await s.getElementById('polish').fire('click'); await tick();
  assert.equal(u.pending.length, 2); assert.equal(u.pending[1].req.mode, 'polish');
  const normal = ui(); normal.show({action:'showCard',text:'normal',quick:false}); await tick(); assert.equal(normal.pending.length, 0);
  const empty = ui(); empty.show({action:'showCard',text:'',quick:true}); await tick(); assert.equal(empty.pending.length, 0);
});
test('card is placed near the top-frame selection anchor', () => {
  const u = ui();
  const card = u.show({action:'showCard',text:'x',anchor:{left:100,top:200,bottom:220}}).querySelector('.card');
  assert.equal(card.style.left, '100px'); assert.equal(card.style.top, '232px');
  // 가짜 카드 480x600, 화면 1200x900: 아래 공간이 없으면 선택 영역 위로, 왼쪽은 화면 안으로 맞춤
  const low = u.show({action:'showCard',text:'y',anchor:{left:1000,top:700,bottom:720}}).querySelector('.card');
  assert.equal(low.style.left, '712px'); assert.equal(low.style.top, '88px');
});
test('iframe anchor positions the card in either arrival order and ignores unknown frames', async () => {
  const u = ui(), child = {};
  u.doc.querySelectorAll = () => [{contentWindow:child,clientLeft:2,clientTop:2,getBoundingClientRect:()=>({left:50,top:60})}];
  const rect = {left:10,top:20,bottom:30};
  await u.win.fire('message', {data:{type:'GEMINI_CS_ANCHOR',id:'f1',rect},source:child});
  let card = u.show({action:'showCard',text:'a',anchorId:'f1'}).querySelector('.card');
  assert.equal(card.style.left, '62px'); assert.equal(card.style.top, '104px');
  card = u.show({action:'showCard',text:'b',anchorId:'f2'}).querySelector('.card');
  assert.equal(card.style.left, undefined);
  await u.win.fire('message', {data:{type:'GEMINI_CS_ANCHOR',id:'f2',rect},source:{}});
  assert.equal(card.style.left, undefined);
  await u.win.fire('message', {data:{type:'GEMINI_CS_ANCHOR',id:'f2',rect},source:child});
  assert.equal(card.style.left, '62px');
});

test('input change marks cached answer stale and prevents copying across modes and reopen',async()=>{
 const u=ui(),s=u.open();const first=u.start(s);await tick();u.pending[0].resolve({result:'answer to OLD input'});await first;
 await s.getElementById('polish').fire('click');
 s.getElementById('input').value='entirely NEW inquiry';await s.getElementById('input').fire('input');
 await s.getElementById('standard').fire('click');
 assert.equal(s.getElementById('output').value,'answer to OLD input');assert.equal(s.getElementById('copy').disabled,true);
 assert.match(s.getElementById('stale').textContent,/이전 문의/);
 const restored=u.open();assert.equal(restored.getElementById('copy').disabled,true);
 const next=u.start(restored);await tick();u.pending[1].resolve({result:'answer to NEW input'});await next;
 assert.equal(restored.getElementById('copy').disabled,false);assert.equal(restored.getElementById('stale').textContent,'');
});
test('iframe Escape closes pinned card but outside clicks do not',()=>{
 const u=ui();u.open();u.show({action:'outsideFrame'});assert.equal(u.hosts.at(-1).isConnected,true);
 u.show({action:'escapeFrame'});assert.equal(u.hosts.at(-1).isConnected,false);
});
test('background relays Escape distinctly from outside clicks',async()=>{
 const bg=background(async()=>{throw Error('no fetch');});
 const child={id:'test',tab:{id:1},frameId:3,url:'https://shop.example/',origin:'https://shop.example'};
 await bg.call({action:'escape'},child);assert.equal(bg.sent.at(-1)[1].action,'escapeFrame');
 await bg.call({action:'outside'},child);assert.equal(bg.sent.at(-1)[1].action,'outsideFrame');
});
test('background masks even when caller supplies unmasked text',async()=>{
 const bg=background(async()=>({ok:true,json:async()=>({candidates:[{finishReason:'STOP',content:{parts:[{text:'done'}]}}]})}));
 await bg.call({...request('mask'),text:'phone 010-1234-5678'});
 const body=JSON.parse(bg.requests[0].options.body);assert.equal(body.contents[0].parts[0].text,'phone [전화번호]');
});
test('HTTP fallback request ID works without randomUUID',async()=>{
 const u=ui();u.context.crypto={};const s=u.open();const promise=u.start(s);await tick();
 assert.equal(typeof u.pending[0].req.requestId,'string');assert.ok(u.pending[0].req.requestId.length);
 u.pending[0].resolve({result:'done'});await promise;
});

test('compact manual card generates with one click and no checkbox',async()=>{
 const u=ui(),s=u.open();assert.equal(u.pending.length,0);assert.equal(s.getElementById('generate').disabled,false);
 assert.equal(s.getElementById('sourcePanel').open,false);
 const run=u.start(s);await tick();u.pending[0].resolve({result:'done'});await run;
 assert.equal(s.getElementById('status').hidden,true);assert.equal(s.getElementById('cancel').hidden,true);
});
test('edited phone is masked and sent with a single generate click',async()=>{
 const u=ui(),s=u.open();s.getElementById('input').value='contact 010-1234-5678';await s.getElementById('input').fire('input');
 const run=u.start(s);await tick();assert.equal(u.pending[0].req.text,'contact [전화번호]');
 u.pending[0].resolve({result:'done'});await run;assert.equal(s.getElementById('copy').disabled,false);
});
test('compact template removes masking button and checkbox and uses small tabs',()=>{
 const code=source('content.js');assert.ok(!code.includes('id="mask"'));assert.ok(!code.includes('type="checkbox"'));
 assert.ok(!code.includes('<select id="mode"'));assert.ok(code.includes('width:min(360px'));
 assert.ok(code.includes('id="policy"'));assert.ok(code.includes('#output{height:112px'));
});
test('empty input expands source and cannot generate',()=>{
 const u=ui(),s=u.open('');assert.equal(s.getElementById('sourcePanel').open,true);assert.equal(s.getElementById('generate').disabled,true);
});
test('same text in two consultations cannot enable copying the first answer',async()=>{
 const u=ui(),a=u.open('same');a.getElementById('output').value='order A';await a.getElementById('output').fire('input');
 const b=u.open('same');assert.equal(b.getElementById('output').value,'');assert.equal(b.getElementById('copy').disabled,true);
});
test('typed reply on initially empty inquiry can be copied, old reply edits stay stale',async()=>{
 const u=ui(),s=u.open(''),input=s.getElementById('input'),output=s.getElementById('output');
 input.value='A';await input.fire('input');output.value='manual';await output.fire('input');assert.equal(s.getElementById('copy').disabled,false);
 input.value='B';await input.fire('input');output.value+='!';await output.fire('input');assert.equal(s.getElementById('copy').disabled,true);
});
test('same active gesture reuses work and a different gesture starts fresh',async()=>{
 const u=ui(),req={action:'showCard',text:'generic',context:'frame/gesture',quick:true};
 u.show(req);u.show(req);await tick();assert.equal(u.pending.length,1);
 u.show({...req,context:'frame/other'});await tick();assert.equal(u.pending.length,2);
});
test('labelled and street addresses discard apartment suffixes; suspect case opens manually',async()=>{
 for(const text of ['주소: 가상시, 테스트동 TEST-UNIT','가상로 123, TEST-UNIT']){
 assert.equal(CS.mask(text).includes('TEST-UNIT'),false);const u=ui(),s=u.show({action:'showCard',text,quick:true});
 assert.equal(s.getElementById('sourcePanel').open,true);assert.equal(u.pending.length,0);}
});
test('only approved host policy is sent; legacy private memo omitted',async()=>{
 const get=async()=>({geminiApiKey:'test-key',policy:'legacy secret','profile:https://shop.example':{policy:'공개 02-123-4567 / 내부 010-1234-5678',publicPhone:'02-123-4567',length:'short'},'profile:https://other.test':{policy:'other seller'}});
 const bg=background(async()=>({ok:true,json:async()=>({candidates:[{content:{parts:[{text:'ok'}]}}]})}),get);
 await bg.call(request('id'));const body=bg.requests[0].options.body;
 assert.match(body,/02-123-4567/);assert.doesNotMatch(body,/legacy secret|other seller|010-1234-5678/);assert.match(body,/결론 한 문장/);
});
test('malformed successful responses are distinguished from network failures',async()=>{
 for(const body of [null,{candidates:[{content:{parts:{}}}]}]){
 const bg=background(async()=>({ok:true,json:async()=>body}));assert.match((await bg.call(request('format'))).error,/형식|구조/);
 }
 const bg=background(async()=>({ok:true,json:async()=>{throw SyntaxError()}}));assert.match((await bg.call(request('json'))).error,/읽을 수/);
});
test('script registration preserves existing record on update failure',async()=>{
 const old=[{id:'cs-pages',matches:['https://a.test/*']}],calls=[];
 const noop={addListener(){}};
 const chrome={runtime:{onInstalled:noop,onStartup:noop,onMessage:noop},tabs:{onRemoved:noop},commands:{onCommand:noop},action:{onClicked:noop},storage:{local:{setAccessLevel:async()=>{}}},permissions:{onAdded:noop,onRemoved:noop,getAll:async()=>({origins:['https://a.test/*']})},scripting:{getRegisteredContentScripts:async()=>old,updateContentScripts:async()=>{calls.push('update');throw Error('failed');},unregisterContentScripts:async()=>calls.push('remove')}};
 const c=vm.createContext({chrome,importScripts(){},console});vm.runInContext(source('background.js'),c);
 await c.syncScripts();assert.deepEqual(calls,[]);
 chrome.permissions.getAll=async()=>({origins:['https://b.test/*']});await assert.rejects(c.syncScripts());assert.deepEqual(calls,['update']);
 chrome.permissions.getAll=async()=>({origins:[]});await c.syncScripts();assert.deepEqual(calls,['update','remove']);
});

// ---- v4.4.2 추가 테스트 ----
test('street rule keeps ordinary "~로 + 숫자" sentences and still removes road addresses', () => {
  for (const text of ['PCIe 4.0으로 2개 장착했는데 인식이 안됩니다','새 제품으로 1:1 교환 원합니다','택배로 3일 걸렸어요','경로 2번 케이블 문제인가요','택배로 2 박스 보냈습니다','SATA 포트로 2.5인치 연결','USB 3.0 포트로 2 TB 외장하드']) {
    assert.equal(CS.mask(text), text, text); assert.equal(CS.needsReview(text), false, text);
  }
  for (const text of ['서울시 강남구 테헤란로 123','판교역로 235 101동 1203호','중앙로12번길 34','세종대로 110 (태평로1가)','부산 해운대구 센텀중앙로 79 센텀타워']) {
    assert.match(CS.mask(text), /삭제됨/, text); assert.equal(CS.needsReview(text), true, text);
  }
});
test('ordinary symptom sentence still opens in quick mode', async () => {
  const u=ui(); u.show({action:'showCard',text:'PCIe 4.0으로 2개 장착했는데 인식이 안됩니다',quick:true}); await tick();
  assert.equal(u.pending.length, 1);
});
test('reuse confirm dialog uses a real line break', () => {
  const code = source('content.js');
  // 소스에는 백슬래시 하나 + n (실제 줄바꿈 이스케이프)이 있어야 하고, 백슬래시 두 개(글자 그대로 표시)는 없어야 함
  assert.ok(code.includes("사용할까요?\\n' + choice")); assert.ok(!code.includes("사용할까요?\\\\n'"));
});
test('settings change keeps the open card and its drafts', async () => {
  const u = ui(), s = u.open('inquiry');
  s.getElementById('output').value = 'my reply'; await s.getElementById('output').fire('input');
  u.listener({action:'settingsChanged', keys:['model']}, {id:'test'}, () => {});
  assert.equal(u.hosts.at(-1).isConnected, true);
  assert.equal(s.getElementById('output').value, 'my reply');
  assert.match(s.getElementById('status').textContent, /다음 생성부터/);
});
test('closed card keeps seller reply text unmasked for reuse', async () => {
  const u = ui(); let s = u.open('first inquiry');
  s.getElementById('output').value = '대표번호 02-123-4567 로 연락 주세요'; await s.getElementById('output').fire('input');
  await s.getElementById('close').fire('click');
  s = u.open('second inquiry');
  const labels = (s.getElementById('reuse').children || []).map(o => o.textContent).join('|');
  assert.match(labels, /02-123-4567/); assert.doesNotMatch(labels, /\[전화번호\]/);
});
test('errors use an in-page notice instead of blocking alert()', async () => {
  assert.doesNotMatch(source('content.js').replace(/\/\/.*$/gm, ''), /(?<![.\w])alert\(/);
  const u = ui(); let alerted = 0; u.context.alert = () => { alerted++; }; u.context.setTimeout = () => 0;
  u.doc.activeElement = {tagName:'TEXTAREA', value:'x'.repeat(12001), selectionStart:0, selectionEnd:12001};
  u.collect(); await tick();
  assert.equal(alerted, 0);
  const notice = u.hosts.find(el => el.attrs.role === 'alert');
  assert.ok(notice); assert.match(notice.textContent, /12,000자/);
});
test('a newly injected script retires the previous instance in the same document', async () => {
  const context = {window:null, document:null};
  const win = new Element(); win.top = win; const doc = new Element();
  doc.dispatchEvent = event => { for (const fn of [...(doc.events[event.type] || [])]) fn(event); };
  doc.documentElement = {appendChild(){}}; doc.createElement = () => new Element();
  const listeners = [];
  Object.assign(context, {window:win, document:doc, CS, AbortController, CustomEvent:class { constructor(type){ this.type = type; } },
    chrome:{runtime:{id:'test', onMessage:{addListener(fn){listeners.push(fn);}, removeListener(fn){listeners.splice(listeners.indexOf(fn),1);}}, sendMessage:async()=>({ok:true})}}});
  vm.createContext(context);
  vm.runInContext(source('content.js'), context);
  const before = doc.events.keydown.length;
  vm.runInContext(source('content.js'), context);
  assert.equal(doc.events.keydown.length, before);
  assert.equal(listeners.length, 1);
});
