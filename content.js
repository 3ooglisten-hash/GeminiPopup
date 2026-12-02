(() => {
  // 한 문서에는 항상 마지막으로 설치된 스크립트 하나만 동작하게 한다.
  // 확장을 업데이트·새로고침하면 이전 스크립트는 연결이 끊긴 채 남는데, 예전에는 전역 표시(__csInstalled)
  // 때문에 background가 다시 주입한 새 스크립트가 바로 종료되어 페이지를 새로고침해야만 복구됐다.
  // 이제 새 스크립트가 "은퇴" 신호를 보내 이전 스크립트의 리스너를 모두 해제하고 자신이 동작한다.
  const RETIRE = 'gemini-cs-retire';
  if (typeof CustomEvent === 'function') document.dispatchEvent?.(new CustomEvent(RETIRE));
  const life = new AbortController();
  const signal = life.signal;
  const capture = {capture:true, signal};
  const topFrame = window === window.top;
  const drafts = new Map();
  // iframe에서 올라온 선택 위치(최상위 화면 좌표). 카드 텍스트는 background를 거쳐 따로 도착함
  const anchors = new Map();
  let current = null;
  let gesture = null;
  function resetSelection() { gesture = null; }
  document.addEventListener(RETIRE, () => {
    hide(); drafts.clear(); life.abort();
    try { chrome.runtime.onMessage.removeListener(onRuntimeMessage); } catch { /* 연결이 끊긴 이전 스크립트 */ }
  }, {signal});
  document.addEventListener('selectionchange', resetSelection, {signal});
  document.addEventListener('input', resetSelection, capture);
  // Page-level fallback when Chrome's extension shortcut is unassigned/conflicted.
  document.addEventListener('keydown', event => {
    if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.isComposing ||
        !(event.code === 'KeyG' || event.key?.toLowerCase() === 'g')) return;
    event.preventDefault();
    event.stopPropagation();
    if (!event.repeat) void message({action:'shortcut'}).then(res => notify(res?.error));
  }, capture);
  window.navigation?.addEventListener('currententrychange', () => {
    hide(); drafts.clear(); resetSelection();
  }, {signal});
  window.addEventListener('pagehide', () => { hide(); drafts.clear(); resetSelection(); }, {signal});
  // 페이지를 멈추게 하는 alert() 대신, 화면 오른쪽 아래에 5초간 보이는 알림
  function notify(text) {
    if (!text || !document.documentElement) return;
    const host = document.createElement('div');
    host.style.cssText = 'all:initial;position:fixed;z-index:2147483647;right:16px;bottom:16px;pointer-events:none;';
    const shadow = host.attachShadow({mode:'closed'});
    const box = document.createElement('div');
    box.setAttribute('role', 'alert');
    box.textContent = text;
    box.style.cssText = 'max-width:320px;padding:9px 12px;border-radius:8px;background:#1f2937;color:#fff;font:12px/1.5 system-ui,"Malgun Gothic",sans-serif;box-shadow:0 6px 20px #0003;white-space:pre-wrap';
    shadow.append(box);
    document.documentElement.appendChild(host);
    setTimeout(() => host.remove(), 5000);
  }
  // crypto.randomUUID는 https 페이지에서만 있으므로 http 업무 사이트용 대체값을 둠
  const newId = () => (globalThis.crypto?.randomUUID ? crypto.randomUUID() : Math.random().toString(36).slice(2) + Date.now().toString(36));
  async function message(data) {
    try { return await chrome.runtime.sendMessage(data); }
    catch { return {error:'확장 프로그램 연결이 끊겼습니다. 페이지를 새로고침해 주세요.'}; }
  }
  function focusedElement() {
    let element = document.activeElement;
    while (element?.shadowRoot?.activeElement) element = element.shadowRoot.activeElement;
    return element;
  }
  function selectedText() {
    const element = focusedElement();
    if (element?.tagName === 'IFRAME' || element?.tagName === 'FRAME') return null;
    if (element?.type === 'password') return '';
    if (typeof element?.selectionStart === 'number') return element.value.slice(element.selectionStart,element.selectionEnd).trim();
    return window.getSelection()?.toString().trim() || '';
  }
  // 선택 영역의 화면 위치. 입력칸이면 입력칸 위치, 계산할 수 없으면 null
  function selectionAnchor() {
    try {
      const element = focusedElement();
      if (typeof element?.selectionStart !== 'number') {
        const selection = window.getSelection?.();
        if (selection?.rangeCount) {
          const rect = selection.getRangeAt(0).getBoundingClientRect();
          if (rect.width || rect.height) return CS.anchor(rect);
        }
      }
      return element?.getBoundingClientRect ? CS.anchor(element.getBoundingClientRect()) : null;
    } catch { return null; }
  }
  // 하위 iframe이 보낸 위치를 내 좌표로 바꿔 위로 전달. 텍스트는 절대 postMessage로 보내지 않음
  function translateFromChild(source, rect) {
    const value = CS.anchor(rect);
    if (!value || !document.querySelectorAll) return null;
    for (const frame of document.querySelectorAll('iframe, frame')) {
      if (frame.contentWindow !== source) continue;
      // Rotated/scaled/zoomed embedding cannot be translated by addition alone.
      // Leave the card at its default position rather than claiming precise coordinates.
      if (typeof getComputedStyle === 'function') {
        for (let element = frame; element; element = element.parentElement) {
          const style = getComputedStyle(element);
          if ((style.transform && style.transform !== 'none') ||
              (style.zoom && !['1','normal'].includes(style.zoom))) return null;
        }
      }
      const box = frame.getBoundingClientRect();
      const dx = box.left + frame.clientLeft, dy = box.top + frame.clientTop;
      return {left:value.left + dx, top:value.top + dy, bottom:value.bottom + dy};
    }
    return null;
  }
  window.addEventListener('message', event => {
    const data = event.data;
    if (!data || data.type !== 'GEMINI_CS_ANCHOR' || typeof data.id !== 'string' || data.id.length > 100) return;
    const value = translateFromChild(event.source, data.rect);
    if (!value) return;
    if (!topFrame) { window.parent.postMessage({type:'GEMINI_CS_ANCHOR', id:data.id, rect:value}, '*'); return; }
    if (current?.anchorId === data.id) { placeNear(current, value); return; }
    anchors.set(data.id, value);
    while (anchors.size > 5) anchors.delete(anchors.keys().next().value);
  }, {signal});
  chrome.runtime.onMessage.addListener(onRuntimeMessage);
  function onRuntimeMessage(req, sender, respond) {
    if (signal.aborted || sender.id !== chrome.runtime.id) return;
    if (req.action === 'settingsChanged' && topFrame) {
      // 열린 카드와 작성 중인 초안은 그대로 둔다. 모델·정책은 background가 생성할 때마다 새로 읽으므로
      // 다음 생성부터 자동으로 적용되고, 빠른 모드는 다음에 여는 카드부터 적용된다.
      if (current && (req.keys.includes('model') || req.keys.includes('quickMode') || req.keys.includes('profile:' + location.origin))) {
        current.status.textContent = '설정이 바뀌었습니다. 다음 생성부터 적용됩니다.';
        update();
      }
      respond({ok:true}); return;
    }
    if (req.action === 'collectSelection') {
      respond({ok:true});
      if (!document.hasFocus()) return;
      if (current && document.activeElement === current.host) {
        (current.busy ? current.cancel : current.generate).focus();
        return;
      }
      const text = selectedText();
      if (text === null) return;
      if (text.length > CS.MAX_INPUT) { notify('선택한 내용이 너무 깁니다. 12,000자 이내로 줄여 주세요.'); return; }
      const anchor = text ? selectionAnchor() : null;
      const anchorId = anchor && !topFrame ? newId() : null;
      if (anchorId) window.parent.postMessage({type:'GEMINI_CS_ANCHOR', id:anchorId, rect:anchor}, '*');
      gesture ||= newId();
      void message({action:'selection', text, sequence:req.sequence, context:gesture, anchor:topFrame ? anchor : null, anchorId}).then(res => notify(res?.error));
    } else if (req.action === 'showCard' && topFrame) { showCard(req.text, req); respond({ok:true}); }
    else if (req.action === 'escapeFrame' && current) hide();
    else if (req.action === 'outsideFrame' && current && !current.pinned) hide();
  }
  // 카드를 선택 영역 바로 아래에 두고, 아래 공간이 부족하면 위로, 둘 다 부족하면 화면 안쪽에 맞춤
  function placeNear(state, anchor) {
    const value = CS.anchor(anchor);
    if (!value) return;
    const rect = state.card.getBoundingClientRect();
    const left = Math.max(8, Math.min(value.left, innerWidth - rect.width - 8));
    let top = value.bottom + 12;
    if (top + rect.height > innerHeight - 8) {
      const above = value.top - 12 - rect.height;
      top = above >= 8 ? above : Math.max(8, innerHeight - rect.height - 8);
    }
    state.card.style.right = 'auto';
    state.card.style.left = `${left}px`;
    state.card.style.top = `${top}px`;
  }
  function save() {
    if (!current) return;
    current.data.input = current.input.value;
    current.data.replies[current.mode] = current.output.value;
    current.data.sources[current.mode] = current.outputSource;
  }
  function cancel() {
    if (!current) return;
    const id = current.requestId;
    current.requestId = null;
    current.busy = false;
    if (id) void message({action:'cancel',requestId:id});
    update();
  }
  function hide() {
    if (!current) return;
    save(); cancel();
    // 고객 문의(원문)는 가려서 보관한다. 답변은 판매자가 쓴 문장이므로 그대로 둔다
    // (가리면 매장 대표번호 등이 "최근 초안"에서 [전화번호]로 바뀌어 다시 쓸 수 없었음).
    // 초안은 현재 페이지 메모리에만 있고, 페이지 이동·종료 시 지워진다.
    current.data.input = CS.mask(current.data.input);
    current.data.sources = {};
    const previous = current.previousFocus;
    current.controller.abort(); current.host.remove(); current = null;
    if (previous?.isConnected) previous.focus({preventScroll:true});
  }
  document.addEventListener('keydown', event => {
    if (event.key !== 'Escape') return;
    if (topFrame && current) { event.preventDefault(); hide(); }
    else if (!topFrame) void message({action:'escape'});
  }, capture);
  document.addEventListener('pointerdown', event => {
    resetSelection();
    if (topFrame) { if (current && !current.pinned && !event.composedPath().includes(current.host)) hide(); }
    else void message({action:'outside'});
  }, capture);
  function update() {
    if (!current) return;
    current.generate.disabled = current.busy || !current.input.value.trim() || current.input.value.length > CS.MAX_INPUT;
    current.cancel.disabled = !current.busy;
    current.cancel.hidden = !current.busy;
    current.generate.hidden = current.busy;
    const stale = !!current.output.value.trim() && current.outputSource !== current.input.value.trim();
    current.stale.textContent = stale ? '이전 문의의 답변입니다. 현재 문의로 다시 생성한 뒤 복사하세요.' : '';
    current.copy.disabled = current.busy || stale || !current.output.value.trim();
    current.input.readOnly = current.busy;
    current.output.readOnly = current.busy;
    current.card.setAttribute('aria-busy',String(current.busy));
    current.count.textContent = `${current.input.value.length.toLocaleString()} / 12,000`;
    current.status.hidden = !current.status.textContent;
    current.stale.hidden = !current.stale.textContent;
  }
  function showCard(text, options = {}) {
    const initialInput = CS.mask(text);
    if (current?.busy && options.context && options.context === current.context &&
        initialInput === current.input.value && current.mode === 'standard') {
      current.cancel.focus();
      return;
    }
    hide();
    const previousFocus = document.activeElement;
    const key = newId();
    const data = {input:initialInput, replies:{}, sources:{}, reviewRequired:options.review || CS.needsReview(text)};
    const history = [...drafts.values()].reverse().slice(0,4).filter(d => Object.values(d.replies).some(Boolean));
    drafts.set(key,data);
    while (drafts.size > 5) drafts.delete(drafts.keys().next().value);
    const host = document.createElement('div');
    host.style.cssText = 'all:initial;position:fixed;z-index:2147483647;inset:0;pointer-events:none;';
    const shadow = host.attachShadow({mode:'closed'});
    shadow.innerHTML = `<style>
      :host{all:initial} *{box-sizing:border-box} [hidden]{display:none!important}
      .card{pointer-events:auto;position:fixed;right:12px;top:20px;width:min(360px,calc(100vw - 16px));max-height:calc(100dvh - 24px);overflow:auto;background:white;color:#172033;border:1px solid #d7dfeb;border-radius:10px;box-shadow:0 8px 28px #0002;font:12px/1.45 system-ui,'Malgun Gothic',sans-serif}
      header{display:flex;align-items:center;gap:6px;padding:7px 10px;background:#f2f6fc;cursor:grab;touch-action:none} header strong{flex:1;font-size:12px}
      button,textarea{font:inherit}button{cursor:pointer;border:1px solid #d7dfeb;background:white;color:#43516a;border-radius:5px;padding:4px 7px;white-space:nowrap}button:disabled{opacity:.45;cursor:default}button:focus-visible,textarea:focus-visible,summary:focus-visible{outline:2px solid #93c5fd}
      header button{border:0;background:transparent;padding:2px 4px} #badge{font-size:10px;color:#64748b}
      main{padding:8px 10px;display:grid;gap:7px}.tabs{display:flex;gap:5px}.tabs button{flex:1;padding:4px 2px}.tabs button[aria-pressed="true"]{color:#2563eb;background:#eff6ff;border-color:#93b4ee}
      textarea{display:block;width:100%;resize:vertical;padding:7px;border:1px solid #dce3ee;border-radius:6px;color:#172033;background:white;line-height:1.5}#input{height:68px;min-height:48px;max-height:120px;margin-top:6px}#output{height:112px;min-height:64px;max-height:240px}
      summary{cursor:pointer;color:#64748b;font-size:11px}#count{float:right;font-size:10px;color:#94a3b8}#status,#stale{font-size:11px;white-space:pre-wrap}#stale{color:#9a3412}
      footer{display:flex;gap:5px;align-items:center;padding:7px 10px;border-top:1px solid #edf0f5}#settings{margin-right:auto}.primary{background:#2563eb;color:white;border-color:#2563eb}
      </style>
      <section class="card" role="dialog" aria-modal="false" aria-labelledby="title">
      <header id="drag"><strong id="title">CS 답변</strong><span id="badge"></span><button id="pin" aria-pressed="true" title="고정 해제" aria-label="카드 고정 해제">고정</button><button id="close" aria-label="카드 닫기">✕</button></header>
      <main><div class="tabs" role="group" aria-label="작성 방식"><button id="standard" aria-pressed="true">표준 안내</button><button id="policy" aria-pressed="false">정책 안내</button><button id="polish" aria-pressed="false">초안 다듬기</button></div>
      <details id="sourcePanel"><summary>원문 수정 <span id="count"></span></summary><textarea id="input" maxlength="12000" aria-label="전송할 문의 또는 초안" placeholder="문의나 초안을 입력하세요" spellcheck="false"></textarea>
      <select id="reuse" aria-label="이전 초안 또는 저장 문구 불러오기" hidden><option value="">초안·저장 문구 선택</option></select></details>
      <div id="stale" role="status" hidden></div><textarea id="output" aria-label="답변 — 직접 수정 가능" placeholder="생성을 누르면 답변이 표시됩니다" spellcheck="false"></textarea>
      <div id="status" role="status" aria-live="polite" hidden></div></main>
      <footer><button id="settings" title="API 키·사이트 설정">설정</button><button id="generate" title="자동 마스킹 후 Google Gemini로 전송">생성</button><button id="cancel" hidden>취소</button><button id="copy" class="primary" disabled>복사 후 닫기</button></footer></section>`;
    const $ = id => shadow.getElementById(id);
    const controller = new AbortController();
    current = {host,controller,data,previousFocus,mode:'standard',pinned:true,busy:false,requestId:null,quick:options.quick === true && !!text && !data.reviewRequired,anchorId:typeof options.anchorId === 'string' ? options.anchorId : null,card:shadow.querySelector('.card'),input:$('input'),output:$('output'),generate:$('generate'),cancel:$('cancel'),copy:$('copy'),count:$('count'),status:$('status'),stale:$('stale'),outputSource:data.sources.standard ?? data.input.trim()};
    const state = current;
    state.context = options.context;
    state.input.value = data.input; state.output.value = data.replies.standard || '';
    document.documentElement.appendChild(host);
    const on = (element,type,fn) => element.addEventListener(type,fn,{signal:controller.signal});
    const choices = [];
    function addChoice(label, value) {
      const option = document.createElement('option');
      option.textContent = label;
      option.value = String(choices.length);
      choices.push({value});
      $('reuse').appendChild(option);
      $('reuse').hidden = false;
    }
    for (const [index, draft] of history.entries()) {
      for (const mode of CS.modes) {
        if (draft.replies[mode]) addChoice('최근 ' + (index + 1) + ' · ' + draft.replies[mode].slice(0,28),draft.replies[mode]);
      }
    }
    void message({action:'templates'}).then(response => {
      if (current !== state || !Array.isArray(response?.items)) return;
      for (const template of response.items) addChoice('저장 문구 · ' + template.slice(0,28),template);
    });
    on($('reuse'),'change',() => {
      if ($('reuse').value === '' || state.busy) return;
      const choice = choices[Number($('reuse').value)];
      $('reuse').value = '';
      if (!choice || !confirm('선택한 문구를 현재 상담 답변으로 사용할까요?\n' + choice.value.slice(0,300))) return;
      state.output.value = choice.value;
      state.outputSource = state.input.value.trim();
      save(); update();
    });
    on($('close'),'click',hide);
    on($('pin'),'click',() => {
      state.pinned = !state.pinned;
      const button = $('pin');
      button.textContent = state.pinned ? '고정':'고정 꺼짐';
      button.title = state.pinned ? '카드 고정 해제' : '카드 고정';
      button.setAttribute('aria-label',button.title);
      button.setAttribute('aria-pressed',String(state.pinned));
    });
    on($('settings'),'click',() => { void message({action:'openSettings'}); });
    function manualMode() {
      state.quick = false; data.reviewRequired = true;
      $('badge').textContent = '수동';
      $('badge').title = '생성 버튼으로 전송';
    }
    on(state.input,'input',() => { manualMode(); save(); update(); });
    on(state.output,'input',() => {
      if (!data.replies[state.mode]) state.outputSource = state.input.value.trim();
      save(); update();
    });
    for (const mode of CS.modes) on($(mode),'click',() => {
      if (mode === state.mode) return;
      save(); cancel(); state.mode = mode; state.output.value = data.replies[mode] || '';
      state.outputSource = data.sources[mode] ?? state.input.value.trim();
      for (const item of CS.modes) $(item).setAttribute('aria-pressed',String(item === mode));
      state.status.textContent = ''; update();
      if (state.quick && !state.output.value.trim()) void runGenerate();
    });
    on(state.cancel,'click',() => { cancel(); state.status.textContent = '취소됨'; update(); });
    on(state.generate,'click',() => runGenerate());
    async function runGenerate() {
      if (state.generate.disabled || current !== state) return;
      const masked = CS.mask(state.input.value).trim();
      // Apply masking after the user accepts replacing an existing reply.
      if (state.output.value.trim() && !confirm('현재 모드의 답변을 새로 생성할까요? 실패하거나 취소하면 기존 답변은 유지됩니다.')) return;
      state.input.value = masked;
      save(); state.busy = true; const id = newId(); state.requestId = id;
      state.status.textContent = '답변 생성 중…'; update();
      const response = await message({action:'generate',text:masked,mode:state.mode,requestId:id});
      if (current !== state || state.requestId !== id) return;
      state.busy = false; state.requestId = null;
      if (response?.error || typeof response?.result !== 'string') state.status.textContent = response?.error || '응답을 받지 못했습니다.';
      else { state.outputSource = masked; state.output.value = response.result; state.status.textContent = ''; save(); }
      update();
    }
    on(state.copy,'click',async () => {
      if (state.copy.disabled) return;
      state.copy.disabled = true;
      try {
        const text = state.output.value.replace(/\r\n?/g,'\n').replace(/\n{3,}/g,'\n\n').trim();
        const source = state.input.value, mode = state.mode, reply = state.output.value;
        await navigator.clipboard.writeText(text);
        if (current === state && source === state.input.value && mode === state.mode && reply === state.output.value) hide();
        else if (current === state) update();
      } catch {
        if (current === state) { state.status.textContent = '복사하지 못했습니다. 답변을 선택한 뒤 Ctrl+C 또는 ⌘C로 복사해 주세요.'; state.output.focus(); state.output.select(); update(); }
      }
    });
    let drag = null;
    on($('drag'),'pointerdown',event => {
      if (event.target.closest('button') || event.button !== 0) return;
      state.anchorId = null;
      const rect = state.card.getBoundingClientRect(); drag = {x:event.clientX-rect.left,y:event.clientY-rect.top}; $('drag').setPointerCapture(event.pointerId); event.preventDefault();
    });
    on($('drag'),'pointermove',event => {
      if (!drag) return;
      const rect = state.card.getBoundingClientRect(); state.card.style.right = 'auto';
      state.card.style.left = `${Math.max(8,Math.min(event.clientX-drag.x,innerWidth-rect.width-8))}px`;
      state.card.style.top = `${Math.max(8,Math.min(event.clientY-drag.y,innerHeight-rect.height-8))}px`;
    });
    on($('drag'),'pointerup',() => { drag = null; }); on($('drag'),'lostpointercapture',() => { drag = null; });
    on(window,'resize',() => { state.card.style.left = ''; state.card.style.right = '16px'; state.card.style.top = '24px'; });
    // 선택 위치 근처에 배치: 최상위 문서 선택은 바로, iframe 선택은 먼저 도착한 위치 정보가 있으면 사용
    // (위치 정보가 나중에 오면 message 리스너가 그때 옮김. 끝내 안 오면 기본 위치인 오른쪽 위 유지)
    const anchor = CS.anchor(options.anchor) || (state.anchorId && anchors.get(state.anchorId));
    if (state.anchorId) anchors.delete(state.anchorId);
    if (anchor) placeNear(state, anchor);
    $('badge').textContent = state.quick ? '자동' : '수동';
    $('badge').title = state.quick ? '새 문의·결과 없는 탭은 자동 전송' : '생성 버튼을 누르면 자동 마스킹 후 전송';
    $('sourcePanel').open = !text || data.reviewRequired;
    if (data.reviewRequired) state.status.textContent = '전송할 주소·식별정보와 문의 내용을 확인하세요.';
    if (typeof ResizeObserver === 'function') {
      const observer = new ResizeObserver(() => {
        const rect = state.card.getBoundingClientRect();
        if (rect.bottom > innerHeight - 8) state.card.style.top = Math.max(8,innerHeight - rect.height - 8) + 'px';
      });
      observer.observe(state.card);
      controller.signal.addEventListener('abort', () => observer.disconnect(), {once:true});
    }
    update();
    if ($('sourcePanel').open) state.input.focus();
    else $(state.quick ? 'standard' : 'generate').focus();
    if (state.quick && !state.output.value.trim()) void runGenerate();
  }
})();
