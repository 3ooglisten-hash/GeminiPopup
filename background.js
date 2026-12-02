importScripts('core.js');
const API_ORIGIN = 'https://generativelanguage.googleapis.com/*';
const running = new Map();
const shortcuts = new Map();
const lastShortcut = new Map();
let shortcutSequence = 0;
const ready = chrome.storage.local.setAccessLevel({accessLevel:'TRUSTED_CONTEXTS'});
let metricsWrite = Promise.resolve();
function recordCall(ok, elapsed) {
  const session = chrome.storage.session;
  if (!session) return;
  metricsWrite = metricsWrite.catch(() => {}).then(async () => {
    const {metrics = {calls:0,success:0,totalMs:0}} = await session.get('metrics');
    metrics.calls++;
    if (ok) metrics.success++;
    metrics.totalMs += elapsed;
    await session.set({metrics});
  }).catch(() => {});
}
async function syncScripts() {
  const permissions = await chrome.permissions.getAll();
  const matches = (permissions.origins || []).filter(x => x !== API_ORIGIN);
  const old = await chrome.scripting.getRegisteredContentScripts();
  const existing = old.find(x => x.id === 'cs-pages');
  if (!matches.length) {
    if (existing) await chrome.scripting.unregisterContentScripts({ids:['cs-pages']});
    return;
  }
  const config = {id:'cs-pages', matches:matches.sort(), js:['core.js','content.js'], allFrames:true, matchOriginAsFallback:true, runAt:'document_idle', persistAcrossSessions:true};
  if (!existing) await chrome.scripting.registerContentScripts([config]);
  else if (JSON.stringify([...existing.matches].sort()) !== JSON.stringify(config.matches))
    await chrome.scripting.updateContentScripts([config]);
}
let syncing = Promise.resolve();
function queueSync() { syncing = syncing.catch(() => {}).then(syncScripts); return syncing; }
chrome.permissions.onAdded.addListener(() => { void queueSync().catch(console.error); });
chrome.permissions.onRemoved.addListener(() => { void queueSync().catch(console.error); });
chrome.runtime.onInstalled.addListener(() => { void queueSync().catch(console.error); });
chrome.runtime.onStartup.addListener(() => { void queueSync().catch(console.error); });
async function send(tabId, message, options) {
  try { return await chrome.tabs.sendMessage(tabId, message, options); } catch { return null; }
}
async function openCard(tab) {
  if (!tab?.id) return;
  const now = Date.now();
  if (now - (lastShortcut.get(tab.id) || 0) < 400) return;
  lastShortcut.set(tab.id, now);
  const sequence = ++shortcutSequence;
  shortcuts.set(tab.id, sequence);
  let response = await send(tab.id, {action:'collectSelection', sequence});
  if (!response && await allowed({url:tab.url})) {
    try {
      await chrome.scripting.executeScript({target:{tabId:tab.id,allFrames:true},files:['core.js','content.js']});
      response = await send(tab.id, {action:'collectSelection', sequence});
    } catch { /* Restricted pages cannot host a card. Open settings below. */ }
  }
  if (!response) await chrome.runtime.openOptionsPage();
}
chrome.commands.onCommand.addListener(async command => {
  if (command !== 'trigger-cs-card') return;
  const [tab] = await chrome.tabs.query({active:true,currentWindow:true});
  await openCard(tab);
});
chrome.action.onClicked.addListener(() => { void chrome.runtime.openOptionsPage(); });
chrome.tabs.onRemoved.addListener(tabId => {
  shortcuts.delete(tabId);
  lastShortcut.delete(tabId);
  running.get(tabId)?.controller.abort();
  running.delete(tabId);
});
chrome.tabs.onUpdated?.addListener((tabId, change) => {
  if (change.status === 'loading') running.get(tabId)?.controller.abort();
});
chrome.storage.onChanged?.addListener(async (changes, area) => {
  if (area !== 'local') return;
  const keys = Object.keys(changes);
  if (!keys.some(key => key === 'model' || key === 'quickMode' || key.startsWith('profile:'))) return;
  for (const tab of await chrome.tabs.query({})) {
    if (tab.id) void send(tab.id, {action:'settingsChanged', keys}, {frameId:0});
  }
});
function trustedSettings(sender) { return sender.id === chrome.runtime.id && sender.url === chrome.runtime.getURL('options.html'); }
async function allowed(sender) {
  const url = sender.origin && sender.origin !== 'null' ? sender.origin : sender.url;
  try { return await chrome.permissions.contains({origins:[CS.originPattern(url)]}); } catch { return false; }
}
async function generate(req, sender) {
  if (sender.frameId !== 0) throw new Error('최상위 카드에서 요청해 주세요.');
  if (!CS.modes.includes(req.mode) || typeof req.text !== 'string' || !req.text.trim() || req.text.length > CS.MAX_INPUT || typeof req.requestId !== 'string' || req.requestId.length > 100) throw new Error('입력 내용 또는 요청 형식이 올바르지 않습니다.');
  const tabId = sender.tab.id;
  let fetchStarted = 0;
  let succeeded = false;
  running.get(tabId)?.controller.abort();
  const job = {id:req.requestId, controller:new AbortController(), timedOut:false};
  running.set(tabId, job);
  const timer = setTimeout(() => { job.timedOut = true; job.controller.abort(); }, 25000);
  try {
    if (!await allowed(sender)) throw new Error('이 사이트를 설정에서 허용한 뒤 새로고침해 주세요.');
    await ready;
    const profileKey = 'profile:' + new URL(sender.url).origin;
    const settings = await chrome.storage.local.get(['geminiApiKey','model',profileKey]);
    const {geminiApiKey, model = CS.defaultModel} = settings;
    const profile = settings[profileKey] || {};
    const policy = CS.policyText(profile.policy || '', profile.publicPhone || '');
    if (job.controller.signal.aborted) throw new Error('요청을 취소했습니다.');
    if (!geminiApiKey) throw new Error('설정에서 Gemini API 키를 등록해 주세요.');
    if (!CS.validModel(model)) throw new Error('설정의 모델 ID를 확인해 주세요.');
    fetchStarted = Date.now();
    const response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
      method:'POST', headers:{'Content-Type':'application/json','x-goog-api-key':geminiApiKey}, signal:job.controller.signal,
      body:JSON.stringify({systemInstruction:{parts:[{text:CS.systemPrompt(req.mode, policy, profile.length)}]}, contents:[{role:'user',parts:[{text:CS.mask(req.text)}]}], generationConfig:{maxOutputTokens:2048}})
    });
    if (!response.ok) {
      const messages = {400:'요청 또는 모델 설정을 확인해 주세요.',401:'API 키 인증에 실패했습니다.',403:'API 키 권한 또는 사용 가능 지역을 확인해 주세요.',404:'모델을 찾을 수 없습니다. 설정의 모델 ID를 확인해 주세요.',429:'사용량 한도를 초과했습니다. 잠시 후 재시도하거나 할당량을 확인해 주세요.'};
      throw new Error(messages[response.status] || (response.status >= 500 ? 'Gemini 서버 오류입니다. 잠시 후 다시 시도해 주세요.' : `API 요청 실패 (${response.status})`));
    }
    let body;
    try { body = await response.json(); }
    catch { throw new Error('Gemini 응답을 읽을 수 없습니다. 잠시 후 다시 시도하세요.'); }
    const result = CS.parseResponse(body);
    succeeded = true;
    return {result};
  } catch (error) {
    if (job.controller.signal.aborted) throw new Error(job.timedOut ? '응답 시간이 초과되었습니다. 다시 시도해 주세요.' : '요청을 취소했습니다.');
    if (error instanceof TypeError) throw new Error('네트워크 연결을 확인해 주세요.');
    throw error;
  } finally {
    clearTimeout(timer);
    if (running.get(tabId) === job) running.delete(tabId);
    if (fetchStarted) recordCall(succeeded, Date.now() - fetchStarted);
  }
}
chrome.runtime.onMessage.addListener((req, sender, respond) => {
  if (sender.id !== chrome.runtime.id || !req || typeof req.action !== 'string') return;
  (async () => {
    if (trustedSettings(sender)) {
      if (req.action === 'syncSites') { await queueSync(); return {ok:true}; }
      return {error:'지원하지 않는 설정 요청입니다.'};
    }
    if (!sender.tab?.id) return {error:'탭을 확인할 수 없습니다.'};
    if (req.action === 'openSettings') { await chrome.runtime.openOptionsPage(); return {ok:true}; }
    if (req.action === 'cancel') {
      const job = running.get(sender.tab.id);
      if (sender.frameId === 0 && job?.id === req.requestId) job.controller.abort();
      return {ok:true};
    }
    if (req.action === 'generate') return generate(req,sender);
    if (!await allowed(sender)) return {error:'허용되지 않은 사이트입니다. 설정 후 페이지를 새로고침해 주세요.'};
    if (req.action === 'shortcut') { await openCard(sender.tab); return {ok:true}; }
    if (req.action === 'templates' && sender.frameId === 0) {
      const key = 'profile:' + new URL(sender.url).origin;
      const data = await chrome.storage.local.get(key);
      return {items:data[key]?.templates || []};
    }
    if (req.action === 'selection') {
      if (typeof req.text !== 'string' || req.text.length > CS.MAX_INPUT) return {error:'선택한 내용이 너무 깁니다. 12,000자 이내로 줄여 주세요.'};
      // 빠른 모드 설정은 페이지 쪽 스크립트가 저장소를 못 읽으므로 여기서 읽어 전달
      await ready;
      const {quickMode = false} = await chrome.storage.local.get('quickMode');
      if (req.sequence !== undefined && req.sequence !== shortcuts.get(sender.tab.id)) return {ok:true};
      const card = {
        action:'showCard', text:CS.mask(req.text), review:CS.needsReview(req.text) || CS.mask(req.text) !== req.text, quick:quickMode === true,
        context: typeof req.context === 'string' && req.context.length <= 100
          ? [sender.documentId || sender.frameId, req.context].join('/') : null,
        // 최상위 문서에서 선택한 경우만 좌표를 그대로 쓸 수 있음 (iframe 좌표는 프레임 간 전달로 따로 보정)
        anchor:sender.frameId === 0 ? CS.anchor(req.anchor) : null,
        anchorId:typeof req.anchorId === 'string' && req.anchorId.length <= 100 ? req.anchorId : null
      };
      const opened = await send(sender.tab.id, card, {frameId:0});
      return opened ? {ok:true} : {error:'최상위 업무 사이트도 설정에 등록한 뒤 페이지를 새로고침해 주세요.'};
    }
    if (req.action === 'escape' && sender.frameId !== 0) { await send(sender.tab.id,{action:'escapeFrame'},{frameId:0}); return {ok:true}; }
    if (req.action === 'outside' && sender.frameId !== 0) { await send(sender.tab.id,{action:'outsideFrame'},{frameId:0}); return {ok:true}; }
    return {error:'지원하지 않는 요청입니다.'};
  })().then(respond, error => respond({error:error.message || '요청 처리 오류입니다.'}));
  return true;
});
