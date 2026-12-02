const $ = id => document.getElementById(id);
const status = text => { $('status').textContent = text; };
async function load() {
  const data = await chrome.storage.local.get(['geminiApiKey','model','policy','quickMode']);
  $('keyState').textContent = data.geminiApiKey ? '키가 등록되어 있습니다. 비워 두면 기존 키를 유지합니다.' : '등록된 키가 없습니다.';
  $('model').value = data.model || CS.defaultModel;
  $('quickMode').checked = data.quickMode === true;
  const metrics = (await chrome.storage.session?.get('metrics'))?.metrics;
  if (metrics?.calls) $('metrics').textContent = '이번 브라우저 세션 · 요청 ' + metrics.calls + '회 / 성공 ' + metrics.success + '회 / 평균 ' + Math.round(metrics.totalMs / metrics.calls) + 'ms';
  await listSites();
}
async function listSites() {
  const {origins=[]} = await chrome.permissions.getAll();
  const previous = $('profileSite').value;
  $('profileSite').replaceChildren();
  $('sites').replaceChildren();
  for (const origin of origins.filter(x => x !== 'https://generativelanguage.googleapis.com/*')) {
    const option = document.createElement('option');
    option.value = new URL(origin).origin; option.textContent = option.value;
    $('profileSite').appendChild(option);
    const item = document.createElement('li'); item.append(document.createTextNode(origin));
    const button = document.createElement('button'); button.textContent = '삭제'; button.type = 'button';
    button.onclick = async () => {
      try { await chrome.permissions.remove({origins:[origin]}); await sync(); await listSites(); status('사이트 권한을 삭제했습니다. 해당 페이지를 새로고침해 주세요.'); }
      catch { status('권한을 삭제하지 못했습니다. 다시 시도해 주세요.'); }
    };
    item.append(button); $('sites').append(item);
  }
  if ([...($('profileSite').options || [])].some(o => o.value === previous)) $('profileSite').value = previous;
  await readProfile();
}
async function sync() { const res = await chrome.runtime.sendMessage({action:'syncSites'}); if (res?.error) throw new Error(res.error); }
$('settings').addEventListener('submit', async event => {
  event.preventDefault();
  const model = $('model').value.trim(), key = $('key').value.trim();
  if (!CS.validModel(model)) return status('모델 ID 형식을 확인해 주세요.');
  // API credentials are opaque: do not assume a prefix, length or punctuation set.
  if (key && /[^\x21-\x7E]/.test(key)) return status('API 키에 공백·줄바꿈 또는 지원하지 않는 문자가 있습니다. 키 값만 다시 복사해 주세요.');
  try {
    const values = {model,quickMode:$('quickMode').checked}; if (key) values.geminiApiKey = key;
    await chrome.storage.local.set(values); $('key').value = ''; await load(); status('저장했습니다. 실제 연결은 카드에서 생성할 때 확인합니다.');
  } catch { status('설정을 저장하지 못했습니다.'); }
});
$('deleteKey').onclick = async () => {
  try { await chrome.storage.local.remove('geminiApiKey'); $('key').value = ''; await load(); status('API 키를 삭제했습니다. 이미 전송 중인 요청은 카드에서 취소해 주세요.'); }
  catch { status('키를 삭제하지 못했습니다.'); }
};
$('siteForm').addEventListener('submit', async event => {
  event.preventDefault();
  try {
    const origin = CS.originPattern($('site').value.trim());
    // Permission request stays directly in the user's submit gesture.
    const granted = await chrome.permissions.request({origins:[origin]});
    if (!granted) return status('사이트 접근이 허용되지 않았습니다.');
    await sync(); await listSites(); $('site').value = ''; status('사이트를 등록했습니다. 해당 사이트의 열린 페이지를 새로고침해 주세요.');
  } catch (error) { status(error.message || '사이트를 등록하지 못했습니다.'); }
});
function invalidatePreview() {
  $('saveProfile').disabled = true;
  $('policyPreview').textContent = '';
}
async function readProfile() {
  invalidatePreview();
  const site = $('profileSite').value;
  const profileKey = 'profile:' + site;
  const data = await chrome.storage.local.get([profileKey,'policy']);
  if ($('profileSite').value !== site) return;
  const profile = data[profileKey];
  $('policy').value = profile?.policy ?? data.policy ?? '';
  $('publicPhone').value = profile?.publicPhone || '';
  $('length').value = profile?.length || 'normal';
  $('templates').value = (profile?.templates || []).join('\n');
  if (!profile && data.policy) status('이전 공통 정책을 가져왔습니다. 사이트별로 미리보고 적용하면 전송됩니다.');
}
$('profileSite').onchange = readProfile;
for (const id of ['policy','publicPhone','length','templates']) $(id).oninput = invalidatePreview;
$('preview').onclick = () => {
  if (!$('profileSite').value) return status('먼저 업무 사이트를 허용하세요.');
  const phone = $('publicPhone').value.trim();
  if (phone && !/^0\d{1,3}-\d{3,4}-\d{4}$/.test(phone)) return status('대표번호를 하이픈과 함께 입력하세요.');
  $('policyPreview').textContent = CS.policyText($('policy').value, phone) || '(전송할 정책 없음)';
  $('saveProfile').disabled = false;
};
$('saveProfile').onclick = async () => {
  if ($('saveProfile').disabled || !$('profileSite').value) return;
  const key = 'profile:' + $('profileSite').value;
  const publicPhone = $('publicPhone').value.trim();
  // 원문 그대로 저장한다. 정책은 전송 직전 background.js에서 CS.policyText로 가린다(미리보기와 동일).
  // 저장 문구는 카드 안에서 답변으로만 쓰이고 Google로 전송되지 않는다.
  const policy = $('policy').value.trim();
  const templates = $('templates').value.split('\n').map(t => t.trim()).filter(Boolean);
  if (templates.length > 10) return status('저장 문구는 최대 10개입니다.');
  try {
    await chrome.storage.local.set({[key]:{policy,publicPhone,templates,length:$('length').value}});
    await readProfile(); status('사이트별 설정을 저장했습니다.');
  } catch { status('사이트별 설정을 저장하지 못했습니다.'); }
};
$('diagnose').onclick = async () => {
  const {geminiApiKey, model=CS.defaultModel} = await chrome.storage.local.get(['geminiApiKey','model']);
  if (!geminiApiKey || !CS.validModel(model)) return status('키와 모델을 먼저 저장하세요.');
  const start = performance.now();
  try {
    const result = await fetch('https://generativelanguage.googleapis.com/v1beta/models/' + model, {
      headers:{'x-goog-api-key':geminiApiKey},signal:AbortSignal.timeout(10000)
    });
    status(result.ok ? '모델 조회 성공 (' + Math.round(performance.now()-start) + 'ms)' : '모델 조회 실패 (HTTP ' + result.status + ')');
  } catch { status('모델 조회 시간 초과 또는 네트워크 오류입니다.'); }
};
void load().catch(() => status('설정을 불러오지 못했습니다. 확장 프로그램을 다시 로드해 주세요.'));
