// force deploy 1782485358460
﻿/* 部活動黒板 v3.0 - メインアプリケーション */
let currentUser = null, currentTab = null, currentThreadId = null;
let reloadTimer = null, notifCheckTimer = null, clockTimer = null;
let CLUBS = ['サッカー部','男子バスケ部','女子バスケ部','卓球部','陸上部','野球部','バレーボール部','男子テニス部','女子テニス部','茶道部','美術部','吹奏楽部'];
let COMMITTEES = ['生徒会','整備委員会','生活委員会','保健委員会','図書委員会','給食委員会','放送委員会','体育委員会','合唱委員会','中央委員会','部活動委員会','1学年委員会','2学年委員会','3学年委員会'];
// === 学校（複数校対応）: 入口URL /s/学校コード で学校を決める。無ければ既定校 ===
let currentSchool = { code: 'jochu', name: '上中', clubs: null, committees: null };
function detectSchoolCode() {
  const m = location.pathname.match(/^\/s\/([a-z0-9][a-z0-9-]*)/i);
  if (m) { try { localStorage.setItem('school_code', m[1].toLowerCase()); } catch {} return m[1].toLowerCase(); }
  try { return localStorage.getItem('school_code') || 'jochu'; } catch { return 'jochu'; }
}
currentSchool.code = detectSchoolCode();
function explicitSchoolCode(){const m=location.pathname.match(/^\/s\/([a-z0-9][a-z0-9-]*)/i);return m?m[1].toLowerCase():null;}
function toHalfWidthInput(v){return String(v||'').replace(/[０-９Ａ-Ｚａ-ｚ－]/g,ch=>ch==='－'?'-':String.fromCharCode(ch.charCodeAt(0)-0xFEE0));}
function schoolQuery() { return '?school=' + encodeURIComponent(currentSchool.code); }
function noticeLabel() { return (currentSchool.name || '学校') + '連絡'; }
// アンケート機能の公開フラグ。再開するときは true にするだけ（サーバー側 src/routes/surveys.ts の SURVEY_ENABLED も合わせる）。
const SURVEY_ENABLED = false;
function surveyComingSoonHTML() {
  return '<div class="empty-state"><i class="fas fa-poll"></i><p class="font-bold">アンケートは近日公開です</p><p class="text-sm mt-1">ただいま準備中です。公開までもう少しお待ちください。</p></div>';
}
function applySchool(school) {
  if (!school) return;
  currentSchool = { ...currentSchool, ...school };
  if (Array.isArray(school.clubs) && school.clubs.length) CLUBS = school.clubs;
  if (Array.isArray(school.committees) && school.committees.length) COMMITTEES = school.committees;
  const title = '部活動黒板';
  document.title = title;
  const lt = document.getElementById('login-title'); if (lt) lt.textContent = title;
  const ls = document.getElementById('login-subtitle'); if (ls) ls.textContent = (school.name || '学校') + '生のための情報共有プラットフォーム';
  const ht = document.getElementById('header-title'); if (ht) ht.textContent = title;
  try { localStorage.setItem('school_code', currentSchool.code); } catch {}
}
async function loadSchoolInfo() {
  try { const r = await api('/api/schools/' + encodeURIComponent(currentSchool.code)); if (r.school) applySchool(r.school); } catch {}
}
const ROLE_LABELS = {admin:'管理者',sub_admin:'副管理者',teacher:'先生',captain:'部長',chairman:'委員長',vice_captain:'副部長',vice_chairman:'副委員長',student:'生徒',student_council:'生徒会',operator:'運営管理者'};
const ALL_ROLES = ['admin','sub_admin','teacher','captain','chairman','vice_captain','vice_chairman','student','student_council'];
const EMOJIS = ['👍','❤️','😊','🎉','😮','🙏'];

// === 共通UIヘルパー（読み込み/エラー/自動更新/連打防止） ===
const POST_BTN_CLASS='primary-btn';
let _pendingListUpdates={},_listHtmlCache={},_listIdCache={},_retrySeq=0,_authChecking=true,_sessionExpired=false,_lastClickedBtn=null,_lastClickAt=0,_refreshErrorAt=0;
window._retryFns={};
function injectAppStyles(){
  if(document.getElementById('app-js-styles'))return;
  const st=document.createElement('style');st.id='app-js-styles';
  st.textContent=[
    '.text-xs{font-size:13px!important;line-height:1.5!important}.text-sm{font-size:15px!important;line-height:1.55!important}',
    '.text-gray-400{color:#64748b!important}.text-gray-500{color:#475569!important}',
    '.sub-nav-btn{font-size:14px;min-height:44px}.h-scroll-tab{font-size:15px;min-height:44px}',
    '.h-scroll-tabs{scroll-snap-type:x proximity;padding-right:36px;-webkit-mask-image:linear-gradient(to right,#000 calc(100% - 28px),transparent);mask-image:linear-gradient(to right,#000 calc(100% - 28px),transparent)}',
    '.h-scroll-tab{scroll-snap-align:start}.h-scroll-tab.is-mine{border-color:#2d6a4f;box-shadow:inset 0 0 0 1px #2d6a4f}',
    '#nav-tabs{justify-content:flex-start!important;scroll-snap-type:x proximity;padding:4px 34px 4px 4px;scrollbar-width:thin}',
    '.nav-btn{min-width:68px;flex:0 0 auto;min-height:56px;padding:6px 4px;font-size:12px;line-height:1.25;scroll-snap-align:start;color:#546e7a}',
    '#bottom-nav{position:relative}',
    '@media (max-width:767px){#bottom-nav::after{content:"";position:absolute;right:0;top:0;bottom:0;width:30px;background:linear-gradient(to right,rgba(255,255,255,0),#fff);pointer-events:none}}',
    '@media (min-width:768px) and (max-width:1023px){#nav-tabs{justify-content:center!important;padding:4px}.nav-btn{min-width:76px}}',
    'button[disabled]{opacity:.55;cursor:not-allowed!important}',
    '.list-loading,.list-error{text-align:center;padding:40px 20px;color:#475569}',
    '.list-loading .fa-spinner{font-size:30px;color:#2d6a4f;margin-bottom:12px;display:block}',
    '.list-error .fa-wifi,.list-error .fa-exclamation-circle{font-size:36px;color:#d97706;margin-bottom:12px;display:block}',
    '.empty-state{color:#475569}.empty-state p{font-size:16px;color:#334155}',
    '.empty-state>i{font-size:56px}.empty-state button{display:inline-flex;align-items:center;gap:6px;white-space:nowrap}.empty-state button i{font-size:14px!important;display:inline!important;margin:0!important}',
    '#new-items-pill{position:fixed;left:50%;transform:translateX(-50%);bottom:84px;z-index:60;background:#2d6a4f;color:#fff;border:none;border-radius:999px;padding:10px 18px;font-size:14px;font-weight:700;box-shadow:0 8px 24px rgba(0,0,0,.25);cursor:pointer}',
    '#auth-checking{position:absolute;inset:0;z-index:20;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:14px;background:rgba(20,83,45,.92);color:#fff;font-size:16px;font-weight:700;text-align:center;padding:24px}',
    '#auth-checking .fa-spinner{font-size:34px}',
    '.screen-desc{font-size:14px;color:#334155;padding:0 16px 10px;line-height:1.6}',
    '.skeleton{position:relative;min-height:48px}.skeleton::after{content:"読み込み中…";position:absolute;inset:0;display:flex;align-items:center;justify-content:center;color:#475569;font-size:14px;font-weight:600}'
  ].join('\n');
  document.head.appendChild(st);
}
injectAppStyles();
document.addEventListener('click',function(e){const b=e.target.closest?e.target.closest('button'):null;if(b){_lastClickedBtn=b;_lastClickAt=Date.now();}},true);
function isOfflineError(e){if(e&&e.status)return false;return !navigator.onLine||(e&&(e.isOffline||e.name==='TypeError'||/failed to fetch|networkerror|load failed/i.test(e.message||'')));}
function japaneseError(e,fallback){
  const m=(e&&e.message)||'';
  if(isOfflineError(e))return 'オフラインのようです。通信環境を確認して、もう一度お試しください。';
  if(e&&e.status===401)return 'ログインの有効期限が切れました。再ログインしてください。';
  if(e&&e.status===403)return 'この操作を行う権限がありません。';
  if(e&&e.status===404)return '見つかりませんでした。画面を更新してもう一度お試しください。';
  if(e&&e.code==='login_locked'&&m)return m;
  if(e&&(e.code==='d1_limit'||/利用上限/.test(m)))return '本日の利用上限に達しました。明日朝9時以降に復旧します。';
  if(e&&e.status>=500)return 'サーバーで問題が起きました。少し待ってからもう一度お試しください。';
  if(/unauthorized|not authenticated|session expired/i.test(m))return 'ログインの有効期限が切れました。再ログインしてください。';
  if(/forbidden/i.test(m))return 'この操作を行う権限がありません。';
  if(/not found/i.test(m))return '見つかりませんでした。画面を更新してもう一度お試しください。';
  if(/abort|timeout|timed out/i.test(m)||(e&&e.name==='AbortError'))return '通信がタイムアウトしました。もう一度お試しください。';
  if(m&&!/^[ -~]+$/.test(m))return m;
  return fallback||'うまくいきませんでした。もう一度お試しください。';
}
function loadingHTML(label){return '<div class="list-loading" role="status" aria-live="polite"><i class="fas fa-spinner fa-spin"></i><p>'+esc(label||'読み込み中…')+'</p></div>';}
function registerRetry(fn){const id='r'+(++_retrySeq);window._retryFns[id]=fn;return id;}
function runRetry(id){const fn=window._retryFns[id];if(fn)fn();}
function errorHTML(e,retryFn,fallback){
  const offline=isOfflineError(e);
  const title=offline?'オフラインのようです':'読み込めませんでした';
  const msg=japaneseError(e,fallback||'通信に失敗しました。もう一度お試しください。');
  const btn=retryFn?'<button onclick="runRetry(\''+registerRetry(retryFn)+'\')" class="'+POST_BTN_CLASS+' mt-4"><i class="fas fa-redo mr-1"></i>もう一度試す</button>':'';
  return '<div class="list-error" role="alert"><i class="fas '+(offline?'fa-wifi':'fa-exclamation-circle')+'"></i><p class="font-bold text-gray-700">'+title+'</p><p class="text-sm mt-1">'+esc(msg)+'</p>'+btn+'</div>';
}
function emptyHTML(icon,title,desc,actionHtml){
  return '<div class="empty-state"><i class="fas '+icon+'"></i><p class="font-bold">'+esc(title)+'</p>'+(desc?'<p class="text-sm mt-1">'+esc(desc)+'</p>':'')+'<div class="empty-sample" aria-hidden="true"><span class="empty-sample-badge">見本</span><span class="empty-sample-title">お知らせのタイトル</span><span class="empty-sample-body">新しい連絡が届くと、このようなカードで表示されます。</span></div>'+(actionHtml?'<div class="mt-4">'+actionHtml+'</div>':'')+'</div>';
}
function showListError(container,e,retryFn,opts){
  if(!container)return;
  if(opts&&opts.soft&&container.innerHTML&&!container.querySelector('.list-loading,.skeleton')){
    if(Date.now()-_refreshErrorAt>120000){_refreshErrorAt=Date.now();toast(isOfflineError(e)?'オフラインのため自動更新できませんでした':'自動更新に失敗しました。表示中の内容はそのままです','error');}
    return;
  }
  container.innerHTML=errorHTML(e,retryFn);
  delete _listHtmlCache[container.id];delete _listIdCache[container.id];
}
function isModalOpen(){
  return ['modal-overlay','setup-modal','register-modal','init-modal'].some(function(id){const el=document.getElementById(id);return el&&!el.classList.contains('hidden');});
}
function isInputFocused(){
  const a=document.activeElement;if(!a)return false;
  return /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName)||a.isContentEditable;
}
function extractItemIds(html){
  const ids=new Set();let m;const re=/data-new-id="([^"]+)"/g;
  while((m=re.exec(html)))ids.add(m[1]);
  return ids;
}
function showNewItemsPill(text){
  let pill=document.getElementById('new-items-pill');
  if(!pill){pill=document.createElement('button');pill.id='new-items-pill';document.body.appendChild(pill);}
  pill.textContent=text||'新しい投稿があります ↑';
  pill.onclick=function(){const sc=document.getElementById('tab-content');if(sc)sc.scrollTo({top:0,behavior:'smooth'});const ml=document.getElementById('msg-list');if(ml)ml.scrollTo({top:ml.scrollHeight,behavior:'smooth'});pill.remove();};
  clearTimeout(pill._timer);pill._timer=setTimeout(function(){if(pill.parentNode)pill.remove();},12000);
}
function applyListUpdate(container,html,opts){
  opts=opts||{};if(!container)return false;
  const key=container.id||opts.key||'list';
  if(_listHtmlCache[key]===html)return false;
  const newIds=extractItemIds(html);
  const oldIds=_listIdCache[key];
  const hasNew=!!(oldIds&&[...newIds].some(function(id){return !oldIds.has(id);}));
  if(!opts.force&&(isModalOpen()||isInputFocused())){
    const already=!!_pendingListUpdates[key];
    _pendingListUpdates[key]={containerId:container.id,html:html,hasNew:hasNew||(_pendingListUpdates[key]&&_pendingListUpdates[key].hasNew),label:opts.newLabel};
    if(hasNew&&!already)toast('新しい投稿があります。入力が終わると表示します','info');
    return false;
  }
  const scroller=document.getElementById('tab-content');
  const scrollTop=scroller?scroller.scrollTop:0;
  const ownScroll=container.scrollTop;
  const nearBottom=container.scrollHeight-container.scrollTop-container.clientHeight<120;
  const savedInputs={};
  container.querySelectorAll('input[id],textarea[id],select[id]').forEach(function(el){savedInputs[el.id]={value:el.value,checked:el.checked};});
  container.innerHTML=html;
  Object.keys(savedInputs).forEach(function(id){const el=document.getElementById(id);if(el&&container.contains(el)){if(el.type==='checkbox'||el.type==='radio')el.checked=savedInputs[id].checked;else if(savedInputs[id].value)el.value=savedInputs[id].value;}});
  _listHtmlCache[key]=html;_listIdCache[key]=newIds;
  if(scroller&&scrollTop>0)scroller.scrollTop=scrollTop;
  if(container.id==='msg-list'){if(nearBottom||opts.force)container.scrollTop=container.scrollHeight;else container.scrollTop=ownScroll;}
  else if(ownScroll>0)container.scrollTop=ownScroll;
  if(hasNew&&!opts.silentNew&&!opts.force){
    if(scrollTop>240&&container.id!=='msg-list')showNewItemsPill(opts.newLabel);
    else toast(opts.newLabel||'新しい投稿があります','info');
  }
  return true;
}
function flushPendingListUpdates(){
  if(isModalOpen()||isInputFocused())return;
  const keys=Object.keys(_pendingListUpdates);if(!keys.length)return;
  keys.forEach(function(key){
    const p=_pendingListUpdates[key];delete _pendingListUpdates[key];
    const c=document.getElementById(p.containerId);
    if(c)applyListUpdate(c,p.html,{force:true,newLabel:p.label});
  });
}
document.addEventListener('focusout',function(){setTimeout(flushPendingListUpdates,150);});
function formatClassLabel(grade,classNum){
  const g=parseInt(grade),c=parseInt(classNum);
  if(!g||!c)return '';
  if(g>9){ // 一括生成で入学年度が入っている場合は学年に換算（対象キーは変えない）
    const now=new Date();const schoolYear=now.getMonth()>=3?now.getFullYear():now.getFullYear()-1;
    const converted=schoolYear-g+1;
    if(converted>=1&&converted<=3)return converted+'年'+c+'組';
    return g+'年度入学 '+c+'組';
  }
  return g+'年'+c+'組';
}
function classSortKey(x){const g=parseInt(x.grade)||0;return (g>9?10000+g:g)*100+(parseInt(x.class_num)||0);}
function setAuthChecking(on){
  _authChecking=on;
  const screen=document.getElementById('login-screen');if(!screen)return;
  const loading=document.getElementById('auth-loading');
  const card=document.getElementById('login-card');
  if(on){
    if(loading)loading.classList.remove('hidden');
    if(card)card.classList.add('hidden');
    screen.setAttribute('aria-busy','true');
    screen.querySelectorAll('input,button').forEach(function(el){el.disabled=true;});
  }else{
    if(loading)loading.classList.add('hidden');
    if(card)card.classList.remove('hidden');
    screen.removeAttribute('aria-busy');
    screen.querySelectorAll('input,button').forEach(function(el){el.disabled=false;});
  }
}
setAuthChecking(true);
function handleSessionExpired(){
  if(_sessionExpired||!currentUser)return;
  _sessionExpired=true;currentUser=null;clearTimers();
  const app=document.getElementById('app');if(app)app.classList.add('hidden');
  showLogin();toast('ログインの有効期限が切れました。再ログインしてください','error');
}
async function softRefreshCurrentTab(){
  if(document.hidden||!currentUser||!currentTab||currentTab==='settings'||window._peActive)return;
  try{
    if(currentTab==='bulletin')await loadPosts('bulletin','','bulletin-list',{soft:true});
    else if(currentTab==='notice'){
      const t=window._noticeTab||'school_notice';
      if(t==='survey'&&SURVEY_ENABLED)await loadSurveys(window._surveyStatus||'open','survey-list',{soft:true});
      else await loadPosts(t,'','notice-content',{soft:true});
    }
    else if(currentTab==='committee'&&window.currentCommitteeTarget)await loadPosts('committee',window.currentCommitteeTarget,'committee-list',{soft:true});
    else if(currentTab==='club'&&window.currentClubTarget)await loadPosts('club',window.currentClubTarget,'club-list',{soft:true});
    else if(currentTab==='classgroup'&&window.classTarget)await loadPosts('class',window.classTarget,'class-list',{soft:true});
    else if(currentTab==='question'){
      const t=window._questionTab||'my';
      if(t==='sent')await loadSentQuestions({soft:true});else if(t==='history')await loadQuestionHistory({soft:true});else await loadMyQuestions({soft:true});
    }
    else if(currentTab==='messages'){
      if(document.getElementById('msg-list')&&currentThreadId)await loadMessages(currentThreadId,{soft:true});
      else await loadThreads('direct',{soft:true});
    }
    else if(currentTab==='captchat')await loadCaptChatThreads({soft:true});
    else if(currentTab==='consult')await loadConsultations({soft:true});
    else if(currentTab==='notifications'){
      if(window._notifTab==='self')await loadSelfNotifications({soft:true});else await loadNotifications({soft:true});
    }
  }catch(e){/* 各load側で表示済み */}
}
document.addEventListener('visibilitychange',function(){if(!document.hidden){flushPendingListUpdates();softRefreshCurrentTab();}});


function forceUpdate(){if(!confirm('アプリを最新バージョンに更新しますか？'))return;toast('更新中...','info');if('caches' in window){caches.keys().then(keys=>Promise.all(keys.map(k=>caches.delete(k)))).then(()=>{if('serviceWorker' in navigator){navigator.serviceWorker.getRegistrations().then(regs=>{regs.forEach(r=>r.unregister());});}setTimeout(()=>location.reload(true),500);});}else{location.reload(true);}}

let deferredPrompt = null;

document.addEventListener('DOMContentLoaded', () => { loadSchoolInfo(); checkAuth(); if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(()=>{}); });

window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); deferredPrompt = e; });

async function checkAuth() {
  setAuthChecking(true);
  try { const r=await api('/api/auth/me'); if(r.user) { currentUser=r.user; if(r.user.school) applySchool(r.user.school);_sessionExpired=false; if(currentUser.first_login||currentUser.must_change_password) showSetupModal(); else showApp(); } else showLogin(); }
  catch(e) { showLogin(); if(isOfflineError(e))toast(japaneseError(e),'error'); }
  finally { if(!currentUser)setAuthChecking(false); }
}

let _loginLockTimer=null;
function showLoginLocked(errEl,minutes){
  let remain=Math.max(1,parseInt(minutes)||15);
  const render=()=>{errEl.innerHTML='<div style="font-weight:700;margin-bottom:4px"><i class="fas fa-lock mr-1"></i>ログインがロックされました</div><div>パスワードの入力間違いが続いたため、一時的にログインできません。あと約<b>'+remain+'分</b>で自動的に解除されます。</div><div style="margin-top:6px">急ぐ場合は、<b>先生にパスワードの再設定をお願いしてください</b>。先生が再設定すると、すぐにログインできます。</div>';errEl.classList.remove('hidden');};
  render();
  if(_loginLockTimer)clearInterval(_loginLockTimer);
  _loginLockTimer=setInterval(()=>{remain--;if(remain<=0){clearInterval(_loginLockTimer);_loginLockTimer=null;errEl.innerHTML='<div style="font-weight:700">ロックが解除されました。もう一度ログインしてください。</div>';}else render();},60000);
}
async function doLogin() {
  const username=document.getElementById('login-username').value.trim();
  const password=document.getElementById('login-password').value;
  const errEl=document.getElementById('login-error'); errEl.classList.add('hidden');
  if(!username||!password) { errEl.textContent='入力してください'; errEl.classList.remove('hidden'); return; }
  try { const r=await api('/api/auth/login',{method:'POST',body:{username,password,school_code:currentSchool.code}}); currentUser=r.user; if(r.user.school) applySchool(r.user.school); if(currentUser.first_login||currentUser.must_change_password) showSetupModal(); else showApp(); }
  catch(e) { if(e&&(e.code==='login_locked'||e.status===429)){showLoginLocked(errEl,(e.data&&e.data.remaining_minutes)||15);}else{errEl.textContent=japaneseError(e,'ログインに失敗しました。IDとパスワードを確認してください。'); errEl.classList.remove('hidden');} }
}

async function doLogout() {
  try{await api('/api/auth/logout',{method:'POST'});}catch(e){}
  currentUser=null; clearTimers();
  document.getElementById('app').classList.add('hidden');
  document.getElementById('setup-modal').classList.add('hidden');
  hideRegisterModal(); showLogin();
}

async function doRegister() {
  const token=toHalfWidthInput(document.getElementById('reg-token').value).replace(/[\s-]/g,'').toUpperCase();
  const uname=toHalfWidthInput(document.getElementById('reg-username').value).trim();
  const pw=toHalfWidthInput(document.getElementById('reg-password').value);
  const errEl=document.getElementById('register-error'); errEl.classList.add('hidden');
  const fail=(msg)=>{errEl.textContent=msg;errEl.classList.remove('hidden');};
  if(!token)return fail('招待コードを入力してください');
  if(!uname||/\s/.test(uname))return fail('ログインIDを入力してください（空白は使えません）');
  if(pw.length<8)return fail('パスワードは8文字以上で入力してください');
  const body={token,username:uname,password:pw};
  const entry=explicitSchoolCode(); if(entry)body.school_code=entry;
  try {
    const r=await api('/api/auth/register',{method:'POST',body});
    hideRegisterModal();
    if(r.school_code){currentSchool={...currentSchool,code:r.school_code,name:r.school_name||currentSchool.name};try{localStorage.setItem('school_code',r.school_code);}catch{}loadSchoolInfo();}
    const lu=document.getElementById('login-username'); if(lu)lu.value=uname;
    const lp=document.getElementById('login-password'); if(lp)lp.value='';
    toast('登録完了。ログインしてください','success');
  }
  catch(e) { fail(japaneseError(e,'登録に失敗しました。もう一度お試しください。')); }
}

function showLogin() { document.getElementById('login-screen').classList.remove('hidden'); setAuthChecking(false); }
function hideLogin() { document.getElementById('login-screen').classList.add('hidden'); setAuthChecking(false); }
function showRegisterModal() { document.getElementById('register-modal').classList.remove('hidden'); }
function hideRegisterModal() { document.getElementById('register-modal').classList.add('hidden'); }

function showInitForm() { document.getElementById('init-modal').classList.remove('hidden'); }
function hideInitModal() { document.getElementById('init-modal').classList.add('hidden'); }
async function doInit() {
  const username=document.getElementById('init-username').value.trim();
  const password=document.getElementById('init-password').value;
  const errEl=document.getElementById('init-error'); errEl.classList.add('hidden');
  if(!username||!password) { errEl.textContent='入力してください'; errEl.classList.remove('hidden'); return; }
  try { await api('/api/auth/init',{method:'POST',body:{username,password}}); hideInitModal(); toast('管理者作成完了。ログインしてください','success'); }
  catch(e) { errEl.textContent=japaneseError(e,'作成に失敗しました。もう一度お試しください。'); errEl.classList.remove('hidden'); }
}

let setupStep=0,setupData={};

function showSetupModal() {
  hideLogin();
  setupStep=0; setupData={};
  document.getElementById('setup-modal').classList.remove('hidden');
  renderSetupStep();
}

function renderSetupStep() {
  const c=document.getElementById('setup-form-container');
  const role=currentUser.role;
  let h='<div class="mb-4 flex items-center gap-2 text-xs text-gray-400">';
  const totalSteps=role==='admin'?3:role==='teacher'?6:1;
  for(let i=0;i<totalSteps;i++) h+='<div class="w-3 h-3 rounded-full '+(i<=setupStep?'bg-blue-600':'bg-gray-200')+'"></div>';
  h+='</div>';
  if(role==='teacher') {
    if(setupStep===0) {
      h+='<div class="text-center py-4"><p class="text-lg font-bold mb-6">質問1: お名前は？</p><input id="setup-name" type="text" class="form-input text-center text-lg" placeholder="例: 山田 太郎"><div class="mt-6"><button onclick="setupNextName()" class="bg-blue-600 text-white px-10 py-3 rounded-xl text-lg font-semibold hover:bg-blue-700 transition"><i class="fas fa-arrow-right mr-2"></i>次へ</button></div></div>';
    } else if(setupStep===1) {
      h+='<div class="text-center py-4"><p class="text-lg font-bold mb-6">質問2: あなたの役職は？</p><div class="flex gap-3 justify-center flex-wrap">';
      h+='<button onclick="setupPosition(\'一般教員\')" class="bg-green-600 text-white px-6 py-3 rounded-xl text-lg font-semibold hover:bg-green-700 transition">一般教員</button>';
      h+='<button onclick="setupPosition(\'校長\')" class="bg-purple-600 text-white px-6 py-3 rounded-xl text-lg font-bold hover:bg-purple-700 transition"><i class="fas fa-crown mr-1"></i>校長</button>';
      h+='<button onclick="setupPosition(\'教頭\')" class="bg-indigo-600 text-white px-6 py-3 rounded-xl text-lg font-bold hover:bg-indigo-700 transition"><i class="fas fa-user-tie mr-1"></i>教頭</button>';
      h+='</div></div>';
    } else if(setupStep===2) {
      h+='<div class="text-center py-4"><p class="text-lg font-bold mb-6">質問3: 担任を持っていますか？</p><div class="flex gap-4 justify-center"><button onclick="setupHomeroom(true)" class="bg-blue-600 text-white px-8 py-3 rounded-xl text-lg font-semibold hover:bg-blue-700 transition">はい</button><button onclick="setupHomeroom(false)" class="bg-gray-200 text-gray-700 px-8 py-3 rounded-xl text-lg font-semibold hover:bg-gray-300 transition">いいえ</button></div></div>';
    } else if(setupStep===3) {
      h+='<div class="text-center py-4"><p class="text-lg font-bold mb-6">質問4: 何年何組の担任ですか？</p><div class="flex gap-3 justify-center items-center"><select id="setup-hr-year" class="form-input text-lg w-24 text-center"><option value="1">1年</option><option value="2">2年</option><option value="3">3年</option></select><span class="text-lg font-bold">年</span><select id="setup-hr-class" class="form-input text-lg w-24 text-center">';
      for(let i=1;i<=4;i++) h+='<option value="'+i+'">'+i+'</option>';
      h+='</select><span class="text-lg font-bold">組</span></div><div class="mt-6"><button onclick="setupHomeroomClass()" class="bg-blue-600 text-white px-10 py-3 rounded-xl text-lg font-semibold hover:bg-blue-700 transition"><i class="fas fa-check mr-2"></i>決定</button></div></div>';
    } else if(setupStep===4) {
      h+='<div class="text-center py-4"><p class="text-lg font-bold mb-6">質問'+(setupData.is_homeroom?5:4)+': 担当教科は？</p><div class="flex gap-2 justify-center flex-wrap">';
      const subs=['国語','数学','社会','理科','英語','音楽','美術','体育','技術','家庭科','保健'];
      subs.forEach(s=>h+='<button onclick="setupSubject(\''+s+'\')" class="bg-green-600 text-white px-6 py-3 rounded-xl text-lg font-semibold hover:bg-green-700 transition">'+s+'</button>');
      h+='<button onclick="setupSubjectOther()" class="bg-gray-200 text-gray-700 px-6 py-3 rounded-xl text-lg font-semibold hover:bg-gray-300 transition">その他</button>';
      h+='</div></div>';
    } else if(setupStep===5) {
      h+='<div class="text-center py-4"><p class="text-lg font-bold mb-6">質問'+((setupData.subject==='校長'||setupData.subject==='教頭')?3:(setupData.is_homeroom?6:5))+': 新しいパスワードを設定してください（必須）</p><div class="space-y-3"><input id="setup-password" type="password" class="form-input text-center text-lg" placeholder="初期パスワードとは別のものを→変更しない"></div><p class="text-sm text-gray-400 mt-2">変更する場合は8文字以上。初期パスワードとは別のものをだと現在のパスワードのままです</p></div><div class="mt-6 flex justify-center"><button onclick="submitSetup()" class="bg-blue-600 text-white px-10 py-3 rounded-xl text-lg font-semibold hover:bg-blue-700 transition"><i class="fas fa-check mr-2"></i>設定を完了する</button></div>';
    }
  } else if(role==='admin') {
    if(setupStep===0) {
      h+='<div class="text-center py-4"><p class="text-lg font-bold mb-6">質問1: お名前は？</p><input id="setup-name" type="text" class="form-input text-center text-lg" placeholder="例: 山田 太郎"><div class="mt-6"><button onclick="setupNextName()" class="bg-blue-600 text-white px-10 py-3 rounded-xl text-lg font-semibold hover:bg-blue-700 transition"><i class="fas fa-arrow-right mr-2"></i>次へ</button></div></div>';
    } else if(setupStep===1) {
      h+='<div class="text-center py-4"><p class="text-lg font-bold mb-6">質問2: あなたの役職は？</p><div class="flex gap-3 justify-center flex-wrap">';
      h+='<button onclick="setupSubject(\'校長\')" class="bg-purple-600 text-white px-8 py-4 rounded-xl text-lg font-bold hover:bg-purple-700 transition"><i class="fas fa-crown mr-2"></i>校長</button>';
      h+='<button onclick="setupSubject(\'教頭\')" class="bg-indigo-600 text-white px-8 py-4 rounded-xl text-lg font-bold hover:bg-indigo-700 transition"><i class="fas fa-user-tie mr-2"></i>教頭</button>';
      h+='<button onclick="setupSubject(\'管理者\')" class="bg-gray-600 text-white px-8 py-4 rounded-xl text-lg font-bold hover:bg-gray-700 transition"><i class="fas fa-cog mr-2"></i>管理者</button>';
      h+='</div></div>';
    } else if(setupStep===2) {
      h+='<div class="text-center py-4"><p class="text-lg font-bold mb-6">質問3: 新しいパスワードを設定してください（必須）</p><div class="space-y-3"><input id="setup-password" type="password" class="form-input text-center text-lg" placeholder="初期パスワードとは別のものを→変更しない"></div><p class="text-sm text-gray-400 mt-2">変更する場合は8文字以上。初期パスワードとは別のものをだと現在のパスワードのままです</p></div><div class="mt-6 flex justify-center"><button onclick="submitSetup()" class="bg-blue-600 text-white px-10 py-3 rounded-xl text-lg font-semibold hover:bg-blue-700 transition"><i class="fas fa-check mr-2"></i>設定を完了する</button></div>';
    }
  } else {
    h+='<div class="text-center py-4"><p class="text-lg font-bold mb-6">質問1: お名前は？</p><input id="setup-name" type="text" class="form-input text-center text-lg" placeholder="例: 山田 太郎"></div>';
    h+='<div class="grid grid-cols-3 gap-2 mt-4"><div><label class="form-label">学年</label><select id="setup-grade" class="form-input"><option value="">選択</option><option value="1">1年</option><option value="2">2年</option><option value="3">3年</option></select></div><div><label class="form-label">クラス</label><select id="setup-class" class="form-input">';
    for(let i=1;i<=4;i++) h+='<option value="'+i+'">'+i+'組</option>';
    h+='</select></div><div><label class="form-label">番号</label><select id="setup-number" class="form-input">';
    for(let i=1;i<=50;i++) h+='<option value="'+i+'">'+i+'</option>';
    h+='</select></div></div>';

    h+='<div class="mt-4"><label class="form-label">新しいパスワード（必須・8文字以上）</label><input id="setup-password" type="password" class="form-input" placeholder="初期パスワードとは別のもの" autocomplete="new-password"></div>';
    h+='<div class="mt-6 flex justify-center"><button onclick="submitSetup()" class="bg-blue-600 text-white px-10 py-3 rounded-xl text-lg font-semibold"><i class="fas fa-check mr-2"></i>設定を完了する</button></div>';
  }
  c.innerHTML=h;
}

function setupPosition(v){setupData.position=v;if(v==='校長'||v==='教頭'){setupData.subject=v;setupData.is_homeroom=false;setupData.homeroom_class=null;setupStep=5;renderSetupStep();}else{setupStep=2;renderSetupStep();}}
function setupHomeroom(v){setupData.is_homeroom=v;if(v){setupStep=3;renderSetupStep();}else{setupData.homeroom_class=null;setupStep=4;renderSetupStep();}}
function setupHomeroomClass(){var y=parseInt(document.getElementById('setup-hr-year')?.value);var c=parseInt(document.getElementById('setup-hr-class')?.value);if(!y||!c)return;setupData.homeroom_year=y;setupData.homeroom_class=c;setupStep=4;renderSetupStep();}
function setupSubject(v){setupData.subject=v;setupStep++;renderSetupStep();}
function setupSubjectOther(){const c=document.getElementById('setup-form-container');c.innerHTML='<div class="text-center py-4"><p class="text-lg font-bold mb-6">担当教科を入力してください</p><input id="setup-subject-other" type="text" class="form-input text-center text-lg" placeholder="例: 養護"><div class="mt-6 flex justify-center gap-3"><button onclick="renderSetupStep()" class="bg-gray-200 text-gray-700 px-6 py-3 rounded-xl text-lg font-semibold">戻る</button><button onclick="setupSubjectOtherSubmit()" class="bg-blue-600 text-white px-10 py-3 rounded-xl text-lg font-semibold hover:bg-blue-700 transition"><i class="fas fa-check mr-2"></i>決定</button></div></div>';const i=document.getElementById('setup-subject-other');if(i)i.focus();}
function setupSubjectOtherSubmit(){var v=document.getElementById('setup-subject-other')?.value.trim();if(!v){toast('教科名を入力してください','error');return;}setupData.subject=v;setupStep++;renderSetupStep();}
function setupNextName(){var v=document.getElementById('setup-name')?.value.trim();if(!v){toast('名前を入力してください','error');return;}setupData.name=v;setupStep++;renderSetupStep();}

async function resetMySetup(){if(!confirm('セットアップをやり直しますか？\n名前・担任クラス・教科の設定が消えて、初期設定画面から登録し直しになります。\n（ログインID・パスワード・役職は変わりません）'))return;try{await api('/api/auth/reset-setup',{method:'POST'});toast('リセットしました。再ログインしてください','success');setTimeout(()=>location.reload(),1500);}catch(e){toast(japaneseError(e,'リセット失敗'),'error');}}

async function submitSetup() {
  const nameEl=document.getElementById('setup-name');
  const name=nameEl?nameEl.value.trim():setupData.name||'';
  if(!name){toast('名前を入力してください','error');return;}
  const _pw=document.getElementById('setup-password')?.value||'';if(_pw.length<8){toast('新しいパスワードを8文字以上で設定してください','error');return;}const body={name,password:_pw,current_password:document.getElementById('setup-current-password')?.value||undefined};
  const role=currentUser.role;
  if(role==='teacher') {
    if(setupData.is_homeroom!==undefined)body.is_homeroom=setupData.is_homeroom;
    if(setupData.homeroom_year!==undefined)body.homeroom_year=setupData.homeroom_year;
    if(setupData.homeroom_class!==undefined)body.homeroom_class=setupData.homeroom_class;
    if(setupData.subject)body.subject=setupData.subject;
  } else if(role==='admin') {
    if(setupData.subject)body.subject=setupData.subject;
  } else {
    body.grade=parseInt(document.getElementById('setup-grade')?.value)||undefined;
    body.class_num=parseInt(document.getElementById('setup-class')?.value)||undefined;
    body.number=parseInt(document.getElementById('setup-number')?.value)||undefined;
  }
  try { const r=await api('/api/auth/setup',{method:'POST',body}); currentUser=r.user; document.getElementById('setup-modal').classList.add('hidden'); showApp(); toast('設定完了','success'); }
  catch(e) { toast(japaneseError(e,'設定失敗'),'error'); }
}

function showApp() {
  hideLogin(); document.getElementById('setup-modal').classList.add('hidden');
  document.getElementById('app').classList.remove('hidden');
  updateHeader(); buildNav(); loadInfoBar(); startTimers(); startClock();
  const route=parseHashRoute();
  navigateTo(getVisibleTabs().some(t=>t.id===route.tab)?route.tab:getDefaultTab(),{fromHash:true,sub:route.sub});
  checkPushSetting();
  pollNotifications();
  startSystemStatusMonitor();
}

function getDefaultTab() { const t=getVisibleTabs(); return t[0]?.id||'bulletin'; }

function updateHeader() {
  document.getElementById('header-name').textContent=currentUser.name||currentUser.username;
  const meta=document.getElementById('header-meta');
  if(meta){const d=new Date();const date=d.toLocaleDateString('ja-JP',{month:'long',day:'numeric',weekday:'short'});const cls=currentUser.grade?formatClassLabel(currentUser.grade,currentUser.class_num):'';meta.textContent=date+(cls?' ・ '+cls:'');}
  updateHeaderUnread();
}
function updateHeaderUnread(){
  const el=document.getElementById('header-unread');if(!el)return;
  const n=parseInt((document.getElementById('notif-badge')||{}).textContent)||0;
  const m=parseInt((document.getElementById('msg-badge')||{}).textContent)||0;
  const total=n+m;
  el.textContent=total>0?'未読 '+total+'件':'未読なし';
  el.classList.toggle('has-unread',total>0);
}

async function checkPushSetting() {
  if(!('serviceWorker' in navigator))return;
  // iPad/iPhoneのSafariタブではNotification自体が無い（ホーム画面追加が必須）。
  // その場合は設定画面の案内で伝えるので、ここでは何もしない。
  if(!('Notification' in window)||!('PushManager' in window))return;
  if(Notification.permission==='denied')return;
  let settings=null;
  try{const r=await api('/api/admin/notifications/settings');settings=r.settings||null;}catch{}
  if(Notification.permission==='granted'){
    // 許可済みでも、購読の失効・鍵変更・サーバー側掃除で登録が消えていることがある。
    // 自分でオフにした人（push_enabled=0）以外は、開くたびに登録を確かめて直す。
    if(settings&&!settings.push_enabled)return;
    ensurePushSubscription().catch(()=>{});
    return;
  }
  if(localStorage.getItem('push_dismissed'))return;
  setTimeout(showPushPrompt,1500);
}

function pushKeyMatches(sub,publicKey){
  try{
    const cur=sub&&sub.options&&sub.options.applicationServerKey;
    if(!cur)return false;
    const want=urlBase64ToUint8Array(publicKey);
    const have=new Uint8Array(cur);
    if(have.length!==want.length)return false;
    for(let i=0;i<want.length;i++)if(have[i]!==want[i])return false;
    return true;
  }catch{return false;}
}

// この端末の購読を現在のVAPID鍵で作り直し、サーバーへ登録する。
// 戻り値: {sub, devices} / 失敗時は例外
async function ensurePushSubscription(){
  const reg=await navigator.serviceWorker.ready;
  const vapidRes=await api('/api/notifications/vapid-key');
  if(!vapidRes.publicKey)throw new Error('通知設定が完了していません。運営管理者に連絡してください');
  let sub=await reg.pushManager.getSubscription().catch(()=>null);
  let oldEndpoint='';
  if(sub&&!pushKeyMatches(sub,vapidRes.publicKey)){
    // 鍵が変わった購読は二度と届かないので作り直す
    oldEndpoint=sub.endpoint;
    try{await sub.unsubscribe();}catch{}
    sub=null;
  }
  if(!sub){
    sub=await reg.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:urlBase64ToUint8Array(vapidRes.publicKey)});
  }
  const body={push_enabled:true,push_subscription:JSON.stringify(sub)};
  if(oldEndpoint&&oldEndpoint!==sub.endpoint)body.old_endpoint=oldEndpoint;
  const r=await api('/api/admin/notifications/settings',{method:'PUT',body});
  return {sub:sub,devices:(r&&r.devices)||1};
}

function closePushBanner(){const b=document.getElementById('push-banner');if(b)b.remove();}
function showPushPrompt(){
  if(document.getElementById('push-banner'))return;
  if(localStorage.getItem('push_dismissed'))return;
  const banner=document.createElement('div');
  banner.id='push-banner';
  banner.setAttribute('role','region');banner.setAttribute('aria-label','プッシュ通知のお知らせ');
  banner.style.cssText='position:fixed;left:12px;right:12px;bottom:calc(76px + env(safe-area-inset-bottom));z-index:45;background:#1e3a5f;color:#fff;border-radius:14px;padding:12px 14px;display:flex;align-items:center;gap:10px;box-shadow:0 10px 28px rgba(0,0,0,.28);max-width:560px;margin:0 auto';
  banner.innerHTML='<i class="fas fa-bell" style="font-size:20px;flex:none"></i><p style="flex:1;font-size:14px;line-height:1.45;margin:0">お知らせやメッセージをすぐに受け取れます。通知をオンにしますか？</p><button id="push-banner-enable" style="flex:none;background:#fff;color:#1e3a5f;border:none;border-radius:999px;padding:8px 14px;font-weight:700;font-size:14px;cursor:pointer">オンにする</button><button id="push-banner-close" aria-label="閉じる" style="flex:none;background:transparent;color:#fff;border:none;font-size:18px;cursor:pointer;padding:6px"><i class="fas fa-times"></i></button>';
  document.body.appendChild(banner);
  document.getElementById('push-banner-enable').onclick=function(){closePushBanner();requestPushPermission();};
  document.getElementById('push-banner-close').onclick=function(){localStorage.setItem('push_dismissed','1');closePushBanner();};
}

function urlBase64ToUint8Array(s){const p='='.repeat((4-s.length%4)%4);const b64=(s+p).replace(/-/g,'+').replace(/_/g,'/');const raw=atob(b64);const arr=new Uint8Array(raw.length);for(let i=0;i<raw.length;i++)arr[i]=raw.charCodeAt(i);return arr;}
function requestPushPermission(){
  if(!('PushManager' in window)||!('Notification' in window)){closePushBanner();showPushUnsupported();return;}
  Notification.requestPermission().then(async function(perm){
    if(perm!=='granted'){closeModal();toast('通知がオフになりました。設定から変更できます','info');return;}
    try{
      await ensurePushSubscription();
      localStorage.removeItem('push_dismissed');
      closeModal();toast('通知をオンにしました','success');
      if(document.getElementById('notif-settings-content'))loadNotifSettings();
    }catch(e){
      closeModal();toast('通知の設定に失敗しました: '+japaneseError(e,'もう一度お試しください'),'error');
    }
  }).catch(function(e){
    closeModal();toast('通知の設定に失敗しました: '+japaneseError(e,'もう一度お試しください'),'error');
  });
}
function showPushUnsupported(){
  showModal('プッシュ通知','<div class="text-center space-y-4"><div class="inline-flex items-center justify-center w-16 h-16 rounded-full bg-yellow-100"><i class="fas fa-exclamation-triangle text-yellow-600 text-3xl"></i></div><p class="text-gray-700">このブラウザではプッシュ通知を利用できません。<br><strong>iPadの場合は、Safariの共有ボタンから「ホーム画面に追加」してからお試しください。</strong></p></div>',[{label:'閉じる',className:'border border-gray-300 text-gray-600 px-4 py-2 rounded-xl',action:closeModal}]);
}

function startClock() {
  if(clockTimer) clearInterval(clockTimer);
  function up() { const n=new Date(); document.getElementById('digital-clock').textContent=n.toLocaleTimeString('ja-JP'); }
  up(); clockTimer=setInterval(up,1000);
}

function getVisibleTabs() {
  const roles=currentUser.roles||[currentUser.role];
  const isStaff=roles.some(r=>['admin','sub_admin','teacher'].includes(r));
  const isCaptain=roles.some(r=>['captain','chairman','vice_captain','vice_chairman','student_council'].includes(r));
  return [
    {id:'bulletin',icon:'fa-bullhorn',label:'掲示板',visible:true},
    {id:'notice',icon:'fa-school',label:noticeLabel(),visible:true},
    {id:'committee',icon:'fa-users-cog',label:'委員会',visible:!!(currentUser.committee||isStaff)},
    {id:'club',icon:'fa-running',label:'部活動',visible:!!(currentUser.club||isStaff)},
    {id:'question',icon:'fa-question-circle',label:'質問',visible:true},
    {id:'classgroup',icon:'fa-chalkboard-teacher',label:'クラス',visible:true},
    {id:'messages',icon:'fa-comments',label:'メッセージ',visible:true},
    {id:'captchat',icon:'fa-crown',label:'部長チャット',visible:isCaptain||isStaff},
    {id:'consult',icon:'fa-hands-helping',label:'相談所',visible:true},
    {id:'notifications',icon:'fa-bell',label:'通知',visible:true},
    {id:'settings',icon:'fa-cog',label:'設定',visible:true}
  ].filter(t=>t.visible);
}

function buildNav() {
  // 通知の入口は下部ナビに一本化（ヘッダーのベルと二重表示・バッジID重複を解消）
  document.querySelectorAll('header button[onclick*="notifications"]').forEach(function(b){
    const badge=b.querySelector('[id="notif-badge"]');if(badge)badge.removeAttribute('id');
    b.style.display='none';b.setAttribute('aria-hidden','true');b.tabIndex=-1;
  });
  const panelList=document.querySelector('#notif-panel #notif-list');if(panelList)panelList.id='notif-panel-list';
  const tabs=getVisibleTabs();
  const nav=document.getElementById('nav-tabs'); nav.innerHTML='';
  nav.setAttribute('aria-label','画面切り替え（横にスクロールできます）');
  const NAV_GROUPS={bulletin:'お知らせ',question:'話し合い',notifications:'その他'};
  tabs.forEach(tab=>{
    if(NAV_GROUPS[tab.id]){const h=document.createElement('div');h.className='nav-group-heading';h.textContent=NAV_GROUPS[tab.id];nav.appendChild(h);}
    const btn=document.createElement('button'); btn.className='nav-btn'; btn.id='nav-'+tab.id;
    btn.setAttribute('aria-label',tab.label);
    let html='<i class="fas '+tab.icon+'"></i><span>'+tab.label+'</span>';
    if(tab.id==='messages')html='<div class="relative inline-flex"><i class="fas '+tab.icon+'"></i><span id="msg-badge" class="absolute -top-2 -right-3 bg-red-500 text-white text-[10px] min-w-[18px] h-[18px] rounded-full flex items-center justify-center px-1 hidden"></span></div><span>'+tab.label+'</span>';
    if(tab.id==='notifications')html='<div class="relative inline-flex"><i class="fas '+tab.icon+'"></i><span id="notif-badge" class="absolute -top-2 -right-3 bg-red-500 text-white text-[10px] min-w-[18px] h-[18px] rounded-full flex items-center justify-center px-1 hidden"></span></div><span>'+tab.label+'</span>';
    btn.innerHTML=html;
    btn.onclick=()=>navigateTo(tab.id); nav.appendChild(btn);
  });
}

function parseHashRoute(){const raw=(location.hash||'').replace(/^#\/?/,'');const parts=raw.split('/');return{tab:parts[0]||'',sub:parts.length>1?decodeURIComponent(parts.slice(1).join('/')):''};}
function setSubHash(sub){window._currentSub=sub||'';if(!currentTab)return;const h='#/'+currentTab+(sub?'/'+encodeURIComponent(sub):'');if(location.hash!==h)history.replaceState(null,'',h);}
function navigateTo(tabId,opts) {
  opts=opts||{};
  if(!currentUser)return;
  if(!getVisibleTabs().some(t=>t.id===tabId))tabId=getDefaultTab();
  const changed=currentTab!==tabId;
  currentTab=tabId;currentThreadId=null;
  _pendingListUpdates={};_listHtmlCache={};_listIdCache={};
  const pill=document.getElementById('new-items-pill');if(pill)pill.remove();
  document.querySelectorAll('.nav-btn').forEach(b=>b.classList.remove('active'));
  const btn=document.getElementById('nav-'+tabId);
  if(btn){btn.classList.add('active');btn.scrollIntoView({block:'nearest',inline:'nearest'});}
  const sub=opts.sub||'';window._currentSub=sub;
  if(!opts.fromHash){
    const h='#/'+tabId+(sub?'/'+encodeURIComponent(sub):'');
    if(location.hash!==h){if(opts.replace)history.replaceState(null,'',h);else location.hash=h.slice(1);}
  }
  renderTab(tabId,sub);
  const sc=document.getElementById('tab-content');if(sc)sc.scrollTop=0;
}
window.addEventListener('hashchange',function(){
  if(!currentUser)return;
  const route=parseHashRoute();
  if(route.tab===currentTab&&(route.sub||'')===(window._currentSub||''))return;
  if(route.tab&&getVisibleTabs().some(t=>t.id===route.tab))navigateTo(route.tab,{fromHash:true,sub:route.sub});
});

function renderTab(tabId,sub) {
  if(sub===undefined){const route=parseHashRoute();sub=route.tab===tabId?route.sub:'';}
  const content=document.getElementById('tab-content'); content.innerHTML='';
  const fns={
    bulletin:renderBulletin, notice:renderNotice, committee:renderCommittee,
    club:renderClub, question:renderQuestion, classgroup:renderClassGroup,
    messages:renderMessages, captchat:renderCaptChat,
    consult:renderConsult, settings:renderSettings,
    notifications:renderNotifications
  };
  if(fns[tabId]) fns[tabId](content,sub);
  else content.innerHTML='<div class="empty-state"><i class="fas fa-construction"></i><p>準備中</p></div>';
}

let _extraTimers=[];
function clearTimers() { if(_earthquakeTimer){clearInterval(_earthquakeTimer);_earthquakeTimer=null;}[reloadTimer,notifCheckTimer,clockTimer].forEach(t=>{if(t) clearInterval(t);});_extraTimers.forEach(t=>clearInterval(t));_extraTimers=[]; }
let _earthquakeTimer=null;let _lastEqId='';let _currentEq=null;let _eqHideTimers=[];let _eqDismissed=null;
function scaleLabel(s){if(!s||s<=0)return'';var m={'10':'1','20':'2','30':'3','40':'4','45':'5弱','50':'5強','55':'6弱','60':'6強','70':'7'};return m[s]||'';}
// 地震時刻を日本時間で表示する。ISO（Z/オフセット付き）は変換し、
// タイムゾーンなし文字列（P2PQuake/Wolfx等）は日本時間として扱う。
function _eqTimeMs(t){if(!t)return NaN;var str=String(t).trim();if(/(Z|[+-]\d{2}:?\d{2})$/i.test(str))return new Date(str).getTime();var m=str.match(/(\d{4})[\/-](\d{1,2})[\/-](\d{1,2})[ T](\d{1,2}):(\d{2})(?::(\d{2}))?/);if(m)return Date.UTC(+m[1],+m[2]-1,+m[3],+m[4]-9,+m[5],+(m[6]||0));return new Date(str.replace(/\//g,'-')).getTime();}
function _eqTimeLabel(t){var ms=_eqTimeMs(t);if(isNaN(ms))return '';try{return new Intl.DateTimeFormat('ja-JP',{timeZone:'Asia/Tokyo',hour:'2-digit',minute:'2-digit',hour12:false}).format(new Date(ms));}catch(e){var d=new Date(ms+9*3600000);return String(d.getUTCHours()).padStart(2,'0')+':'+String(d.getUTCMinutes()).padStart(2,'0');}}
function _hideEqBars(){_eqHideTimers.forEach(clearTimeout);_eqHideTimers=[];var bar=document.getElementById('earthquake-bar');if(bar)bar.classList.add('hidden');var tvBar=document.getElementById('tv-eq-bar');if(tvBar){tvBar.classList.add('hidden');tvBar.style.display='none';}}
// 閉じる・既読。テスト表示はそのまま閉じて再表示しない。
// 実警報は既読として閉じられるが、深刻な警報が続いている場合は5分後に再表示し、
// 新しい地震・更新（別ID）が来たら常に出す。
function closeEqBar(){if(_currentEq)_eqDismissed={id:_currentEq.id,at:Date.now(),isTest:!!_currentEq.isTest};_hideEqBars();}
function _eqDismissedActive(eq){if(!_eqDismissed||_eqDismissed.id!==eq.id)return false;if(_eqDismissed.isTest||eq.isTest)return true;if(eq.serious||eq.isEew)return Date.now()-_eqDismissed.at<5*60*1000;return true;}
function _showEqBar(eq){_currentEq=eq;if(_eqDismissedActive(eq)){_hideEqBars();return;}var icon=eq.isEew?'<i class="fas fa-bolt mr-1"></i>':'<i class="fas fa-wave-square mr-1"></i>';var loc=eq.location||'不明';var mag=eq.magnitude!=null?' M'+esc(eq.magnitude):'';var dep=eq.depth||'';var sc=eq.scaleLabel?' 震度'+esc(eq.scaleLabel):'';var tm='';var lbl=_eqTimeLabel(eq.time);if(lbl)tm=' <span style="opacity:0.6;font-size:0.75em">'+lbl+'</span>';var html=icon+'<strong>'+esc(eq.type)+'</strong>'+tm+' '+esc(loc)+mag+(dep?' '+esc(dep):'');var iruma='';if(eq.irumaScale&&eq.irumaScale>0){var ilbl=eq.irumaScaleLabel||scaleLabel(String(eq.irumaScale));iruma=' <span style="opacity:0.7">|</span> 入間市: 震度'+esc(ilbl)+(eq.isEew?'予想':'');}var tsunami='';if(eq.tsunamiText)tsunami=' <span style="opacity:0.6;font-size:0.85em">('+esc(eq.tsunamiText)+')</span>';html+=sc+iruma+tsunami;var serious=eq.serious||eq.isEew;var hideDelay;if(eq.isTest&&eq.expiresAt){hideDelay=Math.max(1000,eq.expiresAt-Date.now());}else{var totalDuration=600000;hideDelay=totalDuration;var t=_eqTimeMs(eq.time);if(!isNaN(t))hideDelay=Math.max(10000,totalDuration-(Date.now()-t));}_eqHideTimers.forEach(clearTimeout);_eqHideTimers=[];
// メインバー
var bar=document.getElementById('earthquake-bar');var txt=document.getElementById('earthquake-text');if(bar&&txt){bar.classList.remove('hidden');txt.innerHTML=html;bar.className=serious?'bg-red-600 text-white text-sm py-2 px-3 flex items-center gap-3 overflow-hidden animate-pulse':'bg-orange-500 text-white text-sm py-2 px-3 flex items-center gap-3 overflow-hidden';_eqHideTimers.push(setTimeout(_hideEqBars,hideDelay));}
// TV表示用バー（閉じるボタン付き）
var tvBar=document.getElementById('tv-eq-bar');var tvTxt=document.getElementById('tv-eq-text');if(tvBar&&tvTxt){tvBar.classList.remove('hidden');tvTxt.innerHTML=html;tvBar.style.background=serious?'#dc2626':'#f97316';tvBar.style.display='flex';if(!document.getElementById('tv-eq-close')){var btn=document.createElement('button');btn.id='tv-eq-close';btn.textContent='✕';btn.setAttribute('aria-label','地震表示を閉じる');btn.style.cssText='flex:none;margin-left:auto;background:rgba(255,255,255,.2);border:none;color:#fff;border-radius:8px;min-width:44px;height:44px;font-size:18px;cursor:pointer';btn.onclick=closeEqBar;tvBar.appendChild(btn);}}}
function fetchEarthquakeInfo(){api('/api/earthquake/current' + schoolQuery()).then(function(r){var eq=r.eq;if(!eq||!eq.id){_currentEq=null;_hideEqBars();return;}if(eq.id===_lastEqId&&!eq.isNew){_currentEq=eq;var bar=document.getElementById('earthquake-bar');var tvBar=document.getElementById('tv-eq-bar');var visible=(bar&&!bar.classList.contains('hidden'))||(tvBar&&!tvBar.classList.contains('hidden'));if(!visible&&!_eqDismissedActive(eq))_showEqBar(eq);return;}_lastEqId=eq.id;_showEqBar(eq);}).catch(function(){});if(!_earthquakeTimer)_earthquakeTimer=setInterval(function(){if(!document.hidden)fetchEarthquakeInfo();},60000);}
function testEarthquake(type){
  var label=type==='eew'?'緊急地震速報テスト':'地震情報テスト';
  showModal(label,'<p class="text-sm text-gray-600">地震テストを表示します。全員の画面にテスト表示が出ます（3分で自動で消え、✕でも閉じられます）。よろしいですか？</p>',[
    {label:'キャンセル',className:'px-4 py-2 rounded-xl font-semibold border border-gray-300 text-gray-600',action:function(){closeModal();}},
    {label:'テストを表示',className:'px-4 py-2 rounded-xl font-semibold bg-red-600 text-white',action:async function(){
      var body={};if(type==='eew')body.type='eew';
      try{
        var r=await api('/api/earthquake/test',{method:'POST',body:body});
        closeModal();
        var eq=r&&r.eq;
        if(!eq){toast('テスト表示を作成できませんでした','error');return;}
        _lastEqId=eq.id;eq.serious=true;eq.isEew=type==='eew';_showEqBar(eq);
        toast('地震テスト表示中（3分で自動で消えます）','info');
      }catch(e){closeModal();toast(japaneseError(e,'テスト失敗'),'error');}
    }}
  ]);
}
function loadInfoBar() { fetchWBGT(); fetchDisasterInfo(); fetchEarthquakeInfo(); }
function updateInfoBar() {}
function startTimers() {
  // クラス全員が同じ秒にアクセスしないよう端末ごとに少しずらす
  const jitter=Math.floor(Math.random()*10000);
  if(notifCheckTimer)clearInterval(notifCheckTimer);
  notifCheckTimer=setInterval(()=>{if(!document.hidden)fetchUnreadCount();},60000+jitter);
  if(reloadTimer)clearInterval(reloadTimer);
  reloadTimer=setInterval(()=>{softRefreshCurrentTab();},90000+jitter);
  _extraTimers.forEach(t=>clearInterval(t));_extraTimers=[];
  _extraTimers.push(setInterval(()=>{if(!document.hidden)fetchDisasterInfo();},120000+jitter));
  _extraTimers.push(setInterval(()=>{if(!document.hidden)fetchWBGT();},600000+jitter));
  _extraTimers.push(setInterval(()=>{if(!document.hidden)fetch('/api/auth/me',{credentials:'include'}).catch(()=>{});},600000+jitter));
}

// === Committee ===
function orderedWithMine(list,mine){
  if(mine&&list.includes(mine))return [mine].concat(list.filter(x=>x!==mine));
  return list.slice();
}
function scrollActiveHTab(containerId){
  setTimeout(function(){const a=document.querySelector('#'+containerId+' .h-scroll-tab.active');if(a)a.scrollIntoView({block:'nearest',inline:'center'});updateScrollHints();},0);
}
function updateScrollHints(){
  document.querySelectorAll('.h-scroll-tabs').forEach(function(el){
    const overflow=el.scrollWidth>el.clientWidth+4;
    el.classList.toggle('is-overflow',overflow);
    const scope=el.closest('.bg-white')||document;
    scope.querySelectorAll('.scroll-hint').forEach(function(h){h.hidden=!overflow;});
  });
}
window.addEventListener('resize',function(){updateScrollHints();});
function postPermissionNote(who){
  return '<p class="post-permission-note"><i class="fas fa-lock mr-1"></i>この画面は'+who+'だけ投稿できます。あなたは見るだけです。</p>';
}
function renderCommittee(container,sub) {markNotifTypeRead('committee');
  window._peActive=null;
  const roles=currentUser.roles||[currentUser.role];
  const isStaff=roles.some(r=>['admin','sub_admin','teacher'].includes(r));
  const myCommittee=currentUser.committee;
  const peEnabled=!currentSchool.features||currentSchool.features.pe_checklist!==false;
  const isPE=peEnabled&&(isStaff||myCommittee==='体育委員会');
  const initialPE=isPE&&sub==='pe_checklist';
  const initialTarget=isStaff?(COMMITTEES.includes(sub)?sub:orderedWithMine(COMMITTEES,myCommittee)[0]):myCommittee;
  let tabs='';
  if(isStaff) tabs=orderedWithMine(COMMITTEES,myCommittee).map((c)=>'<button class="h-scroll-tab'+(c===initialTarget&&!initialPE?' active':'')+(c===myCommittee?' is-mine':'')+'" onclick="switchGroupTab(\'committee\',"+jsArg(c)+",this)">'+esc(c)+(c===myCommittee?'（自分）':'')+'</button>').join('');
  else if(myCommittee) {
    tabs='<button class="h-scroll-tab'+(initialPE?'':' active')+' is-mine" onclick="switchGroupTab(\'committee\',"+jsArg(myCommittee)+",this)">'+esc(myCommittee)+'（自分）</button>';
  }
  if(isPE) tabs+='<button class="h-scroll-tab'+(initialPE||!tabs?' active':'')+'" onclick="switchGroupTab(\'pe_checklist\',\'\',this)"><i class="fas fa-clipboard-list mr-1"></i>用具確認</button>';
  const canPost=isStaff||roles.some(r=>['chairman','vice_chairman','student_council'].includes(r));
  container.innerHTML='<div class="bg-white border-b"><div class="px-4 py-3 flex items-center justify-between"><h2 class="font-bold text-gray-800 flex items-center gap-2"><i class="fas fa-users-cog text-green-700"></i>委員会</h2>'+(canPost?'<button onclick="openPostModal(\'committee\',window.currentCommitteeTarget)" class="'+POST_BTN_CLASS+'"><i class="fas fa-plus mr-1"></i>投稿</button>':'')+'</div><p class="screen-desc">委員会ごとの連絡です。<span class="scroll-hint" hidden><span class="scroll-hint" hidden>タブは横にスクロールできます。</span></span></p>'+(canPost?'':postPermissionNote('委員長・副委員長・生徒会・先生'))+'<div class="h-scroll-tabs" id="committee-tabs">'+tabs+'</div></div><div class="p-3" id="committee-list">'+loadingHTML('委員会の投稿を読み込み中…')+'</div>';
  window.currentCommitteeTarget=initialTarget;
  scrollActiveHTab('committee-tabs');
  if(initialPE) renderPEChecklist(document.getElementById('committee-list'));
  else if(window.currentCommitteeTarget) loadPosts('committee',window.currentCommitteeTarget,'committee-list');
  else document.getElementById('committee-list').innerHTML=emptyHTML('fa-users-cog','所属する委員会が設定されていません','設定画面で所属を確認してください。');
}

function switchGroupTab(type,target,btn) {
  document.querySelectorAll('#committee-tabs .h-scroll-tab, #club-tabs .h-scroll-tab').forEach(b=>b.classList.remove('active'));
  btn.classList.add('active');
  setSubHash(type==='pe_checklist'?'pe_checklist':target);
  if(type==='pe_checklist'){renderPEChecklist(document.getElementById('committee-list'));return;}
  window._peActive=null;
  if(type==='committee'){window.currentCommitteeTarget=target;delete _listHtmlCache['committee-list'];delete _listIdCache['committee-list'];document.getElementById('committee-list').innerHTML=loadingHTML('読み込み中…');loadPosts('committee',target,'committee-list');}
  else if(type==='club'){window.currentClubTarget=target;delete _listHtmlCache['club-list'];delete _listIdCache['club-list'];document.getElementById('club-list').innerHTML=loadingHTML('読み込み中…');loadPosts('club',target,'club-list');}
}

// === Club ===
function renderClub(container,sub) {markNotifTypeRead('club');
  const roles=currentUser.roles||[currentUser.role];
  const isStaff=roles.some(r=>['admin','sub_admin','teacher'].includes(r));
  const myClub=currentUser.club;
  const initialTarget=isStaff?(CLUBS.includes(sub)?sub:orderedWithMine(CLUBS,myClub)[0]):myClub;
  let tabs='';
  if(isStaff) tabs=orderedWithMine(CLUBS,myClub).map((c)=>'<button class="h-scroll-tab'+(c===initialTarget?' active':'')+(c===myClub?' is-mine':'')+'" onclick="switchGroupTab(\'club\',"+jsArg(c)+",this)">'+esc(c)+(c===myClub?'（自分）':'')+'</button>').join('');
  else if(myClub) tabs='<button class="h-scroll-tab active is-mine">'+esc(myClub)+'（自分）</button>';
  const canPost=isStaff||roles.some(r=>['captain','vice_captain','student_council'].includes(r));
  container.innerHTML='<div class="bg-white border-b"><div class="px-4 py-3 flex items-center justify-between"><h2 class="font-bold text-gray-800 flex items-center gap-2"><i class="fas fa-running text-green-700"></i>部活動</h2>'+(canPost?'<button onclick="openPostModal(\'club\',window.currentClubTarget)" class="'+POST_BTN_CLASS+'"><i class="fas fa-plus mr-1"></i>投稿</button>':'')+'</div><p class="screen-desc">部活動ごとの連絡です。<span class="scroll-hint" hidden><span class="scroll-hint" hidden>タブは横にスクロールできます。</span></span></p>'+(canPost?'':postPermissionNote('部長・副部長・生徒会・先生'))+'<div class="h-scroll-tabs" id="club-tabs">'+tabs+'</div></div><div class="p-3" id="club-list">'+loadingHTML('部活動の投稿を読み込み中…')+'</div>';
  window.currentClubTarget=initialTarget;
  scrollActiveHTab('club-tabs');
  if(window.currentClubTarget) loadPosts('club',window.currentClubTarget,'club-list');
  else document.getElementById('club-list').innerHTML=emptyHTML('fa-running','所属する部活動が設定されていません','設定画面で所属を確認してください。');
}

// === Posts ===
function canPostToCategory(category){
  const roles=currentUser.roles||[currentUser.role];
  const isStaff=roles.some(r=>['admin','sub_admin','teacher'].includes(r));
  if(category==='bulletin')return false; // 掲示板は運営管理者だけが投稿（学校側は見るだけ）
  if(category==='school_notice'||category==='lost_item')return isStaff;
  if(category==='class')return isStaff||!!(currentUser.grade&&currentUser.class_num);
  if(category==='committee')return isStaff||roles.some(r=>['chairman','vice_chairman','student_council'].includes(r));
  if(category==='club')return isStaff||roles.some(r=>['captain','vice_captain','student_council'].includes(r));
  return false;
}
async function loadPosts(category,target,containerId,opts) {
  opts=opts||{};
  const c=document.getElementById(containerId); if(!c) return;
  if(!opts.soft&&!c.querySelector('.post-card'))c.innerHTML=loadingHTML('投稿を読み込み中…');
  try {
    let r;
    if(category==='class'&&target){
      const keys=expandClassKeys(String(target).split(',').filter(Boolean));
      const results=await Promise.all(keys.map(k=>api('/api/posts?category=class&target='+encodeURIComponent(k))));
      const seen=new Set();const merged=[];
      results.forEach(res=>(res.posts||[]).forEach(post=>{if(!seen.has(post.id)){seen.add(post.id);merged.push(post);}}));
      merged.sort((a,b)=>String(b.created_at).localeCompare(String(a.created_at)));
      r={posts:merged};
    }else{
      let url='/api/posts?category='+category;
      if(target) url+='&target='+encodeURIComponent(target);
      r=await api(url);
    }
    if(window._peActive) return;
    if(!document.getElementById(containerId))return;
    let html;
    if(!r.posts||!r.posts.length){
      const labels={bulletin:'掲示板',school_notice:noticeLabel(),lost_item:'忘れ物',committee:'委員会',club:'部活動',class:'クラス'};
      const emptyDesc=category==='bulletin'?'運営管理者からのお知らせが出ると、ここに自動で表示されます。':canPostToCategory(category)?'右上の「投稿」ボタンから最初の投稿ができます。新しい投稿は自動で表示されます。':'先生や担当者からの連絡が届くと、ここに自動で表示されます。';
      html=emptyHTML('fa-inbox',(labels[category]||'')+'の投稿はまだありません',emptyDesc,'');
    }else{
      html=r.posts.map(p=>renderPostCard(p)).join('');
    }
    applyListUpdate(c,html,{force:!opts.soft,newLabel:'新しい投稿があります'});
  } catch(e) {
    if(window._peActive) return;
    showListError(c,e,function(){loadPosts(category,target,containerId);},opts);
  }
}

function renderPostCard(post) {
  const rl=esc(ROLE_LABELS[post.author_role]||'');
  const es=post.expires_at?'<span class="text-xs text-gray-400 ml-2"><i class="fas fa-clock"></i> '+formatDate(post.expires_at)+'</span>':'';
  const fh=renderFilePreview(post.file_url,post.file_type);
  const ib=post.is_important?'<span class="badge badge-admin mr-1"><i class="fas fa-star mr-1"></i>重要</span>':'';
  const isBulletin=post.category==='bulletin';
  const re=isBulletin?'':(post.reactions||[]).filter(r=>EMOJIS.includes(r.emoji)).map(r=>'<button class="reaction-btn" onclick="reactToPost('+post.id+',\''+r.emoji+'\',this)">'+esc(r.emoji)+' <span>'+(parseInt(r.count)||0)+'</span></button>').join('');
  const ar=isBulletin?'':'<button class="reaction-btn" onclick="showEmojiPicker('+post.id+',\'post\',this)"><i class="fas fa-smile-beam"></i></button>';
  const del=!isBulletin&&canDeletePost(post)?'<button onclick="deletePost('+post.id+')" class="text-red-400 hover:text-red-600 text-sm"><i class="fas fa-trash"></i></button>':'';
  const claimBtn=post.category==='lost_item'?'<button class="claim-btn'+(post.is_claimed?' claimed':'')+'" onclick="claimLostItem('+post.id+',this)"><i class="fas '+(post.is_claimed?'fa-check-circle':'fa-hand-paper')+' mr-1"></i>'+(post.is_claimed?'申請済み':'私のです')+'</button>'+(post.claim_count>0?'<span class="text-xs text-gray-400">'+post.claim_count+'人申請中</span>':'<span class="text-xs text-gray-400">まだ申請なし</span>')+(currentUser&&(currentUser.id===post.author_id||(currentUser.roles||[]).includes('admin'))?'<button onclick="showClaimants('+post.id+')" class="text-xs text-blue-600 hover:underline ml-2">確認</button>':'')+'</div>':'';
  return '<div class="post-card slide-in" data-new-id="post-'+post.id+'" id="post-'+post.id+'"><div class="flex items-start justify-between mb-2"><div>'+ib+'<span class="badge badge-'+esc(post.author_role||'')+' mr-2">'+rl+'</span><span class="font-semibold text-gray-800">'+esc(post.author_name||'不明')+'</span>'+es+'</div><div class="flex gap-2 items-center"><span class="text-xs text-gray-400">'+formatRelative(post.created_at)+'</span>'+del+'</div></div>'+(post.title?'<h3 class="font-bold text-gray-800 mb-1">'+esc(post.title)+'</h3>':'')+'<p class="text-gray-700 text-sm whitespace-pre-wrap">'+esc(post.content)+'</p>'+fh+'<div class="flex flex-wrap gap-2 mt-3 items-center">'+re+ar+'</div><div class="flex items-center gap-2 mt-2">'+claimBtn+'</div>'+(post.read_count!=null?'<div class="text-xs text-gray-400 mt-1"><i class="fas fa-eye mr-1"></i>既読 '+post.read_count+'人</div>':'')+'</div>';
}
function claimLostItem(id,btn){api('/api/posts/'+id+'/claim',{method:'POST'}).then(r=>{if(r.action==='claimed'){btn.classList.add('claimed');btn.innerHTML='<i class="fas fa-check-circle mr-1"></i>申請済み';}else{btn.classList.remove('claimed');btn.innerHTML='<i class="fas fa-hand-paper mr-1"></i>私のです';}}).catch(e=>toast(japaneseError(e,'エラー'),'error'));}
function showClaimants(id){api('/api/posts/'+id+'/claims').then(r=>{const h=r.claims.length?r.claims.map(c=>'<div class="flex items-center justify-between py-2 border-b"><div><span class="font-semibold text-sm">'+esc(c.name)+'</span><span class="text-xs text-gray-500 ml-2">'+(c.grade?formatClassLabel(c.grade,c.class_num)+' '+c.number+'番':'')+'</span></div><span class="text-xs text-gray-400">'+formatRelative(c.created_at)+'</span></div>').join(''):'<p class="text-gray-500 text-sm">申請者はいません</p>';showModal('申請者一覧',h,[{label:'閉じる',className:'border border-gray-300 text-gray-600 px-4 py-2 rounded-xl',action:closeModal}]);}).catch(()=>toast('読み込めませんでした','error'));}

function canDeletePost(post) {
  if(!currentUser) return false;
  if((currentUser.roles||[currentUser.role]).some(r=>['admin','sub_admin','teacher'].includes(r))) return true;
  return post.author_id===currentUser.id;
}

async function deletePost(id) {
  if(!confirm('削除しますか？')) return;
  try{await api('/api/posts/'+id,{method:'DELETE'});const el=document.getElementById('post-'+id);if(el)el.remove();toast('削除しました','success');}catch(e){toast('削除失敗','error');}
}

async function reactToPost(postId,emoji,btn) {
  try{
    const r=await api('/api/posts/'+postId+'/react',{method:'POST',body:{emoji}});
    const s=btn.querySelector('span');const c=parseInt(s?.textContent||'0');
    if(r.action==='added'){btn.classList.add('reacted');if(s)s.textContent=c+1;}
    else{btn.classList.remove('reacted');if(s)s.textContent=Math.max(0,c-1);}
  }catch{}
}

function showEmojiPicker(targetId,type,btn) {
  const ex=document.querySelector('.emoji-picker');if(ex)ex.remove();
  const pk=document.createElement('div');pk.className='emoji-picker fixed z-50 bg-white rounded-xl shadow-2xl border p-2 flex gap-2';
  const rect=btn.getBoundingClientRect();pk.style.top=(rect.bottom+4)+'px';pk.style.left=rect.left+'px';
  EMOJIS.forEach(e=>{const b=document.createElement('button');b.textContent=e;b.className='text-2xl hover:scale-125 transition';b.onclick=()=>{pk.remove();if(type==='post')reactToPost(targetId,e,{querySelector:()=>null,classList:{add:()=>{},remove:()=>{}}});};pk.appendChild(b);});
  document.body.appendChild(pk);setTimeout(()=>document.addEventListener('click',()=>pk.remove(),{once:true}),100);
}

function openPostModal(category,target) {
  const today=new Date().toISOString().split('T')[0];
  const maxDate=new Date(Date.now()+60*24*60*60*1000).toISOString().split('T')[0];
  showModal('投稿作成','<div class="space-y-4"><div><label class="form-label">タイトル（任意）</label><input id="post-title" type="text" class="form-input"></div><div><label class="form-label">内容 *</label><textarea id="post-content" class="form-input" rows="5" placeholder="内容を入力..."></textarea></div><div><label class="form-label">消去日（1日後〜最大2ヶ月）</label><input id="post-expires" type="date" class="form-input" min="'+today+'" max="'+maxDate+'"></div><div><label class="form-label">ファイル添付</label><input type="file" id="post-file-input" class="form-input" accept="image/*,.heic,.heif,.pdf" onchange="handleFileSelect(event)"><p class="form-help">画像は送るときに自動で軽くなります（iPhoneの写真もOK）。PDFは10MBまでです。</p><div id="post-file-preview" class="hidden mt-2 p-2 bg-gray-50 rounded-lg flex items-center gap-2"><i class="fas fa-file text-blue-500"></i><span id="post-file-name" class="text-sm flex-1"></span><button onclick="clearFileSelect()" class="text-red-400 text-sm"><i class="fas fa-times"></i></button></div></div></div>',[
    {label:'キャンセル',className:'border border-gray-300 text-gray-600 px-4 py-2 rounded-xl',action:closeModal},
    {label:'投稿する',className:'bg-blue-600 text-white px-6 py-2 rounded-xl font-semibold',action:()=>submitPost(category,target)}
  ]);
  window._pendingFile=null;
}


// 画像は送る前に端末側で軽くする（長辺1920px・JPEG）。
// 一度落とした画質は受け取る側で元には戻せないが、画面で見る分にはほぼ分からない。
// GIF（アニメーション）とPDFはそのまま送る。iPhoneのHEICもJPEGに変換して送る。
async function prepareUploadFile(f){
  const isHeic=/heic|heif/i.test(f.type)||/\.(heic|heif)$/i.test(f.name);
  const isImage=isHeic||(f.type||'').startsWith('image/')||/\.(jpe?g|png|gif|webp|bmp|avif|tiff?)$/i.test(f.name);
  if(!isImage||f.type==='image/gif'){
    if(f.size>10*1024*1024)throw new Error('ファイルが大きすぎます（10MBまで）。PDFは圧縮できないので、小さいファイルにしてください');
    return f;
  }
  if(!isHeic&&f.size<=1500*1024&&['image/jpeg','image/png','image/gif','image/webp'].includes(f.type))return f;
  try{
    const bmp=await createImageBitmap(f);
    const scale=Math.min(1,1920/Math.max(bmp.width,bmp.height));
    const canvas=document.createElement('canvas');
    canvas.width=Math.max(1,Math.round(bmp.width*scale));
    canvas.height=Math.max(1,Math.round(bmp.height*scale));
    const ctx=canvas.getContext('2d');
    ctx.fillStyle='#ffffff';ctx.fillRect(0,0,canvas.width,canvas.height);
    ctx.drawImage(bmp,0,0,canvas.width,canvas.height);
    if(bmp.close)bmp.close();
    for(const q of [0.85,0.75,0.65,0.55]){
      const blob=await new Promise(r=>canvas.toBlob(r,'image/jpeg',q));
      if(blob&&(blob.size<=2*1024*1024||q===0.55)){
        if(blob.size<f.size||isHeic)return new File([blob],f.name.replace(/\.[^.]+$/,'')+'.jpg',{type:'image/jpeg'});
        break;
      }
    }
  }catch(e){
    // WindowsのChrome等はHEICを直接読めないので、変換部品を読み込んでJPEGにする
    if(isHeic){
      try{
        if(!window.heic2any)await new Promise((res,rej)=>{const sc=document.createElement('script');sc.src='/static/heic2any.min.js';sc.onload=res;sc.onerror=rej;document.head.appendChild(sc);});
        const out=await window.heic2any({blob:f,toType:'image/jpeg',quality:0.85});
        const blob=Array.isArray(out)?out[0]:out;
        return prepareUploadFile(new File([blob],f.name.replace(/\.[^.]+$/,'')+'.jpg',{type:'image/jpeg'}));
      }catch(e2){throw new Error('この写真の形式（HEIC）を変換できませんでした。iPhoneの設定で「互換性優先」にして撮り直すか、JPEGに変換してから添付してください');}
    }
  }
  if(f.size>10*1024*1024)throw new Error('画像が大きすぎて送れませんでした（10MBまで）');
  return f;
}

function handleFileSelect(e) {
  const f=e.target.files?.[0];if(!f)return;
  window._pendingFile=f;document.getElementById('post-file-preview').classList.remove('hidden');
  document.getElementById('post-file-name').textContent=f.name;
}

function clearFileSelect(){window._pendingFile=null;document.getElementById('post-file-input').value='';document.getElementById('post-file-preview').classList.add('hidden');}

async function submitPost(category,target) {
  const title=document.getElementById('post-title').value.trim();
  const content=document.getElementById('post-content').value.trim();
  if(!content){toast('内容を入力してください','error');return;}
  let fileUrl,fileType;
  if(window._pendingFile){
    try{const fd=new FormData();fd.append('file',await prepareUploadFile(window._pendingFile));const up=await api('/api/upload',{method:'POST',body:fd,noJson:true});fileUrl=up.url;fileType=up.mime_type?.startsWith('image/')?'image':'pdf';}
    catch(e){toast(japaneseError(e,'ファイルのアップロードに失敗しました'),'error');return;}
  }
  const expires=document.getElementById('post-expires').value;
  try{
    await api('/api/posts',{method:'POST',body:{category,target:target||undefined,title:title||undefined,content,file_url:fileUrl,file_type:fileType,expires_at:expires?new Date(expires+'T00:00:00+09:00').toISOString():undefined}});
    closeModal();toast('投稿しました','success');renderTab(currentTab);
  }catch(e){toast(japaneseError(e,'投稿失敗'),'error');}
}

// === Bulletin ===
function renderBulletin(container) {markNotifTypeRead('bulletin');
  container.innerHTML='<div class="bg-white border-b"><div class="px-4 py-3 flex items-center justify-between"><h2 class="font-bold text-gray-800 flex items-center gap-2"><i class="fas fa-bullhorn text-green-700"></i>掲示板</h2></div><div class="guide-card"><i class="fas fa-bullhorn"></i><p><strong>掲示板</strong>は運営管理者からのお知らせです。システム修正などの連絡がここに出ます。学校側は見るだけです。日々の連絡・忘れ物・アンケートは<strong>' + noticeLabel() + '</strong>を見てください。</p></div></div><div class="p-3" id="bulletin-list">'+loadingHTML('掲示板を読み込み中…')+'</div>';
  loadPosts('bulletin','','bulletin-list');
}

// === Notice (学校連絡 + 忘れ物 + アンケート) ===
function renderNotice(container,sub) {markNotifTypeRead('notice');
  const isStaff=(currentUser.roles||[currentUser.role]).some(r=>['admin','sub_admin','teacher'].includes(r));
  const surveyLinkId=SURVEY_ENABLED&&/^survey-(\d+)$/.test(sub||'')?sub.slice(7):null;
  const initial=surveyLinkId?'survey':(['lost_item','survey','survey-closed'].includes(sub)?sub:'school_notice');
  window._noticeTab=initial==='survey-closed'?'survey':initial;
  container.innerHTML='<div class="bg-white border-b"><div class="px-4 py-3 flex items-center justify-between"><h2 class="font-bold text-gray-800 flex items-center gap-2"><i class="fas fa-school text-green-700"></i>' + noticeLabel() + '</h2>'+(isStaff?'<button id="notice-add-btn" onclick="openPostModal(\'school_notice\')" class="'+POST_BTN_CLASS+'"><i class="fas fa-plus mr-1"></i>投稿</button>':'')+'</div><div class="guide-card"><i class="fas fa-school"></i><p><strong>' + noticeLabel() + '</strong>は先生からの日々の連絡・忘れ物・アンケート'+(SURVEY_ENABLED?'':'（近日公開）')+'用です。学校全体への大切なお知らせは<strong>掲示板</strong>にあります。</p></div>'+(isStaff?'':postPermissionNote('先生'))+'<div class="sub-nav"><button class="sub-nav-btn'+(initial==='school_notice'?' active':'')+'" onclick="switchNoticeTab(\'school_notice\',this)"><i class="fas fa-school mr-1"></i>連絡</button><button class="sub-nav-btn'+(initial==='lost_item'?' active':'')+'" onclick="switchNoticeTab(\'lost_item\',this)"><i class="fas fa-box-open mr-1"></i>忘れ物</button><button class="sub-nav-btn'+(initial.startsWith('survey')?' active':'')+'" onclick="switchNoticeTab(\'survey\',this)"><i class="fas fa-poll mr-1"></i>アンケート'+(SURVEY_ENABLED?'':'（近日公開）')+'</button></div></div><div class="p-3" id="notice-content">'+loadingHTML('学校連絡を読み込み中…')+'</div>';
  if(surveyLinkId)setTimeout(()=>openSurveyAnswer(parseInt(surveyLinkId)),350);
  if(initial==='school_notice')loadPosts('school_notice','','notice-content');
  else{const btns=document.querySelectorAll('.sub-nav-btn');switchNoticeTab(window._noticeTab,btns[initial==='lost_item'?1:2]);if(initial==='survey-closed'){const sb=[...document.querySelectorAll('.sub-nav-btn')].find(b=>(b.getAttribute('onclick')||'').includes("switchSurveyTab('closed'"));if(sb)switchSurveyTab('closed',sb,'notice-content');}}
}

function switchNoticeTab(tab,btn) {
  window._noticeTab=tab;
  setSubHash(tab==='school_notice'?'':tab);
  document.querySelectorAll('.sub-nav-btn').forEach(b=>b.classList.remove('active'));btn.classList.add('active');
  const c=document.getElementById('notice-content');if(!c)return;
  delete _listHtmlCache['notice-content'];delete _listIdCache['notice-content'];
  delete _listHtmlCache['survey-list'];delete _listIdCache['survey-list'];
  const isStaff=(currentUser.roles||[currentUser.role]).some(r=>['admin','sub_admin','teacher'].includes(r));
  const addBtn=document.getElementById('notice-add-btn');
  if(tab==='survey') {
    if(addBtn) addBtn.style.display='none';
    if(!SURVEY_ENABLED){c.innerHTML=surveyComingSoonHTML();return;}
    window._surveyStatus='open';
    c.innerHTML=(isStaff?'':'<p class="post-permission-note"><i class="fas fa-lock mr-1"></i>アンケートは先生だけ作成できます。あなたは回答だけできます。</p>')+'<div class="flex gap-2 flex-wrap mb-3">'+(isStaff?'<button onclick="openNewSurveyModal()" class="'+POST_BTN_CLASS+'"><i class="fas fa-plus mr-1"></i>作成</button>':'')+'<button class="sub-nav-btn active" onclick="switchSurveyTab(\'open\',this,\'notice-content\')">回答受付中</button><button class="sub-nav-btn" onclick="switchSurveyTab(\'closed\',this,\'notice-content\')">終了</button></div><div id="survey-list">'+loadingHTML('アンケートを読み込み中…')+'</div>';
    loadSurveys('open','survey-list');
  } else {
    if(addBtn){addBtn.style.display='';addBtn.setAttribute('onclick',"openPostModal('"+tab+"')");}
    c.innerHTML=loadingHTML('読み込み中…');
    loadPosts(tab,'','notice-content');
  }
}

// === Question ===
function renderQuestion(container,sub) {markNotifTypeRead('question');
  const isStaff=(currentUser.roles||[currentUser.role]).some(r=>['admin','sub_admin','teacher'].includes(r));
  const initial=(sub==='sent'||(sub==='history'&&isStaff))?sub:'my';
  window._questionTab=initial;
  container.innerHTML='<div class="bg-white border-b"><div class="px-4 py-3 flex items-center justify-between"><h2 class="font-bold text-gray-800 flex items-center gap-2"><i class="fas fa-question-circle text-green-600"></i>質問</h2><button onclick="openAskModal()" class="'+POST_BTN_CLASS+'"><i class="fas fa-plus mr-1"></i>質問する</button></div><p class="screen-desc">質問は、部長・副部長・委員長・副委員長・生徒会の人に届きます（先生・管理者も確認できます）。あなたの名前も伝わります（匿名ではありません）。返事は「送った質問」で、あなただけが見られます。</p><div class="sub-nav"><button class="sub-nav-btn'+(initial==='my'?' active':'')+'" onclick="switchQuestionTab(\'my\',this)">自分への質問</button><button class="sub-nav-btn'+(initial==='sent'?' active':'')+'" onclick="switchQuestionTab(\'sent\',this)">送った質問</button>'+(isStaff?'<button class="sub-nav-btn'+(initial==='history'?' active':'')+'" onclick="switchQuestionTab(\'history\',this)">すべての質問（先生用）</button>':'')+'</div></div><div class="p-3" id="question-list">'+loadingHTML('質問を読み込み中…')+'</div>';
  if(initial==='sent')loadSentQuestions();else if(initial==='history')loadQuestionHistory();else loadMyQuestions();
}

function switchQuestionTab(tab,btn){
  window._questionTab=tab;
  setSubHash(tab==='my'?'':tab);
  document.querySelectorAll('.sub-nav-btn').forEach(b=>b.classList.remove('active'));btn.classList.add('active');
  delete _listHtmlCache['question-list'];delete _listIdCache['question-list'];
  const c=document.getElementById('question-list');if(c)c.innerHTML=loadingHTML('読み込み中…');
  if(tab==='my')loadMyQuestions();else if(tab==='sent')loadSentQuestions();else if(tab==='history')loadQuestionHistory();
}

async function loadMyQuestions(opts) {
  opts=opts||{};
  const c=document.getElementById('question-list');if(!c)return;
  if(!opts.soft&&!c.querySelector('.card'))c.innerHTML=loadingHTML('質問を読み込み中…');
  try{const r=await api('/api/questions/my');
  const html=!r.questions.length
    ? emptyHTML('fa-question','自分への質問はまだありません','質問が届くと、ここに自動で表示されます。右上の「質問する」から送れます。')
    : r.questions.map(q=>'<div class="card p-4 mb-3" data-new-id="q-'+q.id+'"><div class="flex justify-between mb-2"><span class="font-semibold text-sm text-gray-700">'+esc(q.asker_name)+'</span><span class="text-xs text-gray-500">'+formatRelative(q.created_at)+'</span></div><p class="text-gray-800 text-sm">'+esc(q.content)+'</p>'+(q.answer?'<div class="mt-3 pt-3 border-t"><p class="text-green-700 text-sm"><i class="fas fa-reply mr-1"></i>'+esc(q.answer)+'</p></div>':'<button onclick="openAnswerModal('+q.id+')" class="mt-2 text-blue-700 text-sm font-semibold hover:underline"><i class="fas fa-pen mr-1"></i>回答する</button>')+'</div>').join('');
  applyListUpdate(c,html,{force:!opts.soft,newLabel:'新しい質問があります'});}
  catch(e){showListError(c,e,function(){loadMyQuestions();},opts);}
}

async function loadSentQuestions(opts) {
  opts=opts||{};
  const c=document.getElementById('question-list');if(!c)return;
  if(!opts.soft&&!c.querySelector('.card'))c.innerHTML=loadingHTML('送った質問を読み込み中…');
  try{const r=await api('/api/questions/sent');
  const html=!r.questions.length
    ? emptyHTML('fa-paper-plane','送った質問はまだありません','右上の「質問する」から送ると、ここで回答を確認できます。')
    : r.questions.map(q=>'<div class="card p-4 mb-3" data-new-id="q-'+q.id+'"><div class="flex justify-between mb-2"><span class="font-semibold text-sm text-gray-700">→ '+esc(q.target_name)+'</span><span class="text-xs text-gray-500">'+formatRelative(q.created_at)+'</span></div><p class="text-gray-800 text-sm">'+esc(q.content)+'</p>'+(q.answer?'<div class="mt-3 pt-3 border-t text-green-700 text-sm"><i class="fas fa-reply mr-1"></i>'+esc(q.answer)+'</div>':'<span class="text-xs text-gray-500">未回答</span>')+'</div>').join('');
  applyListUpdate(c,html,{force:!opts.soft,newLabel:'質問への回答があります'});}
  catch(e){showListError(c,e,function(){loadSentQuestions();},opts);}
}

async function loadQuestionHistory(opts) {
  opts=opts||{};
  const c=document.getElementById('question-list');if(!c)return;
  if(!opts.soft&&!c.querySelector('.card'))c.innerHTML=loadingHTML('質問を読み込み中…');
  try{const r=await api('/api/questions/history');
  const html=!r.questions.length
    ? emptyHTML('fa-history','質問はまだありません','送られた質問がここに表示されます。')
    : r.questions.map(q=>'<div class="card p-4 mb-3" data-new-id="q-'+q.id+'"><div class="flex justify-between mb-1"><span class="text-xs text-gray-600">'+esc(q.asker_name)+' → '+esc(q.target_name)+'</span><span class="text-xs text-gray-500">'+formatRelative(q.created_at)+'</span></div><p class="text-gray-800 text-sm">'+esc(q.content)+'</p>'+(q.answer?'<p class="text-green-700 text-sm mt-2"><i class="fas fa-reply mr-1"></i>'+esc(q.answer)+'</p>':'<span class="text-xs text-gray-500">未回答</span>')+'</div>').join('');
  applyListUpdate(c,html,{force:!opts.soft,newLabel:'新しい質問があります'});}
  catch(e){showListError(c,e,function(){loadQuestionHistory();},opts);}
}

async function openAskModal() {
  try{const r=await api('/api/questions/targets');const opts=r.targets.map(t=>'<option value="'+t.id+'">'+esc(t.name)+' ('+esc(ROLE_LABELS[t.role]||'')+')</option>').join('');
  showModal('質問する','<div class="space-y-4"><div><label class="form-label">質問先</label><select id="ask-target" class="form-input">'+opts+'</select></div><div><label class="form-label">質問内容</label><textarea id="ask-content" class="form-input" rows="4" placeholder="質問を入力..."></textarea></div></div>',[
    {label:'キャンセル',className:'border border-gray-300 text-gray-600 px-4 py-2 rounded-xl',action:closeModal},
    {label:'送信',className:'bg-green-600 text-white px-6 py-2 rounded-xl font-semibold',action:submitAsk}]);}catch(e){toast('読み込めませんでした','error');}
}

async function submitAsk(){const t=parseInt(document.getElementById('ask-target').value);const c=document.getElementById('ask-content').value.trim();if(!c){toast('入力してください','error');return;}try{await api('/api/questions',{method:'POST',body:{target_id:t,content:c}});closeModal();toast('送信しました','success');loadMyQuestions();}catch(e){toast(japaneseError(e,'送信失敗'),'error');}}

function openAnswerModal(qId){showModal('回答','<textarea id="answer-content" class="form-input" rows="4" placeholder="回答を入力..."></textarea>',[{label:'キャンセル',className:'border border-gray-300 text-gray-600 px-4 py-2 rounded-xl',action:closeModal},{label:'回答する',className:'bg-blue-600 text-white px-6 py-2 rounded-xl font-semibold',action:()=>submitAnswer(qId)}]);}

async function submitAnswer(qId){const a=document.getElementById('answer-content').value.trim();if(!a){toast('入力してください','error');return;}try{await api('/api/questions/'+qId+'/answer',{method:'PUT',body:{answer:a}});closeModal();toast('回答しました','success');loadMyQuestions();}catch(e){toast('回答失敗','error');}}

// === Class Group ===
// 学年表記(3)と入学年度表記(2024)が同じ表示(3年3組)になるクラスを1タブに統合する。
// 対象キーは元のまま保持し、投稿取得時に全キーをまとめて読む。
function altClassKey(key){const p=String(key).split('-');const g=parseInt(p[0]),c=p[1];if(!g||!c)return null;const now=new Date();const sy=now.getMonth()>=3?now.getFullYear():now.getFullYear()-1;if(g>9){const conv=sy-g+1;return conv>=1&&conv<=3?conv+'-'+c:null;}return (sy-g+1)+'-'+c;}
function expandClassKeys(keys){const out=[];keys.forEach(k=>{if(k&&!out.includes(k))out.push(k);const alt=altClassKey(k);if(alt&&!out.includes(alt))out.push(alt);});return out;}
function groupClasses(classes){
  const map=new Map();
  classes.forEach(x=>{const label=formatClassLabel(x.grade,x.class_num)||(x.grade+'-'+x.class_num);if(!map.has(label))map.set(label,{label,keys:[]});const key=x.grade+'-'+x.class_num;const g=map.get(label);if(!g.keys.includes(key))g.keys.push(key);});
  const groups=[...map.values()];
  groups.forEach(g=>g.keys.sort((a,b)=>((parseInt(a)>9?1:0)-(parseInt(b)>9?1:0))));
  return groups;
}
async function renderClassGroup(container,sub) {
  const isStaff=(currentUser.roles||[currentUser.role]).some(r=>['admin','sub_admin','teacher'].includes(r));
  const myGrade=currentUser.grade?String(currentUser.grade):null;
  const myClass=currentUser.class_num?String(currentUser.class_num):null;
  container.innerHTML='<div class="bg-white border-b"><div class="px-4 py-3 flex items-center justify-between"><h2 class="font-bold text-gray-800 flex items-center gap-2"><i class="fas fa-chalkboard-teacher text-yellow-600"></i>クラス</h2>'+((isStaff||(myGrade&&myClass))?'<button onclick="openClassPostModal()" class="'+POST_BTN_CLASS+'"><i class="fas fa-plus mr-1"></i>投稿</button>':'')+'</div><p class="screen-desc">クラスごとの連絡です。<span class="scroll-hint" hidden>タブは横にスクロールできます。</span></p>'+(isStaff?'':(myGrade&&myClass?'<p class="post-permission-note">自分のクラスにだけ投稿できます。</p>':postPermissionNote('先生')))+'<div class="h-scroll-tabs" id="class-tabs"></div></div><div class="p-3" id="class-list">'+loadingHTML('クラスの投稿を読み込み中…')+'</div>';
  let tabs='';
  if(isStaff){
    try{
      const r=await api('/api/admin/classes');
      const classes=(r.classes||[]).slice().sort((a,b)=>classSortKey(a)-classSortKey(b));
      const myKey=myGrade&&myClass?myGrade+'-'+myClass:null;
      let groups=groupClasses(classes);
      if(!groups.length)groups=[{label:'1年1組',keys:['1-1']}];
      groups.forEach(g=>{g.mine=!!myKey&&expandClassKeys(g.keys).includes(myKey);});
      // 自分のクラスが分かれば先頭へ（表示のみ。対象キーは元のgrade-class_numのまま）
      groups.sort((a,b)=>(b.mine?1:0)-(a.mine?1:0));
      const subKeys=(sub||'').split(',').filter(Boolean);
      let initialGroup=groups.find(g=>subKeys.some(k=>expandClassKeys(g.keys).includes(k)))||groups[0];
      tabs=groups.map(g=>'<button class="h-scroll-tab'+(g===initialGroup?' active':'')+(g.mine?' is-mine':'')+'" data-target="'+g.keys.join(',')+'" onclick="switchClassTab(this)">'+esc(g.label)+(g.mine?'（自分）':'')+'</button>').join('');
      window._classInitialTarget=initialGroup.keys.join(',');
    }catch(e){
      const list=document.getElementById('class-list');
      if(list)showListError(list,e,function(){renderClassGroup(document.getElementById('tab-content'));});
      return;
    }
  }else if(myGrade&&myClass){
    tabs='<button class="h-scroll-tab active is-mine" data-target="'+myGrade+'-'+myClass+'" onclick="switchClassTab(this)">'+formatClassLabel(myGrade,myClass)+'（自分）</button>';
  }
  const tabsContainer=document.getElementById('class-tabs');if(tabsContainer)tabsContainer.innerHTML=tabs;
  window.classTarget=myGrade&&myClass?myGrade+'-'+myClass:null;
  if(isStaff)window.classTarget=window._classInitialTarget||'1-1';
  scrollActiveHTab('class-tabs');
  if(window.classTarget)loadPosts('class',window.classTarget,'class-list');
  else document.getElementById('class-list').innerHTML=emptyHTML('fa-chalkboard-teacher','クラスが設定されていません','設定画面で学年・クラスを確認してください。');
}

function switchClassTab(btn){document.querySelectorAll('#class-tabs .h-scroll-tab').forEach(b=>b.classList.remove('active'));btn.classList.add('active');window.classTarget=btn.getAttribute('data-target');setSubHash(window.classTarget);delete _listHtmlCache['class-list'];delete _listIdCache['class-list'];document.getElementById('class-list').innerHTML=loadingHTML('読み込み中…');loadPosts('class',window.classTarget,'class-list');}

async function openClassPostModal(){
  const isStaff=(currentUser.roles||[currentUser.role]).some(r=>['admin','sub_admin','teacher'].includes(r));
  if(!isStaff){
    if(!currentUser.grade||!currentUser.class_num){toast('自分のクラスが設定されていません','error');return;}
    const myKey=currentUser.grade+'-'+currentUser.class_num;
    showModal('クラスに投稿','<div class="space-y-4"><div><label class="form-label">クラス</label><input class="form-input" value="'+esc(formatClassLabel(String(currentUser.grade),String(currentUser.class_num)))+'（自分のクラス）" disabled><input type="hidden" id="class-post-target" value="'+esc(myKey)+'"></div><div><label class="form-label">内容</label><textarea id="class-post-content" class="form-input" rows="4"></textarea></div></div>',[
      {label:'キャンセル',className:'border border-gray-300 text-gray-600 px-4 py-2 rounded-xl',action:closeModal},
      {label:'投稿',className:'bg-blue-600 hover:bg-blue-700 text-white px-6 py-2 rounded-xl font-semibold',action:submitClassPost}
    ]);
    return;
  }
  let opts='';
  try{const r=await api('/api/admin/classes');const classes=(r.classes||[]).slice().sort((a,b)=>classSortKey(a)-classSortKey(b));opts=groupClasses(classes).map(g=>'<option value="'+g.keys[0]+'">'+esc(g.label)+'</option>').join('');if(!opts)opts='<option value="1-1">1年1組</option>';}catch{opts='<option value="1-1">1年1組</option>';}
  showModal('クラスに投稿','<div class="space-y-4"><div><label class="form-label">クラス</label><select id="class-post-target" class="form-input">'+opts+'</select></div><div><label class="form-label">内容</label><textarea id="class-post-content" class="form-input" rows="4"></textarea></div></div>',[
    {label:'キャンセル',className:'border border-gray-300 text-gray-600 px-4 py-2 rounded-xl',action:closeModal},
    {label:'投稿',className:'bg-blue-600 hover:bg-blue-700 text-white px-6 py-2 rounded-xl font-semibold',action:submitClassPost}
  ]);
}

async function submitClassPost(){
  const target=document.getElementById('class-post-target').value;
  const content=document.getElementById('class-post-content').value.trim();
  if(!content){toast('内容を入力','error');return;}
  try{await api('/api/posts',{method:'POST',body:{category:'class',target,content}});closeModal();toast('投稿しました','success');loadPosts('class',window.classTarget||target,'class-list');}catch(e){toast(japaneseError(e,'失敗'),'error');}
}

// === Messages ===
function renderMessages(container) {markNotifTypeRead('message');
  container.innerHTML='<div class="flex flex-col h-full"><div class="bg-white border-b px-4 py-3 flex items-center justify-between"><h2 class="font-bold text-gray-800 flex items-center gap-2"><i class="fas fa-comments text-blue-600"></i>メッセージ</h2><button onclick="openNewThreadModal(\'direct\')" class="'+POST_BTN_CLASS+'"><i class="fas fa-plus mr-1"></i>新規</button></div><p class="screen-desc">生徒が送れるのは、先生・管理者だけです。グループは先生・管理者が入っているものだけ作れます。あなたの名前は相手・メンバー全員に伝わります。返事はメンバーだけが見られます。</p><div id="thread-list" class="flex-1 overflow-y-auto">'+loadingHTML('メッセージを読み込み中…')+'</div></div>';
  loadThreads('direct');
}

async function loadThreads(type,opts) {
  opts=opts||{};
  const c=document.getElementById('thread-list');if(!c)return;
  if(!opts.soft&&!c.querySelector('.thread-item'))c.innerHTML=loadingHTML('メッセージを読み込み中…');
  try{const r=await api('/api/messages/threads?type='+type);
  const html=!r.threads.length
    ? emptyHTML('fa-comment-slash','メッセージはまだありません','右上の「新規」からメッセージを送ると、ここに表示されます。')
    : r.threads.map(t=>{const om=t.members.filter(m=>m.id!==currentUser.id);const n=t.name||om.map(m=>m.name||'?').join('、')||'グループ';const ti=t.type==='group'?'👥':'💬';const pi=(t.my_is_pinned??t.is_pinned)?'<i class="fas fa-thumbtack text-blue-500 text-xs ml-1"></i>':'';return '<div class="thread-item" data-new-id="thread-'+t.id+'" onclick="openThread('+t.id+',\''+esc(n).replace(/'/g,"\\'")+'\')"><div class="w-10 h-10 rounded-full bg-blue-100 flex items-center justify-center flex-none text-xl">'+ti+'</div><div class="flex-1 min-w-0"><div class="flex justify-between items-baseline"><span class="font-semibold text-sm text-gray-800 truncate">'+esc(n)+pi+'</span><span class="text-xs text-gray-500 flex-none ml-2">'+(t.last_message_at?formatRelative(t.last_message_at):'')+'</span></div><p class="text-sm text-gray-600 truncate">'+(t.last_message?esc(t.last_message):'まだメッセージがありません')+'</p></div>'+(t.unread_count>0?'<span class="flex-none bg-blue-600 text-white text-xs min-w-[22px] h-[22px] px-1 rounded-full flex items-center justify-center" aria-label="未読'+t.unread_count+'件">'+t.unread_count+'</span>':'')+'</div>';}).join('');
  applyListUpdate(c,html,{force:!opts.soft,newLabel:'新しいメッセージがあります'});}
  catch(e){showListError(c,e,function(){loadThreads(type);},opts);}
}

function openThread(threadId,threadName) {markNotifTypeRead('message');
  currentThreadId=threadId;
  delete _listHtmlCache['msg-list'];delete _listIdCache['msg-list'];
  const content=document.getElementById('tab-content');
  content.innerHTML='<div class="flex flex-col h-full"><div class="bg-white border-b px-4 py-3 flex items-center gap-3"><button onclick="navigateTo(\'messages\')" class="p-1 hover:bg-gray-100 rounded-full text-gray-500"><i class="fas fa-arrow-left"></i></button><span class="font-bold text-gray-800 flex-1">'+esc(threadName)+'</span><button onclick="togglePinThread('+threadId+')" class="p-1.5 hover:bg-gray-100 rounded-full text-gray-500" title="ピン留め"><i class="fas fa-thumbtack"></i></button><button onclick="deleteThread('+threadId+')" class="p-1.5 hover:bg-gray-100 rounded-full text-red-400" title="削除"><i class="fas fa-trash"></i></button><button onclick="showThreadMembers('+threadId+')" class="p-1.5 hover:bg-gray-100 rounded-full text-gray-500" title="参加者"><i class="fas fa-users"></i></button></div><div id="msg-list" class="flex-1 overflow-y-auto p-4 space-y-3">'+loadingHTML('メッセージを読み込み中…')+'</div><div class="bg-white border-t p-3 flex gap-2"><input id="msg-input" type="text" class="flex-1 form-input" placeholder="メッセージを入力..." onkeydown="if(event.key===\'Enter\')sendMessage()"><label class="p-2 hover:bg-gray-100 rounded-lg cursor-pointer text-gray-500"><i class="fas fa-paperclip"></i><input type="file" class="hidden" accept="image/*,.heic,.heif,.pdf" title="1ファイル10MBまで（画像・PDF）" onchange="sendFileMessage(event)"></label><button onclick="sendMessage()" class="bg-blue-600 text-white px-4 rounded-xl"><i class="fas fa-paper-plane"></i></button></div></div>';
  loadMessages(threadId);
}

async function togglePinThread(id){try{const r=await api('/api/messages/threads/'+id+'/pin',{method:'POST'});toast(r.is_pinned?'ピン留めしました':'ピン留め解除しました','success');}catch(e){toast('失敗','error');}}
async function deleteThread(id){if(!confirm('このスレッドを削除しますか？'))return;try{await api('/api/messages/threads/'+id,{method:'DELETE'});toast('削除しました','success');navigateTo('messages');}catch(e){toast('削除失敗','error');}}

async function showThreadMembers(id){try{const r=await api('/api/messages/threads/'+id);const t=r.thread;if(!t){toast('スレッド情報取得失敗','error');return;}const isCaptainChat=t.type==='captain_group';const roles=currentUser.roles||[currentUser.role];const canManage=isCaptainChat||roles.includes('admin');const ml=t.members.map(m=>'<div class="flex items-center justify-between gap-2 py-1"><div class="flex items-center gap-2"><div class="w-8 h-8 rounded-full bg-gray-200 flex items-center justify-center text-xs font-bold">'+(m.name||'?')[0]+'</div><span class="text-sm">'+esc(m.name)+' ('+(ROLE_LABELS[m.role]||m.role)+')</span></div>'+(canManage&&m.id!==currentUser.id?'<button onclick="removeThreadMember('+id+','+m.id+')" class="text-red-500 text-xs hover:underline">削除</button>':'')+'</div>').join('');showModal('参加者'+(isCaptainChat?'（部長チャット）':''),'<div class="space-y-1">'+(ml||'<p class="text-sm text-gray-500">メンバーなし</p>')+'</div>'+(canManage?'<div class="mt-3 pt-3 border-t"><button onclick="addThreadMember('+id+')" class="bg-blue-600 text-white px-4 py-1.5 rounded-full text-xs"><i class="fas fa-plus mr-1"></i>メンバー追加</button></div>':''),[{label:'閉じる',className:'border border-gray-300 text-gray-600 px-4 py-2 rounded-xl',action:closeModal}]);}catch{toast('読み込めませんでした','error');}}

async function addThreadMember(id){try{const r=await api('/api/messages/users');const users=r.users.filter(u=>u.id!==currentUser.id);const roleFilters=[{v:'',l:'すべて'},{v:'teacher',l:'先生'},{v:'admin',l:'管理者'},{v:'captain',l:'部長'},{v:'chairman',l:'委員長'},{v:'vice_captain',l:'副部長'},{v:'vice_chairman',l:'副委員長'},{v:'student_council',l:'生徒会'}];const cards=users.map(u=>{const info=[];if(u.grade)info.push(formatClassLabel(u.grade,u.class_num));if(u.club)info.push(u.club);if(u.committee)info.push(u.committee);const roleLbl=ROLE_LABELS[u.role]||u.role;const initial=esc((u.name||'?')[0]);return'<div onclick="toggleAddMember(this,'+u.id+')" data-id="'+u.id+'" data-role="'+u.role+'" data-name="'+esc(u.name)+'" class="flex items-center gap-3 p-2.5 border rounded-lg cursor-pointer hover:bg-blue-50 transition"><div class="w-8 h-8 rounded-full bg-blue-100 flex items-center justify-center text-xs font-bold text-blue-700 flex-none">'+initial+'</div><div class="flex-1 min-w-0"><p class="text-sm font-semibold truncate">'+esc(u.name)+'</p><p class="text-xs text-gray-500 truncate">'+roleLbl+(info.length?' | '+esc(info.join(' | ')):'')+'</p></div><div class="sel-check w-5 h-5 rounded border-2 border-gray-300"></div></div>';}).join('');window._addMemThreadId=id;window._addMemSelected=[];window._addMemRoleFilter='';showModal('メンバー追加','<div class="space-y-3"><div class="flex gap-1 flex-wrap" id="addmem-role-filters">'+roleFilters.map(f=>'<button onclick="filterAddMemberRole(\''+f.v+'\',this)" class="role-flt-btn px-2 py-0.5 rounded-full text-xs font-semibold'+(f.v===''?' bg-blue-600 text-white':' bg-gray-200 text-gray-600')+'">'+f.l+'</button>').join('')+'</div><input id="addmem-search" type="text" class="form-input" placeholder="名前で検索..." oninput="filterAddMemberList()"><div id="addmem-list" class="max-h-60 overflow-y-auto space-y-1">'+cards+'</div><p id="addmem-selected" class="text-xs text-gray-400">選択なし</p></div>',[{label:'キャンセル',className:'border border-gray-300 text-gray-600 px-4 py-2 rounded-xl',action:closeModal},{label:'追加',className:'bg-blue-600 text-white px-6 py-2 rounded-xl font-semibold',action:async()=>{const ids=window._addMemSelected;if(!ids||!ids.length){toast('選択してください','error');return;}closeModal();for(const uid of ids){try{await api('/api/messages/threads/'+id+'/members',{method:'POST',body:{user_id:uid,action:'add'}});}catch(e){toast((ids.length>1?uid+' ':'')+'追加失敗','error');}}toast(ids.length+'人追加しました','success');showThreadMembers(id);}}]);}catch{toast('読み込めませんでした','error');}}

async function removeThreadMember(tid,uid){if(!confirm('このメンバーを削除しますか？'))return;try{await api('/api/messages/threads/'+tid+'/members/'+uid,{method:'DELETE'});toast('削除しました','success');showThreadMembers(tid);}catch(e){toast(japaneseError(e,'失敗'),'error');}}

async function loadMessages(id,opts){opts=opts||{};const c=document.getElementById('msg-list');if(!c)return;if(!opts.soft&&!c.querySelector('.msg-bubble'))c.innerHTML=loadingHTML('メッセージを読み込み中…');try{const r=await api('/api/messages/threads/'+id+'/messages');
const html=!r.messages.length?emptyHTML('fa-comment','まだメッセージがありません','下の入力欄から最初のメッセージを送れます。'):r.messages.map(m=>{const isMine=m.sender_id===currentUser.id;const ri=m.readers?.length>0?'<span class="text-xs text-blue-600 ml-1"><i class="fas fa-check-double"></i> '+m.readers.filter(r=>r.id!==m.sender_id).length+'</span>':'';return '<div class="flex '+(isMine?'justify-end':'justify-start')+' gap-2 items-end" data-new-id="msg-'+m.id+'">'+(!isMine?'<div class="w-7 h-7 rounded-full bg-gray-300 flex items-center justify-center text-xs flex-none">'+esc((m.sender_name||'?')[0])+'</div>':'')+'<div class="group relative">'+(!isMine?'<p class="text-xs text-gray-600 mb-1 ml-1">'+esc(m.sender_name)+'</p>':'')+'<div class="msg-bubble '+(isMine?'mine':'others')+'">'+esc(m.content)+'</div>'+(m.file_url?renderFilePreview(m.file_url,m.file_type):'')+'<div class="flex items-center gap-1 mt-1 '+(isMine?'justify-end':'')+'"><span class="text-xs text-gray-500">'+formatRelative(m.created_at)+'</span>'+ri+'</div><button onclick="deleteMessage('+id+','+m.id+')" class="absolute -top-2 -right-2 bg-red-500 text-white text-xs w-6 h-6 rounded-full flex items-center justify-center shadow" title="取消" aria-label="メッセージを取り消す"><i class="fas fa-times"></i></button></div></div>';}).join('');
applyListUpdate(c,html,{force:!opts.soft,newLabel:'新しいメッセージがあります'});
}catch(e){showListError(c,e,function(){loadMessages(id);},opts);}}

async function deleteMessage(tid,mid){if(!confirm('取消しますか？'))return;try{await api('/api/messages/threads/'+tid+'/messages/'+mid,{method:'DELETE'});toast('取消しました','success');loadMessages(tid);}catch(e){toast(japaneseError(e,'取消失敗'),'error');}}

async function sendMessage(){const inp=document.getElementById('msg-input');const c=inp?.value.trim();if(!c||!currentThreadId)return;try{await api('/api/messages/threads/'+currentThreadId+'/messages',{method:'POST',body:{content:c}});inp.value='';delete _listHtmlCache['msg-list'];loadMessages(currentThreadId);}catch(e){toast(japaneseError(e,'送信に失敗しました。入力内容はそのまま残しています。'),'error');}}

async function sendFileMessage(e){const f=e.target?.files?.[0];if(!f||!currentThreadId)return;try{const fd=new FormData();fd.append('file',await prepareUploadFile(f));const up=await api('/api/upload',{method:'POST',body:fd,noJson:true});await api('/api/messages/threads/'+currentThreadId+'/messages',{method:'POST',body:{content:'',file_url:up.url,file_type:up.mime_type?.startsWith('image/')?'image':'pdf'}});loadMessages(currentThreadId);}catch(e){toast(japaneseError(e,'送信に失敗しました'),'error');}}
window._selMembers=[];window._addMemSelected=null;window._addMemThreadId=null;
function toggleSelMember(el,id){const arr=window._selMembers;if(window._selMode==='single'){arr.forEach(i=>{const p=document.querySelector('#member-list>[data-id="'+i+'"]');if(p){p.classList.remove('border-blue-500','bg-blue-50');const ck=p.querySelector('.sel-check');if(ck){ck.classList.remove('bg-blue-500','border-blue-500');ck.textContent='';}}});arr.length=0;arr.push(id);el.classList.add('border-blue-500','bg-blue-50');const ck=el.querySelector('.sel-check');if(ck){ck.classList.add('bg-blue-500','border-blue-500');ck.textContent=String.fromCharCode(10003);}}else{const idx=arr.indexOf(id);if(idx>=0){arr.splice(idx,1);el.classList.remove('border-blue-500','bg-blue-50');const ck=el.querySelector('.sel-check');if(ck){ck.classList.remove('bg-blue-500','border-blue-500');ck.textContent='';}}else{arr.push(id);el.classList.add('border-blue-500','bg-blue-50');const ck=el.querySelector('.sel-check');if(ck){ck.classList.add('bg-blue-500','border-blue-500');ck.textContent=String.fromCharCode(10003);}}}const d=document.getElementById('sel-members-display');if(d){const ids=arr.slice();const names=ids.map(i=>{const u=document.querySelector('#member-list>[data-id="'+i+'"]');return u?u.getAttribute('data-name')||'':'';}).filter(Boolean);d.innerHTML=names.length?names.map(n=>'<span class="bg-blue-100 text-blue-700 px-2 py-0.5 rounded-full text-xs">'+esc(n)+'</span>').join('')+' <span class="text-gray-400 text-xs">('+names.length+'人)</span>':'<span class="text-gray-400 text-xs">選択なし</span>';}}
function filterMemberList(){const q=(document.getElementById('member-search')?.value||'').toLowerCase();document.querySelectorAll('#member-list>[data-id]').forEach(el=>{const txt=(el.getAttribute('data-search')||el.textContent||'').toLowerCase();el.style.display=txt.includes(q)?'':'none';});}
function toggleAddMember(el,id){const arr=window._addMemSelected;const idx=arr.indexOf(id);if(idx>=0){arr.splice(idx,1);el.classList.remove('border-blue-500','bg-blue-50');const ck=el.querySelector('.sel-check');if(ck){ck.classList.remove('bg-blue-500','border-blue-500');}}else{arr.push(id);el.classList.add('border-blue-500','bg-blue-50');const ck=el.querySelector('.sel-check');if(ck){ck.classList.add('bg-blue-500','border-blue-500');}}const el2=document.getElementById('addmem-selected');if(el2){el2.textContent=arr.length?arr.length+'人選択中':'選択なし';}}
function filterAddMemberList(){const q=(document.getElementById('addmem-search')?.value||'').toLowerCase();const rf=window._addMemRoleFilter||'';document.querySelectorAll('#addmem-list>[data-id]').forEach(el=>{const txt=(el.textContent||'').toLowerCase();const role=el.getAttribute('data-role')||'';const ms=txt.includes(q);const mr=!rf||role===rf;el.style.display=ms&&mr?'':'none';});}
function filterAddMemberRole(role,btn){window._addMemRoleFilter=role;document.querySelectorAll('.role-flt-btn').forEach(b=>{b.classList.remove('bg-blue-600','text-white');b.classList.add('bg-gray-200','text-gray-600');});if(btn){btn.classList.remove('bg-gray-200','text-gray-600');btn.classList.add('bg-blue-600','text-white');}filterAddMemberList();}

async function openNewThreadModal(type){try{const r=await api('/api/messages/users');const isMulti=type==='group';window._selMembers=[];window._selMode=isMulti?'multi':'single';const cards=r.users.map(u=>{const info=[];if(u.grade)info.push(formatClassLabel(u.grade,u.class_num));if(u.club)info.push(u.club);if(u.committee)info.push(u.committee);const roleLbl=ROLE_LABELS[u.role]||u.role;const initial=esc((u.name||'?')[0]);return'<div onclick="toggleSelMember(this,'+u.id+')" data-id="'+u.id+'" data-name="'+esc(u.name)+'" data-search="'+esc((u.name+(u.grade||'')+(u.club||'')+(u.committee||'')+(ROLE_LABELS[u.role]||u.role)).toLowerCase())+'" class="flex items-center gap-3 p-2.5 border rounded-lg cursor-pointer hover:bg-blue-50 transition"><div class="w-8 h-8 rounded-full bg-blue-100 flex items-center justify-center text-xs font-bold text-blue-700 flex-none">'+initial+'</div><div class="flex-1 min-w-0"><p class="text-sm font-semibold truncate">'+esc(u.name)+'</p><p class="text-xs text-gray-500 truncate">'+roleLbl+(info.length?' | '+esc(info.join(' | ')):'')+'</p></div><div class="sel-check w-5 h-5 rounded border-2 border-gray-300 flex items-center justify-center text-white text-xs font-bold"></div></div>';}).join('');showModal('新規メッセージ','<div class="space-y-4">'+(type!=='captain'?'<div><label class="form-label">種類</label><select id="thread-type" class="form-input" onchange="var m=this.value===\'group\';window._selMode=m?\'multi\':\'single\';window._selMembers=[];document.querySelectorAll(\'#member-list>[data-id]\').forEach(function(e){e.classList.remove(\'border-blue-500\',\'bg-blue-50\');var c=e.querySelector(\'.sel-check\');if(c){c.classList.remove(\'bg-blue-500\',\'border-blue-500\');c.textContent=\'\';}});var d=document.getElementById(\'sel-members-display\');if(d)d.textContent=\'選択なし\';document.getElementById(\'thread-name-field\').style.display=m?\'block\':\'none\';document.getElementById(\'sel-mode-label\').textContent=m?\'複数選択可（クリックで選択/解除）\':\'1人だけ選択\';"><option value="direct">DM（個人）</option>'+((currentUser.roles||[currentUser.role]).some(r=>['admin','sub_admin','teacher'].includes(r))?'<option value="group">グループ</option>':'')+'</select></div>':'')+'<div id="thread-name-field" class="'+(isMulti?'':'hidden')+'"><label class="form-label">グループ名（任意）</label><input id="thread-name" type="text" class="form-input"></div><div><label class="form-label"><span id="sel-mode-label">'+(isMulti?'複数選択可（クリックで選択/解除）':'1人だけ選択')+'</span></label><input id="member-search" type="text" class="form-input mb-2" placeholder="名前で検索..." oninput="filterMemberList()"><div id="member-list" class="max-h-60 overflow-y-auto space-y-1 border rounded-lg p-1">'+cards+'</div><div id="sel-members-display" class="mt-1 text-xs text-gray-500 flex flex-wrap gap-1"><span class="text-gray-400">選択なし</span></div></div></div>',[{label:'キャンセル',className:'border border-gray-300 text-gray-600 px-4 py-2 rounded-xl',action:closeModal},{label:'作成',className:'bg-blue-600 text-white px-6 py-2 rounded-xl font-semibold',action:createThread}]);}catch(e){toast('読み込めませんでした','error');}}

async function createThread(){const t=document.getElementById('thread-type')?.value||'captain_group';const n=document.getElementById('thread-name')?.value.trim();const mids=window._selMembers||[];if(!mids.length){toast('相手を選択してください','error');return;}try{const r=await api('/api/messages/threads',{method:'POST',body:{type:t,name:n||null,member_ids:mids}});closeModal();toast(r.existing?'既存のスレッドを開きます':'作成しました',r.existing?'info':'success');navigateTo('messages');setTimeout(()=>openThread(r.thread_id,n||'新しいチャット'),100);}catch(e){toast(japaneseError(e,'作成失敗'),'error');}}

// 運営管理者への連絡: 管理者・副管理者は運営者メッセージ、生徒・先生は意見箱へ飛ぶ
function contactOperator(){
  const roles=currentUser.roles||[currentUser.role];
  closeModal();
  if(roles.includes('admin')||roles.includes('sub_admin')){
    renderAdmin(document.getElementById('tab-content'));
    let tries=0;
    const timer=setInterval(()=>{
      tries++;
      const btn=document.querySelector('button[onclick*="opmsg"]');
      if(btn){clearInterval(timer);btn.click();}
      else if(tries>30)clearInterval(timer);
    },100);
  }else{
    openOpinionBox();
  }
}
function contactAdmin(){contactOperator();}


// === Captain Chat ===
function renderCaptChat(container) {
  const isStaff=(currentUser.roles||[currentUser.role]).some(r=>['admin','sub_admin','teacher'].includes(r));
  container.innerHTML='<div class="bg-white border-b px-4 py-3 flex items-center justify-between"><h2 class="font-bold text-gray-800 flex items-center gap-2"><i class="fas fa-crown text-yellow-600"></i>部長チャット</h2>'+('')+'</div><p class="screen-desc">部長・委員長どうしの連絡用チャットです。</p><div id="captchat-list" class="p-3">'+loadingHTML('部長チャットを読み込み中…')+'</div>';
  loadCaptChatThreads();
}

async function loadCaptChatThreads(opts) {
  opts=opts||{};
  const c=document.getElementById('captchat-list');if(!c)return;
  if(!opts.soft&&!c.querySelector('.card'))c.innerHTML=loadingHTML('部長チャットを読み込み中…');
  try{const r=await api('/api/messages/captain-threads');
  const isStaff=(currentUser.roles||[currentUser.role]).some(rr=>['admin','sub_admin','teacher'].includes(rr));
  const html=!r.threads.length
    ? emptyHTML('fa-crown','部長チャットはまだありません',isStaff?'右上の「グループ作成」から作ると、ここに表示されます。':'グループが作られると、ここに表示されます。','')
    : r.threads.map(t=>{
        const members=t.members||[];
        const names=members.slice(0,3).map(m=>esc(m.name||'?')).join('、');
        const memberLabel=members.length?(names+(members.length>3?' 他'+(members.length-3)+'名':'')+'（'+members.length+'名）'):'メンバー未設定';
        return '<div class="card p-4 mb-3 cursor-pointer hover:shadow-md" data-new-id="thread-'+t.id+'" onclick="openThread('+t.id+',\''+esc(t.name||'部長チャット').replace(/'/g,"\\'")+'\')"><div class="flex items-center gap-3"><div class="w-10 h-10 rounded-full bg-yellow-100 flex items-center justify-center text-xl flex-none">👑</div><div class="flex-1 min-w-0"><div class="flex justify-between items-baseline gap-2"><p class="font-bold text-gray-800 truncate">'+esc(t.name||'部長チャット')+'</p><span class="text-xs text-gray-500 flex-none">'+(t.last_message_at?formatRelative(t.last_message_at):'')+'</span></div><p class="text-sm text-gray-600 truncate">'+memberLabel+'</p><p class="text-sm text-gray-600 truncate">'+(t.last_message?esc(t.last_message):'まだメッセージがありません')+'</p></div>'+(t.unread_count>0?'<span class="flex-none bg-blue-600 text-white text-xs min-w-[22px] h-[22px] px-1 rounded-full flex items-center justify-center" aria-label="未読'+t.unread_count+'件">'+t.unread_count+'</span>':'')+'</div></div>';
      }).join('');
  applyListUpdate(c,html,{force:!opts.soft,newLabel:'部長チャットに新しいメッセージがあります'});}
  catch(e){showListError(c,e,function(){loadCaptChatThreads();},opts);}
}

function createCaptChatGroup(){
  showModal('部長チャット グループ作成','<div class="space-y-3"><div><label class="form-label">グループ名</label><input id="captchat-group-name" type="text" class="form-input" placeholder="例: 部長・委員長連絡" maxlength="50"></div><p class="text-sm text-gray-500">作成したあと、グループを開いて「参加者」からメンバーを追加できます。</p></div>',[
    {label:'キャンセル',className:'border border-gray-300 text-gray-600 px-4 py-2 rounded-xl',action:closeModal},
    {label:'作成',className:'bg-blue-600 hover:bg-blue-700 text-white px-6 py-2 rounded-xl font-semibold',action:submitCaptChatGroup}]);
  setTimeout(()=>{const el=document.getElementById('captchat-group-name');if(el)el.focus();},50);
}
async function submitCaptChatGroup(){const n=(document.getElementById('captchat-group-name')?.value||'').trim();if(!n){toast('グループ名を入力してください','error');return;}try{await api('/api/messages/threads',{method:'POST',body:{type:'captain_group',name:n,member_ids:[]}});closeModal();toast('作成しました','success');loadCaptChatThreads();}catch(e){toast(japaneseError(e,'作成失敗'),'error');}}

// === Survey（アンケート） ===
// Googleフォーム／Microsoft Forms参考: 質問カード・必須トグル・セクション・分岐・テーマ色・
// テンプレート・自動保存・送信後確認画面・1人1回（直せる設定も可）・匿名・概要/個別・
// リアルタイム集計・CSV/Excel・リンク共有。中学生向けの平易な文言を維持。
let surveyQuestions = [];
let _svDraft = null;       // 作成中の下書き
let _svAnswerState = null; // 回答中 {sid, survey, questions, answers, tried, editing}
let _svResultCache = null;
let _svResultTab = 'summary';
let _svResultAuto = true;
let _svResultTimer = null;
let _svResultUpdatedAt = null;

const SV_THEMES = {
  green:  { label: 'みどり', main: '#2d6a4f', accent: '#40916c', soft: '#e8f5e9', dark: '#1b4332' },
  blue:   { label: 'あお',   main: '#1d4ed8', accent: '#3b82f6', soft: '#dbeafe', dark: '#1e3a8a' },
  orange: { label: 'オレンジ', main: '#c2410c', accent: '#f97316', soft: '#ffedd5', dark: '#7c2d12' },
  purple: { label: 'むらさき', main: '#7e22ce', accent: '#a855f7', soft: '#f3e8ff', dark: '#581c87' },
  pink:   { label: 'ピンク', main: '#be185d', accent: '#ec4899', soft: '#fce7f3', dark: '#831843' },
};
function svTheme(name) { return SV_THEMES[name] || SV_THEMES.green; }
function svThemeStyle(name) {
  const t = svTheme(name);
  return ' style="--sv-main:' + t.main + ';--sv-accent:' + t.accent + ';--sv-soft:' + t.soft + ';--sv-dark:' + t.dark + '"';
}
const SV_TYPE_LABELS = {
  single: '1つ選ぶ', multiple: 'いくつでも選べる', dropdown: 'プルダウンで選ぶ',
  scale: '1〜5で評価', text: '自由に書く', date: '日付を選ぶ',
};
function svNewQuestion(type, options, extra) {
  return Object.assign({
    text: '', type: type || 'single',
    options: options === undefined ? ['', ''] : options,
    required: !(type === 'text' || type === 'date'),
    help: '', section: '', show_if: null, scaleLabels: ['', ''],
  }, extra || {});
}
const SV_TEMPLATES = [
  { key: 'yesno', label: 'はい・いいえ', icon: 'fa-check-circle', make: () => svNewQuestion('single', ['はい', 'いいえ']) },
  { key: 'choice', label: '選択式（1つ）', icon: 'fa-list-ul', make: () => svNewQuestion('single') },
  { key: 'multi', label: '選択式（複数）', icon: 'fa-check-square', make: () => svNewQuestion('multiple') },
  { key: 'dropdown', label: 'プルダウン', icon: 'fa-caret-square-down', make: () => svNewQuestion('dropdown') },
  { key: 'scale', label: '1〜5で評価', icon: 'fa-star', make: () => svNewQuestion('scale', ['1', '2', '3', '4', '5'], { scaleLabels: ['よくない', 'とてもよい'] }) },
  { key: 'text', label: '自由記述', icon: 'fa-pen', make: () => svNewQuestion('text', null) },
  { key: 'date', label: '日付', icon: 'fa-calendar-alt', make: () => svNewQuestion('date', null) },
];
// まるごとテンプレート（Microsoft Forms参考）
const SV_SURVEY_TEMPLATES = [
  { key: 'blank', label: '空っぽから作る', icon: 'fa-file', make: () => ({ title: '', desc: '', questions: [] }) },
  { key: 'event', label: '行事の感想', icon: 'fa-flag', make: () => ({
    title: '行事の感想アンケート', desc: '行事がどうだったか教えてください。次の行事に活かします。',
    questions: [
      svNewQuestion('scale', ['1', '2', '3', '4', '5'], { text: '行事は楽しかったですか？', scaleLabels: ['楽しくなかった', 'とても楽しかった'] }),
      svNewQuestion('multiple', ['開会式', '競技・発表', '応援', '休憩時間', '閉会式'], { text: 'よかったものはどれですか？（いくつでも）' }),
      svNewQuestion('text', null, { text: '感想や、次にやってほしいことを書いてください' }),
    ] }) },
  { key: 'lunch', label: '給食アンケート', icon: 'fa-utensils', make: () => ({
    title: '給食アンケート', desc: '給食について教えてください。',
    questions: [
      svNewQuestion('scale', ['1', '2', '3', '4', '5'], { text: '給食はおいしいですか？', scaleLabels: ['おいしくない', 'とてもおいしい'] }),
      svNewQuestion('single', ['ちょうどよい', '少し多い', '少し少ない', 'とても多い', 'とても少ない'], { text: '量はどうですか？' }),
      svNewQuestion('text', null, { text: '出てほしいメニューがあれば書いてください' }),
    ] }) },
  { key: 'club', label: '部活動の希望調査', icon: 'fa-running', make: () => ({
    title: '部活動の希望調査', desc: '部活動についての希望を教えてください。',
    questions: [
      svNewQuestion('single', ['入っている', '入っていない'], { text: '部活動に入っていますか？' }),
      svNewQuestion('dropdown', ['サッカー部', 'バスケ部', '卓球部', '陸上部', '吹奏楽部', '美術部', 'その他'],
        { text: '入っている部活はどれですか？', show_if: { q: 0, option: '入っている' } }),
      svNewQuestion('text', null, { text: '入りたい部活や、作ってほしい部活があれば書いてください',
        show_if: { q: 0, option: '入っていない' } }),
    ] }) },
  { key: 'lesson', label: '授業のふりかえり', icon: 'fa-book-open', make: () => ({
    title: '授業のふりかえり', desc: '今日の授業をふりかえって答えてください。',
    questions: [
      svNewQuestion('scale', ['1', '2', '3', '4', '5'], { text: '授業の内容は分かりましたか？', scaleLabels: ['分からなかった', 'よく分かった'] }),
      svNewQuestion('single', ['はい', 'いいえ'], { text: '自分の考えを発表できましたか？' }),
      svNewQuestion('text', null, { text: '分からなかったところ・質問を書いてください' }),
    ] }) },
];

function svIsStaff() {
  return (currentUser.roles || [currentUser.role]).some(r => ['admin', 'sub_admin', 'teacher'].includes(r));
}
function svIsAdmin() { return (currentUser.roles || [currentUser.role]).includes('admin'); }
function surveyTargetLabel(s) {
  if (!s.target || s.target === 'all') return '全校のみんな';
  if (s.target === 'class') {
    const p = String(s.target_value || '').split('-');
    return (formatClassLabel(p[0], p[1]) || s.target_value) + 'のみんな';
  }
  if (s.target === 'club') return s.target_value + 'のみんな';
  if (s.target === 'committee') return s.target_value + 'のみんな';
  return '全校のみんな';
}
function svQOptions(q) {
  if (q.question_type === 'scale' || q.type === 'scale') return ['1', '2', '3', '4', '5'];
  const raw = q.options;
  try {
    const o = typeof raw === 'string' ? JSON.parse(raw || '[]') : (raw || []);
    return Array.isArray(o) ? o.map(String) : [];
  } catch { return []; }
}
function svQRequired(q) {
  if (q.is_required === null || q.is_required === undefined) {
    if (q.required !== undefined) return !!q.required;
    return (q.question_type || q.type) !== 'text';
  }
  return !!q.is_required;
}
function svParseShowIf(raw) {
  if (!raw) return null;
  try {
    const v = typeof raw === 'string' ? JSON.parse(raw) : raw;
    if (v && Number.isInteger(v.q) && typeof v.option === 'string') return v;
  } catch (e) {}
  return null;
}
function svScaleLabels(q) {
  try {
    const v = typeof q.scale_labels === 'string' ? JSON.parse(q.scale_labels || '[]') : (q.scaleLabels || q.scale_labels || []);
    return [v[0] || '', v[1] || ''];
  } catch (e) { return ['', '']; }
}
function svSavedNote(at) {
  if (!at) return '';
  const d = new Date(at);
  return '自動保存しました ' + d.getHours() + ':' + String(d.getMinutes()).padStart(2, '0');
}

function renderSurveyList(container) {
  if(!SURVEY_ENABLED){container.innerHTML='<div class="p-3">'+surveyComingSoonHTML()+'</div>';return;}
  container.innerHTML =
    '<div class="bg-white border-b"><div class="px-4 py-3 flex items-center justify-between">' +
    '<h2 class="font-bold text-gray-800 flex items-center gap-2"><i class="fas fa-poll text-green-700"></i>アンケート</h2>' +
    (svIsStaff() ? '<button onclick="openNewSurveyModal()" class="' + POST_BTN_CLASS + '"><i class="fas fa-plus mr-1"></i>新しく作る</button>' : '') +
    '</div><div class="sub-nav">' +
    '<button class="sub-nav-btn active" onclick="switchSurveyTab(\'open\',this)">回答受付中</button>' +
    '<button class="sub-nav-btn" onclick="switchSurveyTab(\'closed\',this)">終了したもの</button>' +
    '</div></div><div class="p-3" id="survey-list">' + loadingHTML('アンケートを読み込み中…') + '</div>';
  loadSurveys('open');
}

function switchSurveyTab(tab, btn, cid) {
  window._surveyStatus = tab;
  if (currentTab === 'notice') setSubHash(tab === 'closed' ? 'survey-closed' : 'survey');
  document.querySelectorAll('.sub-nav-btn').forEach(b => {
    if ((b.getAttribute('onclick') || '').includes('switchSurveyTab')) b.classList.remove('active');
  });
  btn.classList.add('active');
  delete _listHtmlCache['survey-list']; delete _listIdCache['survey-list'];
  const c = document.getElementById('survey-list');
  if (c) c.innerHTML = loadingHTML('アンケートを読み込み中…');
  loadSurveys(tab, cid || 'survey-list');
}

function closeSurvey(sid, btn) {
  if (!confirm('このアンケートの受付を終了しますか？')) return;
  btn.disabled = true;
  api('/api/surveys/' + sid + '/close', { method: 'POST' })
    .then(() => { toast('受付を終了しました', 'success'); loadSurveys(window._surveyStatus || 'open'); })
    .catch(e => { toast(japaneseError(e, '失敗しました'), 'error'); btn.disabled = false; });
}
function deleteSurvey(sid, btn) {
  if (!confirm('このアンケートを完全に削除しますか？（回答も全部消えます）')) return;
  btn.disabled = true;
  api('/api/surveys/' + sid, { method: 'DELETE' })
    .then(() => { toast('削除しました', 'success'); loadSurveys('closed'); })
    .catch(e => { toast(japaneseError(e, '削除できませんでした'), 'error'); btn.disabled = false; });
}
async function svDuplicateSurvey(sid, btn) {
  btn.disabled = true;
  try {
    await api('/api/surveys/' + sid + '/duplicate', { method: 'POST' });
    toast('コピーして新しいアンケートを作りました', 'success');
    loadSurveys('open');
  } catch (e) { toast(japaneseError(e, 'コピーできませんでした'), 'error'); btn.disabled = false; }
}
function svShareLink(sid) {
  return location.origin + location.pathname + '#/notice/survey-' + sid;
}
async function svCopyShareLink(sid) {
  const url = svShareLink(sid);
  try {
    await navigator.clipboard.writeText(url);
    toast('回答リンクをコピーしました。貼って送れます', 'success');
  } catch (e) {
    prompt('このリンクをコピーしてください', url);
  }
}

async function loadSurveys(status, containerId, opts) {
  opts = opts || {};
  const c = document.getElementById(containerId || 'survey-list');
  if (!c) return;
  const listEl = document.getElementById('survey-list') || c;
  if (!opts.soft && !listEl.querySelector('.card')) listEl.innerHTML = loadingHTML('アンケートを読み込み中…');
  try {
    const r = await api('/api/surveys');
    const now = new Date();
    const surveys = (r.surveys || []).filter(s => {
      const expired = s.expires_at && toDate(s.expires_at) < now;
      return status === 'open' ? !expired : expired;
    });
    const isStaff = svIsStaff();
    const html = !surveys.length
      ? emptyHTML('fa-poll-h',
          status === 'open' ? '回答受付中のアンケートはありません' : '終了したアンケートはありません',
          status === 'open'
            ? (isStaff ? '上の「新しく作る」ボタンからアンケートを作れます。' : '新しいアンケートが始まると、ここに自動で表示されます。')
            : '終了したアンケートがここに表示されます。', '')
      : surveys.map(s => {
          const expired = s.expires_at && toDate(s.expires_at) < now;
          const answered = !!s.my_answer_count;
          const canManage = isStaff && (s.created_by === currentUser.id || svIsAdmin());
          return '<div class="card sv-card" data-new-id="survey-' + s.id + '"' + svThemeStyle(s.theme_color) + '>' +
            '<div class="sv-card-head"><h3>' + esc(s.title) + '</h3>' +
            '<span class="sv-badge ' + (expired ? 'is-closed' : answered ? 'is-done' : 'is-open') + '">' +
            (expired ? '終了' : answered ? '回答済み' : '受付中') + '</span></div>' +
            '<p class="sv-meta"><span class="sv-chip"><i class="fas fa-users"></i>' + esc(surveyTargetLabel(s)) + '</span>' +
            (s.is_anonymous ? '<span class="sv-chip is-gray"><i class="fas fa-user-secret"></i>匿名</span>' : '') +
            (s.allow_edit ? '<span class="sv-chip is-gray"><i class="fas fa-edit"></i>あとから直せる</span>' : '') +
            '<span>質問' + s.question_count + '問</span>' +
            '<span>回答 ' + (s.answer_count || 0) + '人</span>' +
            '<span>期限 ' + (s.expires_at ? formatRelative(s.expires_at) : 'なし') + '</span>' +
            '<span>作成 ' + esc(s.creator_name || '') + '</span></p>' +
            (s.description ? '<p class="sv-desc">' + esc(s.description) + '</p>' : '') +
            '<div class="sv-actions">' +
            (!answered && !expired ? '<button onclick="openSurveyAnswer(' + s.id + ')" class="' + POST_BTN_CLASS + ' sv-big-btn"><i class="fas fa-pen mr-1"></i>回答する</button>' : '') +
            (answered && s.allow_edit && !expired ? '<button onclick="openSurveyAnswer(' + s.id + ',true)" class="sv-sub-btn"><i class="fas fa-edit mr-1"></i>回答を直す</button>' : '') +
            (answered || isStaff ? '<button onclick="viewSurveyResult(' + s.id + ')" class="sv-sub-btn"><i class="fas fa-chart-bar mr-1"></i>結果を見る</button>' : '') +
            (isStaff && !expired ? '<button onclick="svCopyShareLink(' + s.id + ')" class="sv-sub-btn"><i class="fas fa-link mr-1"></i>リンクをコピー</button>' : '') +
            (canManage ? '<button onclick="svOpenSurveySettings(' + s.id + ')" class="sv-sub-btn"><i class="fas fa-cog mr-1"></i>設定</button>' : '') +
            (canManage ? '<button onclick="svDuplicateSurvey(' + s.id + ',this)" class="sv-sub-btn"><i class="fas fa-copy mr-1"></i>コピーして作る</button>' : '') +
            (canManage && !expired ? '<button onclick="closeSurvey(' + s.id + ',this)" class="sv-sub-btn is-danger">受付を終了</button>' : '') +
            (canManage && expired ? '<button onclick="deleteSurvey(' + s.id + ',this)" class="sv-sub-btn is-danger"><i class="fas fa-trash mr-1"></i>削除</button>' : '') +
            '</div></div>';
        }).join('');
    applyListUpdate(listEl, html, { force: !opts.soft, newLabel: '新しいアンケートがあります' });
  } catch (e) {
    showListError(listEl, e, function () { loadSurveys(status, containerId); }, opts);
  }
}

// ---------- 作成（質問カード・必須・セクション・分岐・テーマ・自動保存） ----------
function svDraftKey() { return 'sv-builder-draft-' + currentUser.id; }
function svAutosaveDraft() {
  try {
    const at = Date.now();
    sessionStorage.setItem(svDraftKey(), JSON.stringify({ draft: _svDraft, questions: surveyQuestions, at }));
    const el = document.getElementById('sv-autosave-note');
    if (el) el.textContent = svSavedNote(at) + '（このタブを開いている間は続きから作れます）';
  } catch (e) {}
}
function openNewSurveyModal() {
  surveyQuestions = [];
  _svDraft = { title: '', desc: '', expires: '', target: 'all', targetValue: '',
               theme: 'green', allowEdit: false, anonymous: false, thanks: '', restored: false };
  try {
    const saved = JSON.parse(sessionStorage.getItem(svDraftKey()) || 'null');
    if (saved && saved.draft && (saved.draft.title || (saved.questions || []).length)) {
      _svDraft = Object.assign(_svDraft, saved.draft, { restored: true });
      surveyQuestions = (saved.questions || []).map(q => Object.assign(svNewQuestion(q.type, q.options), q));
    }
  } catch (e) {}
  renderSurveyBuilder();
}
function svDiscardDraft() {
  try { sessionStorage.removeItem(svDraftKey());try{localStorage.removeItem(svDraftKey());}catch(e){}; } catch (e) {}
  surveyQuestions = [];
  _svDraft = { title: '', desc: '', expires: '', target: 'all', targetValue: '',
               theme: 'green', allowEdit: false, anonymous: false, thanks: '', restored: false };
  renderSurveyBuilder();
  toast('下書きを消して、最初からにしました', 'success');
}
function svApplySurveyTemplate(key) {
  svSyncDraft();
  const tpl = SV_SURVEY_TEMPLATES.find(t => t.key === key);
  if (!tpl) return;
  if ((_svDraft.title.trim() || surveyQuestions.length) && key !== 'blank' &&
      !confirm('今書いている内容を、テンプレートの内容に置きかえますか？')) return;
  const made = tpl.make();
  _svDraft.title = made.title;
  _svDraft.desc = made.desc;
  _svDraft.restored = false;
  surveyQuestions = made.questions;
  renderSurveyBuilder();
  svAutosaveDraft();
}
function svSyncDraft() {
  if (!_svDraft) return;
  const t = document.getElementById('sv-title'); if (t) _svDraft.title = t.value;
  const d = document.getElementById('sv-desc'); if (d) _svDraft.desc = d.value;
  const e = document.getElementById('sv-expires'); if (e) _svDraft.expires = e.value;
  const th = document.getElementById('sv-thanks'); if (th) _svDraft.thanks = th.value;
  const tv = document.getElementById('sv-target-value'); if (tv) _svDraft.targetValue = tv.value;
  document.querySelectorAll('.sv-q-text').forEach((el, i) => { if (surveyQuestions[i]) surveyQuestions[i].text = el.value; });
  document.querySelectorAll('.sv-q-help').forEach((el, i) => { if (surveyQuestions[i]) surveyQuestions[i].help = el.value; });
  document.querySelectorAll('.sv-q-section').forEach((el, i) => { if (surveyQuestions[i]) surveyQuestions[i].section = el.value; });
  document.querySelectorAll('.sv-opt-input').forEach(el => {
    const qi = +el.dataset.qi, oi = +el.dataset.oi;
    if (surveyQuestions[qi] && surveyQuestions[qi].options) surveyQuestions[qi].options[oi] = el.value;
  });
  document.querySelectorAll('.sv-scale-lo').forEach(el => { const q = surveyQuestions[+el.dataset.qi]; if (q) q.scaleLabels[0] = el.value; });
  document.querySelectorAll('.sv-scale-hi').forEach(el => { const q = surveyQuestions[+el.dataset.qi]; if (q) q.scaleLabels[1] = el.value; });
  svAutosaveDraft();
}
function svSetSetting(key, value) {
  svSyncDraft();
  _svDraft[key] = value;
  renderSurveyBuilder();
}
function svSetTheme(theme) { svSyncDraft(); _svDraft.theme = theme; renderSurveyBuilder(); }

function svTargetValueHTML() {
  const t = _svDraft.target;
  if (t === 'all') return '<p class="sv-help">学校のみんなが回答できます。</p>';
  const label = { class: 'どのクラス？', club: 'どの部活？', committee: 'どの委員会？' }[t];
  let opts = '';
  if (t === 'club') opts = CLUBS.map(o => '<option' + (_svDraft.targetValue === o ? ' selected' : '') + ' value="' + esc(o) + '">' + esc(o) + '</option>').join('');
  else if (t === 'committee') opts = COMMITTEES.map(o => '<option' + (_svDraft.targetValue === o ? ' selected' : '') + ' value="' + esc(o) + '">' + esc(o) + '</option>').join('');
  else opts = '<option value="">読み込み中…</option>';
  return '<label class="form-label">' + label + '</label>' +
    '<select id="sv-target-value" class="form-input sv-input" onchange="svSyncDraft();svRenderPreview()">' + opts + '</select>' +
    '<p class="sv-help">選んだ人たちだけに表示され、回答できます。</p>';
}
function svLoadClassOptions() {
  const sel = document.getElementById('sv-target-value');
  if (!sel || _svDraft.target !== 'class') return;
  fetch('/api/admin/classes').then(r => r.json()).then(r => {
    const classes = (r.classes || []).slice().sort((a, b) => classSortKey(a) - classSortKey(b));
    sel.innerHTML = classes.map(x => {
      const v = x.grade + '-' + x.class_num;
      return '<option value="' + v + '"' + (_svDraft.targetValue === v ? ' selected' : '') + '>' + esc(formatClassLabel(x.grade, x.class_num) || v) + '</option>';
    }).join('') || '<option value="">クラスが見つかりません</option>';
    if (!_svDraft.targetValue && classes.length) _svDraft.targetValue = classes[0].grade + '-' + classes[0].class_num;
    svRenderPreview();
  }).catch(() => { sel.innerHTML = '<option value="">読み込めませんでした</option>'; });
}
function svSetTarget(t) { svSyncDraft(); _svDraft.target = t; _svDraft.targetValue = ''; renderSurveyBuilder(); }
function svAddQuestion(tplKey) {
  svSyncDraft();
  const tpl = SV_TEMPLATES.find(t => t.key === tplKey) || SV_TEMPLATES[1];
  surveyQuestions.push(tpl.make());
  renderSurveyBuilder();
  setTimeout(() => {
    const els = document.querySelectorAll('.sv-q-text');
    const last = els[els.length - 1];
    if (last) { last.focus(); last.scrollIntoView({ behavior: 'smooth', block: 'center' }); }
  }, 50);
}
// 分岐の参照先がずれないよう、並び替え・削除・複製で番号を直す
function svFixBranches() {
  surveyQuestions.forEach((q, i) => {
    if (q.show_if && (q.show_if.q >= i || q.show_if.q < 0)) q.show_if = null;
  });
}
function svRemoveQuestion(i) {
  svSyncDraft();
  surveyQuestions.splice(i, 1);
  surveyQuestions.forEach(q => {
    if (!q.show_if) return;
    if (q.show_if.q === i) q.show_if = null;
    else if (q.show_if.q > i) q.show_if.q--;
  });
  svFixBranches();
  renderSurveyBuilder();
}
function svMoveQuestion(i, dir) {
  svSyncDraft();
  const j = i + dir;
  if (j < 0 || j >= surveyQuestions.length) return;
  [surveyQuestions[i], surveyQuestions[j]] = [surveyQuestions[j], surveyQuestions[i]];
  surveyQuestions.forEach(q => {
    if (!q.show_if) return;
    if (q.show_if.q === i) q.show_if.q = j;
    else if (q.show_if.q === j) q.show_if.q = i;
  });
  svFixBranches();
  renderSurveyBuilder();
}
function svDuplicateQuestion(i) {
  svSyncDraft();
  const q = surveyQuestions[i];
  const copy = JSON.parse(JSON.stringify(q));
  surveyQuestions.splice(i + 1, 0, copy);
  surveyQuestions.forEach((qq, idx) => {
    if (idx !== i + 1 && qq.show_if && qq.show_if.q > i) qq.show_if.q++;
  });
  svFixBranches();
  renderSurveyBuilder();
}
function svSetQType(i, type) {
  svSyncDraft();
  const q = surveyQuestions[i];
  q.type = type;
  if (type === 'text' || type === 'date') q.options = null;
  else if (type === 'scale') q.options = ['1', '2', '3', '4', '5'];
  else if (!q.options || q.options.length < 2 || q.options.every(o => ['1','2','3','4','5'].includes(o))) q.options = ['', ''];
  if (type === 'text' || type === 'date') q.required = false;
  renderSurveyBuilder();
}
function svToggleRequired(i, checked) {
  svSyncDraft();
  surveyQuestions[i].required = !!checked;
  renderSurveyBuilder();
}
function svSetBranch(i, value) {
  svSyncDraft();
  if (!value) surveyQuestions[i].show_if = null;
  else {
    const sep = value.indexOf('|');
    surveyQuestions[i].show_if = { q: +value.slice(0, sep), option: decodeURIComponent(value.slice(sep + 1)) };
  }
  renderSurveyBuilder();
}
function svAddOption(i) { svSyncDraft(); surveyQuestions[i].options.push(''); renderSurveyBuilder(); }
function svRemoveOption(i, oi) {
  svSyncDraft();
  if (surveyQuestions[i].options.length <= 2) { toast('選択肢は2つ以上必要です', 'error'); return; }
  surveyQuestions[i].options.splice(oi, 1);
  renderSurveyBuilder();
}
function svBranchOptionsHTML(q, i) {
  let opts = '<option value="">いつも表示する</option>';
  for (let j = 0; j < i; j++) {
    const ref = surveyQuestions[j];
    if (!['single', 'dropdown', 'scale'].includes(ref.type)) continue;
    (ref.options || []).filter(o => String(o).trim()).forEach(o => {
      const value = j + '|' + encodeURIComponent(o);
      const selected = q.show_if && q.show_if.q === j && q.show_if.option === o;
      opts += '<option value="' + esc(value) + '"' + (selected ? ' selected' : '') + '>' +
        '質問' + (j + 1) + 'で「' + esc(o) + '」を選んだときだけ</option>';
    });
  }
  return opts;
}
function svSwitchHTML(checked, onchange, label, help) {
  return '<label class="sv-switch-row"><span class="sv-switch-text"><strong>' + label + '</strong>' +
    (help ? '<small>' + help + '</small>' : '') + '</span>' +
    '<span class="sv-switch"><input type="checkbox"' + (checked ? ' checked' : '') +
    ' onchange="' + onchange + '"><span class="sv-switch-track"></span></span></label>';
}
function svQuestionEditorHTML(q, i) {
  const typeBtns = Object.keys(SV_TYPE_LABELS).map(t =>
    '<button type="button" class="sv-seg-btn' + (q.type === t ? ' active' : '') + '" onclick="svSetQType(' + i + ',\'' + t + '\')">' + SV_TYPE_LABELS[t] + '</button>').join('');
  let opts;
  if (q.type === 'text') {
    opts = '<p class="sv-help">回答する人が自由に文章を書きます。</p>';
  } else if (q.type === 'date') {
    opts = '<p class="sv-help">回答する人がカレンダーから日付を選びます。</p>';
  } else if (q.type === 'scale') {
    opts = '<div class="sv-scale-labels">' +
      '<label>1の意味<input class="form-input sv-input sv-scale-lo" data-qi="' + i + '" value="' + esc(q.scaleLabels[0]) + '" placeholder="例：よくない" oninput="svSyncDraft();svRenderPreview()"></label>' +
      '<label>5の意味<input class="form-input sv-input sv-scale-hi" data-qi="' + i + '" value="' + esc(q.scaleLabels[1]) + '" placeholder="例：とてもよい" oninput="svSyncDraft();svRenderPreview()"></label></div>';
  } else {
    opts = '<div class="sv-opts">' + (q.options || []).map((o, oi) =>
        '<div class="sv-opt-row"><span class="sv-opt-mark">' + (q.type === 'multiple' ? '□' : q.type === 'dropdown' ? '▾' : '○') + '</span>' +
        '<input class="form-input sv-input sv-opt-input" data-qi="' + i + '" data-oi="' + oi + '" value="' + esc(o) + '" placeholder="選択肢' + (oi + 1) + '" oninput="svSyncDraft();svRenderPreview()">' +
        '<button type="button" class="sv-icon-btn" title="選択肢を消す" onclick="svRemoveOption(' + i + ',' + oi + ')"><i class="fas fa-times"></i></button></div>').join('') +
      '<button type="button" class="sv-add-opt" onclick="svAddOption(' + i + ')"><i class="fas fa-plus mr-1"></i>選択肢を追加</button></div>';
  }
  return '<div class="sv-q-card">' +
    '<div class="sv-q-head"><span class="sv-q-num">質問' + (i + 1) + '</span>' +
    '<span class="sv-q-tools">' +
    '<button type="button" class="sv-icon-btn" title="上へ" onclick="svMoveQuestion(' + i + ',-1)"><i class="fas fa-arrow-up"></i></button>' +
    '<button type="button" class="sv-icon-btn" title="下へ" onclick="svMoveQuestion(' + i + ',1)"><i class="fas fa-arrow-down"></i></button>' +
    '<button type="button" class="sv-icon-btn" title="コピー" onclick="svDuplicateQuestion(' + i + ')"><i class="fas fa-copy"></i></button>' +
    '<button type="button" class="sv-icon-btn is-danger" title="消す" onclick="svRemoveQuestion(' + i + ')"><i class="fas fa-trash"></i></button>' +
    '</span></div>' +
    '<input class="form-input sv-input sv-q-section" value="' + esc(q.section) + '" placeholder="区切りの見出し（書かなくてもOK。例：部活動について）" oninput="svSyncDraft();svRenderPreview()">' +
    '<input class="form-input sv-input sv-q-text" value="' + esc(q.text) + '" placeholder="質問を書いてください（例：体育祭でやりたい種目は？）" oninput="svSyncDraft();svRenderPreview()">' +
    '<input class="form-input sv-input sv-q-help" value="' + esc(q.help) + '" placeholder="質問の説明（書かなくてもOK）" oninput="svSyncDraft();svRenderPreview()">' +
    '<div class="sv-seg">' + typeBtns + '</div>' + opts +
    '<div class="sv-q-foot">' +
    svSwitchHTML(q.required, 'svToggleRequired(' + i + ',this.checked)', '必須にする', '答えないと送れません') +
    (i > 0 ? '<label class="sv-branch-label">表示条件<select class="form-input sv-input" onchange="svSetBranch(' + i + ',this.value)">' +
      svBranchOptionsHTML(q, i) + '</select></label>' : '') +
    '</div></div>';
}

function svQuestionBodyPreviewHTML(q) {
  if (q.type === 'text') return '<div class="sv-preview-text">自由に書く' + (q.required ? '' : '（書かなくてもOK）') + '</div>';
  if (q.type === 'date') return '<input type="date" class="form-input sv-input" disabled>';
  if (q.type === 'dropdown') {
    return '<select class="form-input sv-input" disabled><option>選んでください</option>' +
      (q.options || []).filter(o => o.trim()).map(o => '<option>' + esc(o) + '</option>').join('') + '</select>';
  }
  if (q.type === 'scale') {
    return '<div class="sv-scale-row">' + [1, 2, 3, 4, 5].map(n =>
      '<span class="sv-scale-btn is-preview">' + n + '</span>').join('') + '</div>' +
      '<div class="sv-scale-ends"><span>' + esc(q.scaleLabels[0]) + '</span><span>' + esc(q.scaleLabels[1]) + '</span></div>';
  }
  return '<div class="sv-answer-opts">' + (q.options || []).filter(o => o.trim()).map(o =>
    '<div class="sv-answer-opt is-preview"><span class="sv-opt-mark">' + (q.type === 'multiple' ? '□' : '○') + '</span>' + esc(o) + '</div>').join('') + '</div>';
}
function svPreviewHTML() {
  const title = (_svDraft.title || '').trim() || '（タイトル未入力）';
  const targetName = surveyTargetLabel({ target: _svDraft.target, target_value: _svDraft.targetValue });
  let lastSection = null;
  const qs = surveyQuestions.map((q, i) => {
    let section = '';
    if (q.section.trim() && q.section.trim() !== lastSection) {
      section = '<div class="sv-section-head">' + esc(q.section.trim()) + '</div>';
      lastSection = q.section.trim();
    }
    const branch = q.show_if
      ? '<span class="sv-type-note is-branch">質問' + (q.show_if.q + 1) + 'で「' + esc(q.show_if.option) + '」のときだけ</span>' : '';
    return section + '<div class="sv-answer-card"><p class="sv-answer-q"><span class="sv-q-num">質問' + (i + 1) + '</span>' +
      esc(q.text.trim() || '（質問未入力）') +
      (q.required ? '<span class="sv-required-mark">*</span>' : '<span class="sv-type-note">任意</span>') +
      '<span class="sv-type-note">' + SV_TYPE_LABELS[q.type] + '</span>' + branch + '</p>' +
      (q.help.trim() ? '<p class="sv-q-help-text">' + esc(q.help.trim()) + '</p>' : '') +
      svQuestionBodyPreviewHTML(q) + '</div>';
  }).join('');
  return '<div class="sv-preview-head"><i class="fas fa-eye mr-1"></i>回答する人にはこう見えます</div>' +
    '<h3 class="sv-preview-title">' + esc(title) + '</h3>' +
    '<p class="sv-meta"><span class="sv-chip"><i class="fas fa-users"></i>' + esc(targetName) + '</span>' +
    (_svDraft.anonymous ? '<span class="sv-chip is-gray">匿名（だれが答えたか分かりません）</span>' : '') +
    '<span>質問' + surveyQuestions.length + '問</span>' +
    '<span>' + (_svDraft.allowEdit ? 'あとから直せます' : '1人1回だけ') + '</span>' +
    '<span>期限 ' + (_svDraft.expires ? esc(_svDraft.expires) : 'なし') + '</span></p>' +
    (_svDraft.desc.trim() ? '<p class="sv-desc">' + esc(_svDraft.desc) + '</p>' : '') +
    (qs || '<p class="sv-help">下のボタンから質問を追加してください。</p>');
}
function svRenderPreview() {
  const el = document.getElementById('sv-preview');
  if (el) { el.innerHTML = svPreviewHTML(); el.setAttribute('style', svThemeStyle(_svDraft.theme).slice(8, -1)); }
}

function renderSurveyBuilder() {
  const targetBtns = [['all', '全校'], ['class', 'クラス'], ['club', '部活'], ['committee', '委員会']].map(([v, l]) =>
    '<button type="button" class="sv-seg-btn' + (_svDraft.target === v ? ' active' : '') + '" onclick="svSetTarget(\'' + v + '\')">' + l + '</button>').join('');
  const tplBtns = SV_TEMPLATES.map(t =>
    '<button type="button" class="sv-tpl-btn" onclick="svAddQuestion(\'' + t.key + '\')"><i class="fas ' + t.icon + '"></i>' + t.label + '</button>').join('');
  const surveyTplBtns = SV_SURVEY_TEMPLATES.map(t =>
    '<button type="button" class="sv-tpl-btn is-survey" onclick="svApplySurveyTemplate(\'' + t.key + '\')"><i class="fas ' + t.icon + '"></i>' + t.label + '</button>').join('');
  const themeBtns = Object.keys(SV_THEMES).map(name => {
    const t = SV_THEMES[name];
    return '<button type="button" class="sv-theme-btn' + (_svDraft.theme === name ? ' active' : '') +
      '" title="' + t.label + '" aria-label="テーマ色 ' + t.label + '" style="background:' + t.accent +
      '" onclick="svSetTheme(\'' + name + '\')">' + (_svDraft.theme === name ? '<i class="fas fa-check"></i>' : '') + '</button>';
  }).join('');
  const body =
    '<div class="sv-builder"' + svThemeStyle(_svDraft.theme) + '>' +
    (_svDraft.restored ? '<div class="sv-restored-note"><i class="fas fa-history mr-1"></i>前回の下書きを復元しました。' +
      '<button type="button" class="sv-voters-btn" onclick="svDiscardDraft()">下書きを消して最初から</button></div>' : '') +
    '<div class="sv-field"><label class="form-label">テンプレートから作る</label>' +
    '<div class="sv-tpl-row">' + surveyTplBtns + '</div></div>' +
    '<div class="sv-field"><label class="form-label">タイトル <span class="text-red-500">*</span></label>' +
    '<input id="sv-title" class="form-input sv-input" placeholder="例：体育祭の種目について" value="' + esc(_svDraft.title) + '" oninput="svSyncDraft();svRenderPreview()"></div>' +
    '<div class="sv-field"><label class="form-label">説明（書かなくてもOK）</label>' +
    '<textarea id="sv-desc" class="form-input sv-input" rows="2" placeholder="なんのためのアンケートか書くと、答えやすくなります" oninput="svSyncDraft();svRenderPreview()">' + esc(_svDraft.desc) + '</textarea></div>' +
    '<div class="sv-field"><label class="form-label">だれに聞く？</label><div class="sv-seg sv-seg-lg">' + targetBtns + '</div>' +
    '<div id="sv-target-value-wrap">' + svTargetValueHTML() + '</div></div>' +
    '<div class="sv-field"><label class="form-label">回答の期限（書かなくてもOK）</label>' +
    '<input id="sv-expires" type="date" class="form-input sv-input" value="' + esc(_svDraft.expires) + '" onchange="svSyncDraft();svRenderPreview()"></div>' +
    '<div class="sv-field"><label class="form-label">テーマ色</label><div class="sv-theme-row">' + themeBtns + '</div></div>' +
    '<div class="sv-field sv-settings-box">' +
    svSwitchHTML(_svDraft.allowEdit, 'svSetSetting(\'allowEdit\',this.checked)', '回答をあとから直せるようにする', 'オフのときは1人1回だけ答えられます') +
    svSwitchHTML(_svDraft.anonymous, 'svSetSetting(\'anonymous\',this.checked)', '匿名にする', 'だれが答えたか、結果に名前が出ません') +
    '<label class="form-label" style="margin-top:10px">答えた人へのお礼メッセージ（書かなくてもOK）</label>' +
    '<input id="sv-thanks" class="form-input sv-input" placeholder="例：答えてくれてありがとう！結果は掲示板で知らせます" value="' + esc(_svDraft.thanks) + '" oninput="svSyncDraft()">' +
    '</div>' +
    '<div class="sv-field"><label class="form-label">質問</label>' +
    '<div class="sv-q-list">' + surveyQuestions.map(svQuestionEditorHTML).join('') + '</div>' +
    '<p class="sv-help">作りたい質問の種類を押すと追加されます。</p>' +
    '<div class="sv-tpl-row">' + tplBtns + '</div></div>' +
    '<p class="sv-autosave-note" id="sv-autosave-note"></p>' +
    '<div class="sv-preview" id="sv-preview"' + svThemeStyle(_svDraft.theme) + '>' + svPreviewHTML() + '</div>' +
    '</div>';
  showModal('アンケートを作る', body, [
    { label: 'キャンセル', className: 'border border-gray-300 text-gray-600 px-4 py-2 rounded-xl', action: closeModal },
    { label: 'この内容で作る', className: 'primary-btn px-6 py-2', action: submitNewSurvey },
  ]);
  svLoadClassOptions();
}

async function submitNewSurvey() {
  svSyncDraft();
  if (!_svDraft.title.trim()) { toast('タイトルを入力してください', 'error'); return; }
  if (_svDraft.target !== 'all' && !_svDraft.targetValue) { toast('対象を選んでください', 'error'); return; }
  if (!surveyQuestions.length) { toast('質問を1つ以上追加してください', 'error'); return; }
  for (let i = 0; i < surveyQuestions.length; i++) {
    const q = surveyQuestions[i];
    if (!q.text.trim()) { toast('質問' + (i + 1) + 'の文章を入力してください', 'error'); return; }
    if (['single', 'multiple', 'dropdown'].includes(q.type)) {
      q.options = (q.options || []).map(o => o.trim()).filter(Boolean);
      if (q.options.length < 2) { toast('質問' + (i + 1) + 'の選択肢を2つ以上入力してください', 'error'); return; }
      if (new Set(q.options).size !== q.options.length) { toast('質問' + (i + 1) + 'に同じ選択肢があります', 'error'); return; }
    }
    if (q.show_if) {
      const ref = surveyQuestions[q.show_if.q];
      if (!ref || !(ref.options || []).map(o => o.trim()).includes(q.show_if.option)) {
        toast('質問' + (i + 1) + 'の表示条件を見直してください', 'error'); return;
      }
    }
  }
  let created;
  try {
    created = await api('/api/surveys', {
      method: 'POST',
      body: {
        title: _svDraft.title.trim(),
        description: _svDraft.desc.trim() || null,
        questions: surveyQuestions.map(q => ({
          text: q.text.trim(), type: q.type,
          options: ['text', 'date'].includes(q.type) ? null : q.options,
          is_required: q.required ? 1 : 0,
          help_text: q.help.trim() || null,
          section_title: q.section.trim() || null,
          show_if: q.show_if || null,
          scale_labels: q.type === 'scale' ? q.scaleLabels : null,
        })),
        expires_at: _svDraft.expires ? new Date(_svDraft.expires + 'T23:59:59+09:00').toISOString() : null,
        target: _svDraft.target,
        target_value: _svDraft.target !== 'all' ? _svDraft.targetValue : null,
        theme_color: _svDraft.theme,
        allow_edit: _svDraft.allowEdit ? 1 : 0,
        is_anonymous: _svDraft.anonymous ? 1 : 0,
        thanks_message: _svDraft.thanks.trim() || null,
      },
    });
  } catch (e) { toast(japaneseError(e, '作れませんでした'), 'error'); return; }
  try { sessionStorage.removeItem(svDraftKey());try{localStorage.removeItem(svDraftKey());}catch(e){}; } catch (e) {}
  closeModal();
  toast('アンケートを作りました！', 'success');
  loadSurveys('open');
  if (created && created.survey_id) {
    setTimeout(() => {
      showModal('アンケートを作りました',
        '<div class="sv-confirm"><div class="sv-confirm-icon"><i class="fas fa-check"></i></div>' +
        '<p>回答リンクをコピーして、連絡やメッセージに貼って送れます。</p>' +
        '<p class="sv-share-url">' + esc(svShareLink(created.survey_id)) + '</p></div>',
        [
          { label: 'リンクをコピー', className: 'primary-btn px-6 py-2', action: () => svCopyShareLink(created.survey_id) },
          { label: '閉じる', className: 'border border-gray-300 text-gray-600 px-4 py-2 rounded-xl', action: closeModal },
        ]);
    }, 60);
  }
}

// 設定だけ編集（質問は変えないので回答が消えない）
async function svOpenSurveySettings(sid) {
  try {
    const r = await api('/api/surveys/' + sid);
    const s = r.survey;
    const themeOpts = Object.keys(SV_THEMES).map(name =>
      '<option value="' + name + '"' + ((s.theme_color || 'green') === name ? ' selected' : '') + '>' + SV_THEMES[name].label + '</option>').join('');
    const expires = s.expires_at ? String(s.expires_at).slice(0, 10) : '';
    const body = '<div class="sv-builder">' +
      '<div class="sv-field"><label class="form-label">タイトル</label>' +
      '<input id="svs-title" class="form-input sv-input" value="' + esc(s.title) + '"></div>' +
      '<div class="sv-field"><label class="form-label">説明</label>' +
      '<textarea id="svs-desc" class="form-input sv-input" rows="2">' + esc(s.description || '') + '</textarea></div>' +
      '<div class="sv-field"><label class="form-label">回答の期限（空にすると期限なし）</label>' +
      '<input id="svs-expires" type="date" class="form-input sv-input" value="' + esc(expires) + '"></div>' +
      '<div class="sv-field"><label class="form-label">テーマ色</label>' +
      '<select id="svs-theme" class="form-input sv-input">' + themeOpts + '</select></div>' +
      '<div class="sv-field sv-settings-box">' +
      svSwitchHTML(!!s.allow_edit, '', '回答をあとから直せるようにする', 'オフのときは1人1回だけ') +
      svSwitchHTML(!!s.is_anonymous, '', '匿名にする', '結果に名前が出ません') +
      '<label class="form-label" style="margin-top:10px">お礼メッセージ</label>' +
      '<input id="svs-thanks" class="form-input sv-input" value="' + esc(s.thanks_message || '') + '"></div>' +
      '<p class="sv-help">質問の内容はここでは変えられません（答えた人の回答を守るためです）。質問を変えたいときは「コピーして作る」を使ってください。</p></div>';
    // スイッチにIDを付ける
    const bodyWithIds = body
      .replace('onchange=""', 'id="svs-allow-edit"')
      .replace('onchange=""', 'id="svs-anonymous"');
    showModal('アンケートの設定', bodyWithIds, [
      { label: 'キャンセル', className: 'border border-gray-300 text-gray-600 px-4 py-2 rounded-xl', action: closeModal },
      { label: '保存する', className: 'primary-btn px-6 py-2', action: async () => {
        const exp = document.getElementById('svs-expires').value;
        try {
          await api('/api/surveys/' + sid, { method: 'PUT', body: {
            title: document.getElementById('svs-title').value.trim(),
            description: document.getElementById('svs-desc').value.trim() || null,
            expires_at: exp ? new Date(exp + 'T23:59:59+09:00').toISOString() : null,
            target: s.target, target_value: s.target_value,
            theme_color: document.getElementById('svs-theme').value,
            allow_edit: document.getElementById('svs-allow-edit').checked ? 1 : 0,
            is_anonymous: document.getElementById('svs-anonymous').checked ? 1 : 0,
            thanks_message: document.getElementById('svs-thanks').value.trim() || null,
          } });
          closeModal();
          toast('設定を保存しました', 'success');
          loadSurveys(window._surveyStatus || 'open');
        } catch (e) { toast(japaneseError(e, '保存できませんでした'), 'error'); }
      } },
    ]);
  } catch (e) { toast(japaneseError(e, '読み込めませんでした'), 'error'); }
}

// ---------- 回答（分岐・必須・自動保存・確認画面） ----------
function svAnswerKey(sid) { return 'sv-answer-draft-' + sid + '-' + currentUser.id; }
function svAutosaveAnswer() {
  const st = _svAnswerState;
  if (!st) return;
  try {
    const at = Date.now();
    sessionStorage.setItem(svAnswerKey(st.sid), JSON.stringify({ answers: st.answers, at }));
    const el = document.getElementById('sv-answer-saved');
    if (el) el.textContent = svSavedNote(at);
  } catch (e) {}
}
async function openSurveyAnswer(sid, edit) {
  try {
    const r = await api('/api/surveys/' + sid);
    const answered = r.myAnswers && r.myAnswers.length;
    if (answered && !r.survey.allow_edit) { toast('もう回答済みです（1人1回だけです）', 'error'); return; }
    const answers = {};
    (r.myAnswers || []).forEach(a => {
      try { answers[a.question_id] = JSON.parse(a.answer); } catch (e) { answers[a.question_id] = a.answer; }
    });
    let restored = false;
    try {
      const saved = JSON.parse(sessionStorage.getItem(svAnswerKey(sid)) || 'null');
      if (saved && saved.answers && Object.keys(saved.answers).length) {
        Object.assign(answers, saved.answers);
        restored = true;
      }
    } catch (e) {}
    _svAnswerState = { sid, survey: r.survey, questions: r.questions || [], answers,
                       tried: false, editing: !!answered, restored };
    renderSurveyAnswer();
  } catch (e) { toast(japaneseError(e, '読み込めませんでした'), 'error'); }
}
function svVisibleQuestions() {
  const st = _svAnswerState;
  return st.questions.map((q, i) => {
    const cond = svParseShowIf(q.show_if);
    if (!cond) return true;
    const ref = st.questions[cond.q];
    if (!ref) return true;
    const v = st.answers[ref.id];
    const vals = Array.isArray(v) ? v.map(String) : (v ? [String(v)] : []);
    return vals.includes(cond.option);
  });
}
function svAnswerValueDone(q) {
  const v = _svAnswerState.answers[q.id];
  if (Array.isArray(v)) return v.length > 0;
  return String(v || '').trim() !== '';
}
function svAnswerProgress() {
  const st = _svAnswerState;
  const visible = svVisibleQuestions();
  const required = st.questions.filter((q, i) => visible[i] && svQRequired(q));
  const done = required.filter(svAnswerValueDone).length;
  return { done, total: required.length, missing: required.filter(q => !svAnswerValueDone(q)), visible };
}
function svUpdateProgressUI() {
  const p = svAnswerProgress();
  const pct = p.total ? Math.round((p.done / p.total) * 100) : 100;
  const bar = document.getElementById('sv-progress-fill');
  if (bar) bar.style.width = pct + '%';
  const txt = document.getElementById('sv-progress-text');
  if (txt) txt.textContent = p.total - p.done > 0 ? 'あと' + (p.total - p.done) + '問' : '全部答えました！';
}
function svPickOption(qid, value) {
  const st = _svAnswerState;
  const q = st.questions.find(x => x.id === qid);
  if (!q) return;
  if (q.question_type === 'multiple') {
    const cur = Array.isArray(st.answers[qid]) ? [...st.answers[qid]] : [];
    const idx = cur.indexOf(value);
    if (idx >= 0) cur.splice(idx, 1); else cur.push(value);
    st.answers[qid] = cur;
  } else {
    st.answers[qid] = [value];
  }
  svAutosaveAnswer();
  renderSurveyAnswer(true);
}
function svSetTextAnswer(qid, value) {
  _svAnswerState.answers[qid] = value;
  svAutosaveAnswer();
  svUpdateProgressUI();
}
function svSetDropdown(qid, value) {
  _svAnswerState.answers[qid] = value ? [value] : [];
  svAutosaveAnswer();
  renderSurveyAnswer(true);
}

function renderSurveyAnswer(keepScroll) {
  const st = _svAnswerState;
  const s = st.survey;
  const p = svAnswerProgress();
  const pct = p.total ? Math.round((p.done / p.total) * 100) : 100;
  const scrollY = keepScroll ? (document.querySelector('#modal-body')?.scrollTop || 0) : 0;
  let visibleNum = 0;
  let lastSection = null;
  const qHtml = st.questions.map((q, i) => {
    if (!p.visible[i]) return '';
    visibleNum++;
    const required = svQRequired(q);
    const missing = required && !svAnswerValueDone(q);
    let section = '';
    const sec = (q.section_title || '').trim();
    if (sec && sec !== lastSection) {
      section = '<div class="sv-section-head">' + esc(sec) + '</div>';
      lastSection = sec;
    }
    let body;
    if (q.question_type === 'text') {
      body = '<textarea class="form-input sv-input" rows="3" placeholder="自由に書いてください' +
        (required ? '' : '（書かなくても送れます）') + '" oninput="svSetTextAnswer(' + q.id + ',this.value)">' +
        esc(st.answers[q.id] || '') + '</textarea>';
    } else if (q.question_type === 'date') {
      body = '<input type="date" class="form-input sv-input" value="' + esc(st.answers[q.id] || '') +
        '" onchange="svSetTextAnswer(' + q.id + ',this.value)">';
    } else if (q.question_type === 'dropdown') {
      const selected = (Array.isArray(st.answers[q.id]) ? st.answers[q.id] : [])[0] || '';
      body = '<select class="form-input sv-input" onchange="svSetDropdown(' + q.id + ',this.value)">' +
        '<option value="">選んでください</option>' +
        svQOptions(q).map(o => '<option value="' + esc(o) + '"' + (selected === o ? ' selected' : '') + '>' + esc(o) + '</option>').join('') +
        '</select>';
    } else if (q.question_type === 'scale') {
      const selected = (Array.isArray(st.answers[q.id]) ? st.answers[q.id] : []).map(String);
      const labels = svScaleLabels(q);
      body = '<div class="sv-scale-row">' + [1, 2, 3, 4, 5].map(n => {
        const on = selected.includes(String(n));
        return '<button type="button" class="sv-scale-btn' + (on ? ' selected' : '') +
          '" onclick="svPickOption(' + q.id + ',\'' + n + '\')">' + n + '</button>';
      }).join('') + '</div>' +
        '<div class="sv-scale-ends"><span>' + esc(labels[0]) + '</span><span>' + esc(labels[1]) + '</span></div>';
    } else {
      const selected = Array.isArray(st.answers[q.id]) ? st.answers[q.id] : [];
      body = '<div class="sv-answer-opts">' + svQOptions(q).map(o => {
        const on = selected.includes(o);
        return '<button type="button" class="sv-answer-opt' + (on ? ' selected' : '') + '" ' +
          'onclick="svPickOption(' + q.id + ',' + JSON.stringify(String(o)).replace(/"/g, '&quot;') + ')">' +
          '<span class="sv-opt-mark">' + (on ? '<i class="fas fa-check"></i>' : (q.question_type === 'multiple' ? '□' : '○')) + '</span>' +
          '<span>' + esc(o) + '</span></button>';
      }).join('') + '</div>';
    }
    return section + '<div class="sv-answer-card' + (missing && st.tried ? ' is-missing' : '') + '" id="sv-q-' + q.id + '">' +
      '<p class="sv-answer-q"><span class="sv-q-num">質問' + visibleNum + '</span>' + esc(q.question_text || q.text) +
      (required ? '<span class="sv-required-mark">*</span>' : '<span class="sv-type-note">任意</span>') +
      '<span class="sv-type-note">' + SV_TYPE_LABELS[q.question_type] + '</span></p>' +
      (q.help_text ? '<p class="sv-q-help-text">' + esc(q.help_text) + '</p>' : '') +
      body + (missing && st.tried ? '<p class="sv-missing-note">まだ答えていません</p>' : '') + '</div>';
  }).join('');
  const body =
    '<div' + svThemeStyle(s.theme_color) + '>' +
    '<p class="sv-meta"><span class="sv-chip"><i class="fas fa-users"></i>' + esc(surveyTargetLabel(s)) + '</span>' +
    (s.is_anonymous ? '<span class="sv-chip is-gray">匿名（名前は出ません）</span>' : '') +
    '<span>' + (s.allow_edit ? 'あとから直せます' : '1人1回だけ') + '</span>' +
    (st.editing ? '<span>前の回答を直しています</span>' : '') + '</p>' +
    (s.description ? '<p class="sv-desc">' + esc(s.description) + '</p>' : '') +
    (st.restored ? '<p class="sv-help"><i class="fas fa-history mr-1"></i>前回の途中から再開しています。</p>' : '') +
    '<div class="sv-progress"><div class="sv-progress-bar"><div id="sv-progress-fill" style="width:' + pct + '%"></div></div>' +
    '<span id="sv-progress-text">' + (p.total - p.done > 0 ? 'あと' + (p.total - p.done) + '問' : '全部答えました！') + '</span></div>' +
    '<p class="sv-autosave-note" id="sv-answer-saved"></p>' +
    '<div class="sv-answer-list">' + qHtml + '</div></div>';
  showModal(s.title, body, [
    { label: 'キャンセル', className: 'border border-gray-300 text-gray-600 px-4 py-2 rounded-xl', action: closeModal },
    { label: st.editing ? '直した回答を送る' : '回答を送る', className: 'primary-btn px-6 py-2',
      action: () => submitSurveyAnswer(st.sid, st.questions) },
  ]);
  if (keepScroll) {
    const mb = document.querySelector('#modal-body');
    if (mb) mb.scrollTop = scrollY;
  }
}

async function submitSurveyAnswer(sid, qs) {
  const st = _svAnswerState;
  const p = svAnswerProgress();
  if (p.missing.length) {
    st.tried = true;
    renderSurveyAnswer(true);
    toast('まだ答えていない質問が' + p.missing.length + '問あります', 'error');
    setTimeout(() => {
      const el = document.getElementById('sv-q-' + p.missing[0].id);
      if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }, 60);
    return;
  }
  const answers = qs.map((q, i) => {
    if (!p.visible[i]) return null;
    const v = st.answers[q.id];
    if (['text', 'date'].includes(q.question_type)) {
      return { question_id: q.id, answer: String(v || '').trim() };
    }
    return { question_id: q.id, answer: Array.isArray(v) ? v : [] };
  }).filter(Boolean);
  let result;
  try { result = await api('/api/surveys/' + sid + '/answers', { method: 'POST', body: { answers } }); }
  catch (e) { toast(japaneseError(e, '送れませんでした'), 'error'); return; }
  try { sessionStorage.removeItem(svAnswerKey(sid)); localStorage.removeItem(svAnswerKey(sid)); } catch (e) {}
  const s = st.survey;
  loadSurveys(window._surveyStatus || 'open');
  const thanks = (result && result.thanks_message) || s.thanks_message ||
    '答えてくれてありがとう！回答を受け付けました。';
  const actions = [];
  if (s.allow_edit) {
    actions.push({ label: '回答を直す', className: 'sv-sub-btn',
                   action: () => openSurveyAnswer(sid, true) });
  }
  actions.push({ label: '閉じる', className: 'primary-btn px-6 py-2', action: closeModal });
  showModal('回答を受け付けました',
    '<div class="sv-confirm"' + svThemeStyle(s.theme_color) + '>' +
    '<div class="sv-confirm-icon"><i class="fas fa-check"></i></div>' +
    '<p class="sv-confirm-title">' + esc(s.title) + '</p>' +
    '<p>' + esc(thanks) + '</p>' +
    '<p class="sv-help">' + (s.allow_edit
      ? '気が変わったら、あとから回答を直せます。'
      : 'このアンケートは1人1回だけなので、回答は直せません。') + '</p></div>',
    actions);
}

// ---------- 結果（概要グラフ・個別・リアルタイム・CSV/Excel） ----------
function svToggleVoters(btn) {
  const el = btn.nextElementSibling;
  if (el) el.classList.toggle('hidden');
}
function svFormatAnswer(q, value) {
  if (Array.isArray(value)) return value.join('、');
  return String(value ?? '');
}
function svResultRowsForExport(r) {
  const lines = [['アンケート', r.survey.title], ['回答者数', r.totalRespondents],
    ['対象者数', r.targetCount ?? ''], ['回答率(%)', r.responseRate ?? ''],
    ['匿名', r.survey.is_anonymous ? 'はい' : 'いいえ'], []];
  (r.results || []).forEach((res, i) => {
    const q = res.question;
    lines.push(['質問' + (i + 1), q.question_text || q.text]);
    if (res.average !== null && res.average !== undefined) lines.push(['平均（1〜5）', res.average]);
    if (q.question_type === 'text') {
      lines.push(['名前', '回答']);
      (res.answers || []).forEach(a => lines.push([a.user_name || '', a.answer || '']));
    } else {
      lines.push(['選択肢', '人数', '割合(%)', '選んだ人']);
      (res.answers || []).forEach(a => lines.push([
        a.answer, a.cnt, res.total ? Math.round((a.cnt / res.total) * 1000) / 10 : 0,
        (a.voters || []).map(v => v.user_name).join('、'),
      ]));
    }
    lines.push([]);
  });
  if ((r.classBreakdown || []).length) {
    lines.push(['クラス別'], ['クラス', '対象', '回答', '回答率(%)']);
    r.classBreakdown.forEach(c => lines.push([formatClassLabel(c.grade, c.class_num) || (c.grade + '-' + c.class_num), c.target, c.answered, c.rate ?? '']));
    lines.push([]);
  }
  if ((r.respondents || []).length) {
    lines.push(['個別回答']);
    lines.push(['名前', 'クラス'].concat((r.results || []).map((res, i) => '質問' + (i + 1))));
    r.respondents.forEach(person => {
      lines.push([person.user_name || '',
        person.grade ? (formatClassLabel(person.grade, person.class_num) || '') : '']
        .concat((r.results || []).map(res => svFormatAnswer(res.question, person.answers[res.question.id]))));
    });
  }
  return lines;
}
function svDownloadCSV() {
  const r = _svResultCache;
  if (!r) return;
  const cell = v => { let s = String(v ?? ''); if (/^[\t\r ]*[=+\-@|%]/.test(s)) s = "'" + s; return '"' + s.replace(/"/g, '""') + '"'; };
  const csv = '﻿' + svResultRowsForExport(r).map(row => row.map(cell).join(',')).join('\r\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  a.download = 'アンケート結果_' + String(r.survey.title || 'survey').replace(/[\\/:*?"<>|]/g, '_') + '.csv';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}
function svDownloadExcel() {
  const r = _svResultCache;
  if (!r) return;
  const rows = svResultRowsForExport(r).map(row =>
    '<tr>' + row.map(v => '<td>' + esc(String(v ?? '')) + '</td>').join('') + '</tr>').join('');
  const html = '<html xmlns:x="urn:schemas-microsoft-com:office:excel"><head><meta charset="UTF-8"></head>' +
    '<body><table border="1">' + rows + '</table></body></html>';
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob(['﻿' + html], { type: 'application/vnd.ms-excel;charset=utf-8' }));
  a.download = 'アンケート結果_' + String(r.survey.title || 'survey').replace(/[\\/:*?"<>|]/g, '_') + '.xls';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  toast('Excelファイルを保存しました', 'success');
}
function svDonutHTML(rate) {
  const pct = Math.max(0, Math.min(100, rate ?? 0));
  const c = 2 * Math.PI * 34;
  const filled = c * pct / 100;
  return '<div class="sv-donut"><svg viewBox="0 0 84 84" width="96" height="96">' +
    '<circle cx="42" cy="42" r="34" fill="none" stroke="#e2e8f0" stroke-width="11"></circle>' +
    '<circle cx="42" cy="42" r="34" fill="none" stroke="var(--sv-accent,#40916c)" stroke-width="11" ' +
    'stroke-linecap="round" stroke-dasharray="' + filled + ' ' + c + '" transform="rotate(-90 42 42)"></circle>' +
    '<text x="42" y="47" text-anchor="middle" font-size="17" font-weight="800" fill="var(--sv-dark,#1b4332)">' + pct + '%</text>' +
    '</svg><span>回答率</span></div>';
}
function svSetResultTab(tab) {
  _svResultTab = tab;
  svRenderResults(true);
}
function svToggleResultAuto() {
  _svResultAuto = !_svResultAuto;
  svRenderResults(true);
  toast(_svResultAuto ? '30秒ごとに自動で更新します' : '自動更新を止めました', 'success');
}
async function svRefreshResult(silent) {
  const r = _svResultCache;
  if (!r) return;
  try {
    _svResultCache = await api('/api/surveys/' + r.survey.id + '/results');
    _svResultUpdatedAt = new Date();
    svRenderResults(true);
    if (!silent) toast('最新の結果に更新しました', 'success');
  } catch (e) {
    if (!silent) toast(japaneseError(e, '更新できませんでした'), 'error');
  }
}
function svStartResultTimer() {
  if (_svResultTimer) clearInterval(_svResultTimer);
  _svResultTimer = setInterval(() => {
    const overlay = document.getElementById('modal-overlay');
    if (!overlay || overlay.classList.contains('hidden') || !_svResultCache) {
      clearInterval(_svResultTimer);
      _svResultTimer = null;
      return;
    }
    if (_svResultAuto) svRefreshResult(true);
  }, 30000);
}
function svRenderResults(keepScroll) {
  const r = _svResultCache;
  if (!r) return;
  const s = r.survey;
  const scrollY = keepScroll ? (document.querySelector('#modal-body')?.scrollTop || 0) : 0;
  const updated = _svResultUpdatedAt
    ? _svResultUpdatedAt.getHours() + ':' + String(_svResultUpdatedAt.getMinutes()).padStart(2, '0') +
      ':' + String(_svResultUpdatedAt.getSeconds()).padStart(2, '0')
    : '';
  let html = '<div class="sv-results"' + svThemeStyle(s.theme_color) + '>' +
    '<p class="sv-meta"><span class="sv-chip"><i class="fas fa-users"></i>' + esc(surveyTargetLabel(s)) + '</span>' +
    (s.is_anonymous ? '<span class="sv-chip is-gray">匿名（名前は出ません）</span>' : '') +
    (updated ? '<span>最終更新 ' + updated + '</span>' : '') + '</p>' +
    '<div class="sv-result-tools">' +
    '<button type="button" class="sv-sub-btn" onclick="svRefreshResult()"><i class="fas fa-sync-alt mr-1"></i>今すぐ更新</button>' +
    '<button type="button" class="sv-sub-btn" onclick="svToggleResultAuto()"><i class="fas fa-bolt mr-1"></i>自動更新 ' + (_svResultAuto ? 'ON' : 'OFF') + '</button>' +
    '<button type="button" class="sv-sub-btn" onclick="svDownloadCSV()"><i class="fas fa-file-csv mr-1"></i>CSVで保存</button>' +
    '<button type="button" class="sv-sub-btn" onclick="svDownloadExcel()"><i class="fas fa-file-excel mr-1"></i>Excelで保存</button>' +
    '</div>' +
    '<div class="sv-seg sv-seg-lg">' +
    '<button type="button" class="sv-seg-btn' + (_svResultTab === 'summary' ? ' active' : '') + '" onclick="svSetResultTab(\'summary\')">概要</button>' +
    '<button type="button" class="sv-seg-btn' + (_svResultTab === 'individual' ? ' active' : '') + '" onclick="svSetResultTab(\'individual\')">個別（' + (r.respondents || []).length + '人）</button>' +
    '</div>';

  if (_svResultTab === 'individual') {
    if (!(r.respondents || []).length) {
      html += '<p class="sv-help">まだ回答がありません</p>';
    } else {
      html += r.respondents.map(person =>
        '<div class="sv-result-card"><p class="sv-answer-q">' + esc(person.user_name || '') +
        (person.grade ? '<span class="sv-type-note">' + esc(formatClassLabel(person.grade, person.class_num) || '') + '</span>' : '') + '</p>' +
        (r.results || []).map((res, i) => {
          const v = svFormatAnswer(res.question, person.answers[res.question.id]);
          return '<div class="sv-individual-row"><span class="sv-q-num">質問' + (i + 1) + '</span>' +
            '<span class="sv-individual-q">' + esc(res.question.question_text || res.question.text) + '</span>' +
            '<strong>' + esc(v || '（未回答）') + '</strong></div>';
        }).join('') + '</div>'
      ).join('');
    }
    html += '</div>';
    showModal(s.title + ' の結果', html, [
      { label: '閉じる', className: 'border border-gray-300 text-gray-600 px-4 py-2 rounded-xl', action: closeModal },
    ]);
    if (keepScroll) { const mb = document.querySelector('#modal-body'); if (mb) mb.scrollTop = scrollY; }
    return;
  }

  html += '<div class="sv-summary">' +
    (r.responseRate !== null && r.responseRate !== undefined ? svDonutHTML(r.responseRate) : '') +
    '<div class="sv-summary-card"><span class="sv-summary-num">' + r.totalRespondents + '人</span><span>回答した人</span></div>' +
    (r.targetCount !== null && r.targetCount !== undefined
      ? '<div class="sv-summary-card"><span class="sv-summary-num">' + r.targetCount + '人</span><span>対象の人</span></div>' +
        '<div class="sv-summary-card"><span class="sv-summary-num">あと' + (r.unansweredCount ?? 0) + '人</span><span>まだ答えていない人</span></div>'
      : '') +
    '</div>';
  if ((r.classBreakdown || []).length > 1) {
    html += '<div class="sv-result-card"><p class="sv-answer-q">クラス別の回答率</p>' +
      r.classBreakdown.map(c => {
        const pct = c.rate ?? 0;
        return '<div class="sv-bar-row"><div class="sv-bar-label"><span>' +
          esc(formatClassLabel(c.grade, c.class_num) || (c.grade + '-' + c.class_num)) + '</span>' +
          '<span>' + c.answered + '/' + c.target + '人（' + pct + '%）</span></div>' +
          '<div class="sv-bar"><div style="width:' + pct + '%"></div></div></div>';
      }).join('') + '</div>';
  }
  (r.results || []).forEach((res, i) => {
    const q = res.question;
    html += '<div class="sv-result-card"><p class="sv-answer-q"><span class="sv-q-num">質問' + (i + 1) + '</span>' +
      esc(q.question_text || q.text) +
      '<span class="sv-type-note">' + SV_TYPE_LABELS[q.question_type] + '・' + res.total + '人回答</span>' +
      (res.average !== null && res.average !== undefined
        ? '<span class="sv-average">平均 ' + res.average + ' / 5</span>' : '') + '</p>';
    if (q.question_type === 'text') {
      html += (res.answers || []).map(a =>
        '<div class="sv-text-answer"><span class="sv-text-name">' + esc(a.user_name || '') + '</span>' + esc(a.answer || '') + '</div>'
      ).join('') || '<p class="sv-help">まだ回答がありません</p>';
    } else {
      const max = Math.max(1, ...(res.answers || []).map(a => a.cnt));
      const labels = q.question_type === 'scale' ? svScaleLabels(q) : ['', ''];
      html += (res.answers || []).map(a => {
        const pct = res.total ? Math.round((a.cnt / res.total) * 1000) / 10 : 0;
        const width = Math.round((a.cnt / max) * 100);
        const label = q.question_type === 'scale'
          ? a.answer + (a.answer === '1' && labels[0] ? '（' + labels[0] + '）' : a.answer === '5' && labels[1] ? '（' + labels[1] + '）' : '')
          : a.answer;
        const voters = (a.voters || []).length
          ? '<button type="button" class="sv-voters-btn" onclick="svToggleVoters(this)">選んだ人を見る（' + a.voters.length + '人）</button>' +
            '<div class="sv-voters hidden">' + a.voters.map(v => '<span>' + esc(v.user_name) + '</span>').join('') + '</div>'
          : '';
        return '<div class="sv-bar-row"><div class="sv-bar-label"><span>' + esc(label) + '</span>' +
          '<span><strong>' + a.cnt + '人</strong>（' + pct + '%）</span></div>' +
          '<div class="sv-bar"><div style="width:' + width + '%"></div></div>' + voters + '</div>';
      }).join('') || '<p class="sv-help">まだ回答がありません</p>';
    }
    html += '</div>';
  });
  html += '</div>';
  showModal(s.title + ' の結果', html, [
    { label: '閉じる', className: 'border border-gray-300 text-gray-600 px-4 py-2 rounded-xl', action: closeModal },
  ]);
  if (keepScroll) { const mb = document.querySelector('#modal-body'); if (mb) mb.scrollTop = scrollY; }
}
async function viewSurveyResult(sid) {
  try {
    _svResultCache = await api('/api/surveys/' + sid + '/results');
    _svResultTab = 'summary';
    _svResultAuto = true;
    _svResultUpdatedAt = new Date();
    svRenderResults(false);
    svStartResultTimer();
  } catch (e) { toast(japaneseError(e, '読み込めませんでした'), 'error'); }
}


// === Consultation ===
function renderConsult(container) {markNotifTypeRead('consult');
  container.innerHTML='<div class="bg-white border-b px-4 py-3 flex items-center justify-between"><h2 class="font-bold text-gray-800 flex items-center gap-2"><i class="fas fa-heart text-red-500"></i>相談所</h2><button onclick="openConsultModal()" class="'+POST_BTN_CLASS+'"><i class="fas fa-plus mr-1"></i>相談する</button></div><p class="screen-desc">相談は、選んだ先生にだけ届きます。名前を出すか、匿名にするか選べます（匿名なら先生に名前もIDも表示されません）。先生から返事が来て、返事はあなただけが見られます。</p><div class="p-3 space-y-3" id="consult-list">'+loadingHTML('相談を読み込み中…')+'</div>';
  loadConsultations();
}

async function loadConsultations(opts){opts=opts||{};const c=document.getElementById('consult-list');if(!c)return;if(!opts.soft&&!c.querySelector('.card'))c.innerHTML=loadingHTML('相談を読み込み中…');try{const r=await api('/api/questions/consultations');const isStaff=(currentUser.roles||[currentUser.role]).some(rr=>['admin','sub_admin','teacher'].includes(rr));
const html=!r.consultations.length?emptyHTML('fa-heart','まだ相談はありません',isStaff?'あなた宛ての相談が届くと、ここに自動で表示されます。':'右上の「相談する」から送ると、選んだ先生からの回答をここで確認できます。',''):r.consultations.map(cn=>'<div class="card p-4 mb-3" data-new-id="consult-'+cn.id+'"><div class="flex justify-between mb-2 text-xs text-gray-600"><span>'+(cn.is_anonymous?(isStaff?'匿名の生徒':'匿名の生徒（あなた）'):(cn.student_name?esc(cn.student_name):'あなた'))+' → '+esc(cn.teacher_name||'先生')+'</span><span>'+formatRelative(cn.created_at)+'</span></div><p class="text-gray-800 text-sm">'+esc(cn.content)+'</p>'+(cn.reply?'<div class="mt-2 pt-2 border-t border-red-100"><div class="flex items-center gap-2 text-xs text-red-600 font-semibold mb-1"><i class="fas fa-reply"></i>回答</div><p class="text-sm text-gray-700 bg-red-50 rounded-lg p-3">'+esc(cn.reply)+'</p></div>':'')+(isStaff&&!cn.reply?'<div class="mt-2 pt-2 border-t"><textarea id="reply-'+cn.id+'" class="form-input text-sm" rows="2" placeholder="回答を入力"></textarea><button onclick="replyConsult('+cn.id+')" class="mt-2 '+POST_BTN_CLASS+'"><i class="fas fa-paper-plane mr-1"></i>回答を送る</button></div>':'')+'</div>').join('');
applyListUpdate(c,html,{force:!opts.soft,newLabel:'相談所に新しい内容があります'});
}catch(e){showListError(c,e,function(){loadConsultations();},opts);}}
async function replyConsult(cid){const el=document.getElementById('reply-'+cid);const reply=el?.value.trim();if(!reply){toast('回答を入力してください','error');return;}try{await api('/api/questions/consultations/'+cid+'/reply',{method:'PUT',body:{reply}});toast('回答を送信しました','success');loadConsultations();}catch(e){toast(japaneseError(e,'送信失敗'),'error');}}

async function openConsultModal(){try{const r=await api('/api/messages/users');const teachers=r.users.filter(u=>u.role==='teacher'||(u.role==='admin'));const opts=teachers.map(u=>'<option value="'+u.id+'">'+esc(u.name)+'</option>').join('');showModal('新しい相談','<div class="space-y-4"><div class="bg-red-50 rounded-lg p-3 text-sm text-red-700"><i class="fas fa-info-circle mr-1"></i>相談は、選んだ先生にだけ届きます。名前を出すか、匿名にするか選べます（匿名なら先生に名前もIDも表示されません）。先生から返事が来て、返事はあなただけが見られます。</div><div><label class="form-label">相談する先生</label><select id="consult-teacher" class="form-input">'+opts+'</select></div><div><label class="form-label">内容</label><textarea id="consult-content" class="form-input" rows="4" placeholder="例: 進路について相談があります..."></textarea></div><label class="flex items-center gap-2 text-sm text-gray-700 cursor-pointer"><input type="checkbox" id="consult-anonymous" class="w-4 h-4">匿名で相談する（先生に名前が伝わりません）</label></div>',[{label:'キャンセル',className:'border border-gray-300 text-gray-600 px-4 py-2 rounded-xl',action:closeModal},{label:'送信',className:'bg-blue-600 hover:bg-blue-700 text-white px-6 py-2 rounded-xl font-semibold',action:submitConsult}]);}catch{toast('読み込めませんでした','error');}}
async function submitConsult(){const teacherId=parseInt(document.getElementById('consult-teacher').value);const content=document.getElementById('consult-content').value.trim();const isAnonymous=!!document.getElementById('consult-anonymous')?.checked;if(!content){toast('内容を入力してください','error');return;}try{await api('/api/questions/consultations',{method:'POST',body:{teacher_id:teacherId,content,is_anonymous:isAnonymous}});closeModal();toast('相談を送信しました','success');loadConsultations();}catch(e){toast(japaneseError(e,'送信失敗'),'error');}}
// === Settings ===
function renderSettings(container) {
  container.innerHTML='<div class="bg-white border-b px-4 py-3"><h2 class="font-bold text-gray-800 flex items-center gap-2"><i class="fas fa-cog text-gray-600"></i>設定</h2><p class="screen-desc" style="padding:6px 0 0">アカウント情報の確認、プロフィール・パスワードの変更、通知の受け取り設定ができます。</p></div><div class="p-4 space-y-4" id="settings-list">'+loadingHTML('設定を読み込み中…')+'</div>';
  loadSettings();
}

async function loadPendingChangesStatus(){const c=document.getElementById('pending-changes-status');if(!c)return;try{const r=await api('/api/auth/profile/changes');const pending=r.requests.filter((x)=>x.status==='pending');const approved=r.requests.filter((x)=>x.status==='approved');if(!pending.length&&!approved.length)return;let h='<div class="text-xs space-y-1 mt-2 p-2 bg-gray-50 rounded-lg">';if(pending.length)h+='<p class="text-orange-600"><i class="fas fa-clock mr-1"></i>承認待ち: '+pending.map((x)=>x.field_name).join('、')+'</p>';const seen=new Set();for(const a of approved){const fl={name:'名前',grade:'学年',class_num:'クラス',number:'番号',club:'部活動',committee:'委員会'}[a.field_name]||a.field_name;if(!seen.has(a.field_name)){seen.add(a.field_name);h+='<p class="text-green-600"><i class="fas fa-check-circle mr-1"></i>'+fl+'の変更が承認されました</p>';}}h+='</div>';c.innerHTML=h;}catch{}}

function syncToggleState(el){const on=el.classList.contains('on');el.setAttribute('aria-checked',on);const st=el.parentElement&&el.parentElement.querySelector('.toggle-state');if(st)st.textContent=on?'オン':'オフ';}
function toggleUsageGuide(){var c=document.getElementById('usage-guide-content');var t=document.getElementById('usage-guide-toggle');if(!c||!t)return;var isHidden=c.classList.contains('hidden');c.classList.toggle('hidden');t.textContent=isHidden?'[閉じる]':'[開く]';}

async function loadSettings(){const c=document.getElementById('settings-list');if(!c)return;const _isStaff0=(currentUser.roles||[currentUser.role]).some(rr=>['admin','sub_admin','teacher'].includes(rr));const _notifP=api('/api/auth/notification-settings').catch(()=>null);const _adminP=_isStaff0?api('/api/admin/settings').catch(()=>null):null;try{const r=await api('/api/auth/profile');const roles=currentUser.roles||[currentUser.role];const isStaff=roles.some(rr=>['admin','sub_admin','teacher'].includes(rr));const isAdmin=roles.includes('admin');c.innerHTML='<div class="settings-col"><div class="card p-4 settings-account-card"><h3 class="font-bold mb-3">アカウント情報</h3><div class="account-rows"><div class="account-row"><span class="account-label">名前</span><span class="account-value">'+esc(r.user.name)+'</span></div><div class="account-row"><span class="account-label">ログインID</span><span class="account-value">'+esc(r.user.login_id||'-')+'</span></div><div class="account-row"><span class="account-label">学年</span><span class="account-value">'+esc(r.user.grade||'-')+'</span></div><div class="account-row"><span class="account-label">クラス</span><span class="account-value">'+esc(r.user.class_num||'-')+'</span></div></div><div class="settings-actions"><button onclick="openProfileEdit()" class="settings-action-btn"><i class="fas fa-edit"></i>プロフィール編集</button><button onclick="openPasswordChange()" class="settings-action-btn"><i class="fas fa-key"></i>パスワード変更</button></div>'+(isStaff?'<div class="settings-danger-zone"><p class="settings-danger-note">セットアップをやり直すと、名前・担任クラス・教科の設定が消えて、初期設定画面から登録し直しになります。ログインID・パスワード・役職は変わりません。</p><button onclick="resetMySetup()" class="settings-action-btn settings-danger-btn"><i class="fas fa-undo"></i>セットアップをやり直す</button></div>':'<div id="pending-changes-status" class="mt-2"></div>')+'</div>'+(isStaff?'<div class="card p-4"><h3 class="font-bold mb-3">管理設定</h3><div id="admin-settings-content"><div class="skeleton h-12"></div></div></div>':'')+(isStaff?'<div class="card p-4 staff-section"><h3 class="font-bold mb-3"><i class="fas fa-user-shield mr-2 text-gray-500"></i>管理者・先生向け</h3><div class="test-card-inner"><h4 class="font-bold mb-2"><i class="fas fa-bolt mr-2 text-gray-500"></i>地震テスト（テスト用）</h4><p class="text-sm text-gray-600 mb-3">表示テストです。本物の警報ではありません。押すと全員の画面にテスト表示が出ます。</p><div class="settings-actions"><button onclick="testEarthquake(\'eew\')" class="test-btn"><i class="fas fa-bolt"></i>緊急地震速報テスト</button><button onclick="testEarthquake(\'info\')" class="test-btn"><i class="fas fa-wave-square"></i>地震情報テスト</button></div></div></div>':'')+'<div class="settings-logout-row">'+(isStaff?'<button onclick="renderAdmin(document.getElementById(\'tab-content\'))" class="settings-admin-btn"><i class="fas fa-shield-alt"></i>管理パネル</button>':'')+'<button onclick="logout()" class="settings-logout-btn"><i class="fas fa-sign-out-alt"></i>ログアウト</button></div></div><div class="settings-col">'+((roles.includes('admin')||roles.includes('sub_admin'))?'<div class="card p-4"><h3 class="font-bold mb-2"><i class="fas fa-comments mr-2 text-green-700"></i>運営管理者への連絡</h3><p class="text-sm text-gray-600 mb-3">困ったことや要望は、運営管理者と直接やり取りできます。</p><button onclick="contactOperator()" class="primary-btn"><i class="fas fa-paper-plane mr-1"></i>運営者メッセージを開く</button></div>':'<div class="card p-4"><h3 class="font-bold mb-2"><i class="fas fa-inbox mr-2 text-green-700"></i>意見箱</h3><p class="text-sm text-gray-600 mb-3">意見・要望・困ったことを運営管理者に送れます。見られるのは運営管理者とあなただけです。学校の先生・管理者には見えません。</p><button onclick="openOpinionBox()" class="primary-btn"><i class="fas fa-paper-plane mr-1"></i>意見箱を開く</button></div>')+'<div class="card p-4"><h3 class="font-bold mb-3">通知設定</h3><div id="notif-settings-content"><div class="skeleton h-12"></div></div></div>'+(isStaff?'<div class="card p-4"><h3 class="font-bold mb-3 text-green-700" style="cursor:pointer;user-select:none" onclick="toggleUsageGuide()"><i class="fas fa-book mr-2"></i>使い方 <span id="usage-guide-toggle" style="font-size:12px;color:#94a3b8">[開く]</span></h3><div id="usage-guide-content" class="hidden text-sm text-gray-600 space-y-3">:<div><h4 class="font-bold text-gray-700 mb-1">基本操作</h4><ul class="list-disc ml-4 space-y-1 text-xs"><li>メニューから各機能に移動します（PCは左側、スマホ・タブレットは下側）</li><li>部活動・委員会・クラスなどのタブは、入りきらないとき横にスクロールできます</li><li>各画面は自動で更新されます。新しい投稿は、更新しなくても表示されます</li><li>画面上部のヘッダーには現在時刻、WBGT（暑さ指数）、防災情報が表示されます</li><li>メニューの「通知」を選ぶと通知一覧が表示されます</li></ul></div><div><h4 class="font-bold text-gray-700 mb-1">初めてログインするときは</h4><ul class="list-disc ml-4 space-y-1 text-xs"><li>担任の先生からログインIDと初期パスワードをもらってください（招待コードが必要な場合もあります）</li><li>初回ログイン後は必ずパスワードを変更してください（設定＞パスワード変更）</li><li>自分の学年・クラス・番号が正しいか設定画面で確認してください。間違っていたら先生に修正を依頼してください</li><li>部活動や委員会に所属している場合は、設定画面のプロフィール編集から登録してください（先生の承認が必要です）</li><li>通知設定をオンにするとメニューの「通知」にバッジが表示されたりブラウザ通知が届くようになります</li></ul></div><div><h4 class="font-bold text-gray-700 mb-1">掲示板</h4><ul class="list-disc ml-4 space-y-1 text-xs"><li>学校全体に向けた連絡を投稿できます</li><li>管理者のみ投稿可能、全員が閲覧できます</li><li>投稿に画像（JPG/PNG/GIF/WebP）やPDFファイルを添付できます（1ファイル最大10MB）</li><li>投稿の公開期間は「明日〜最大2ヶ月」から選択できます</li><li>自分の投稿は削除ボタンから削除できます</li><li>投稿にリアクション（絵文字）をつけることができます</li><li>重要投稿は黄色いバッジが表示されます</li></ul></div><div><h4 class="font-bold text-gray-700 mb-1">学校連絡</h4><ul class="list-disc ml-4 space-y-1 text-xs"><li>先生から生徒へのお知らせを表示します</li><li>先生のみ投稿可能です</li><li>「連絡」「忘れ物」「アンケート」の3つのタブがあります</li><li>忘れ物タブでは落とし物の情報を共有でき、「私のです」ボタンで申請できます</li><li>アンケートタブは近日公開です（現在は使えません）</li></ul></div><div><h4 class="font-bold text-gray-700 mb-1">クラス</h4><ul class="list-disc ml-4 space-y-1 text-xs"><li>自分のクラス専用の掲示板です</li><li>クラスメイト同士で連絡を取り合えます</li><li>先生のみ投稿可能です</li><li>学年・クラスを切り替えて閲覧できます（先生のみ全クラス閲覧可）</li></ul></div><div><h4 class="font-bold text-gray-700 mb-1">委員会</h4><ul class="list-disc ml-4 space-y-1 text-xs"><li>自分の委員会のメンバー専用の連絡スペースです</li><li>委員長・副委員長のみ投稿可能です</li><li>先生も投稿・閲覧できます</li><li>委員会ごとにタブで切り替えられます</li><li>体育委員会の場合は「用具確認」タブで点検ツールが使えます</li></ul></div><div><h4 class="font-bold text-gray-700 mb-1">部活動</h4><ul class="list-disc ml-4 space-y-1 text-xs"><li>各部活の活動報告や連絡用スペースです</li><li>部長・副部長のみ投稿可能です</li><li>先生も投稿・閲覧できます</li><li>部活ごとにタブで切り替えられます</li></ul></div><div><h4 class="font-bold text-gray-700 mb-1">アンケート（近日公開）</h4><ul class="list-disc ml-4 space-y-1 text-xs"><li>アンケート機能は近日公開です。現在は作成・回答・結果確認とも使えません</li><li>公開されたら、先生がアンケートを作成し、対象の生徒が回答できるようになります</li></ul></div><div><h4 class="font-bold text-gray-700 mb-1">質問</h4><ul class="list-disc ml-4 space-y-1 text-xs"><li>質問は、部長・副部長・委員長・副委員長・生徒会の人に届きます（先生・管理者も確認できます）。あなたの名前も伝わります（匿名ではありません）。返事は「送った質問」で、あなただけが見られます。</li><li>「自分への質問」「送った質問」「すべての質問（先生用）」のタブがあります</li><li>相手が回答すると通知が届きます</li></ul></div><div><h4 class="font-bold text-gray-700 mb-1">メッセージ</h4><ul class="list-disc ml-4 space-y-1 text-xs"><li>生徒が送れるのは、先生・管理者だけです。グループは先生・管理者が入っているものだけ作れます。あなたの名前は相手・メンバー全員に伝わります。返事はメンバーだけが見られます。</li><li>新しいメッセージがあると下部ナビの「メッセージ」にバッジが表示されます</li><li>グループ作成・退出が可能です</li><li>未読メッセージは青い丸数字で表示されます</li></ul></div><div><h4 class="font-bold text-gray-700 mb-1">部長チャット</h4><ul class="list-disc ml-4 space-y-1 text-xs"><li>部長・委員長専用の連絡チャットです</li><li>先生も参加できます</li><li>各役職の代表者同士の連絡に使用します</li></ul></div><div><h4 class="font-bold text-gray-700 mb-1">相談所</h4><ul class="list-disc ml-4 space-y-1 text-xs"><li>相談は、選んだ先生にだけ届きます。名前を出すか、匿名にするか選べます（匿名なら先生に名前もIDも表示されません）。先生から返事が来て、返事はあなただけが見られます。</li></ul></div><div><h4 class="font-bold text-gray-700 mb-1">通知</h4><ul class="list-disc ml-4 space-y-1 text-xs"><li>受信した通知の一覧が表示されます</li><li>設定画面で受け取る通知の種類をオン/オフできます</li><li>プッシュ通知をオンにするとブラウザ通知が表示されます</li><li>リマインダー：指定した日時に自分宛ての通知を作成できます</li><li>未読通知は下部ナビの「通知」に赤いバッジで表示されます</li></ul></div><div><h4 class="font-bold text-gray-700 mb-1">プロフィール・アカウント</h4><ul class="list-disc ml-4 space-y-1 text-xs"><li>プロフィール編集で名前・部活動・委員会・自己紹介・アバター写真を変更できます</li><li>生徒の場合、名前・学年・クラス・番号・部活動・委員会の変更は先生の承認が必要です</li><li>パスワードは設定画面から変更できます</li><li>ログインIDは変更できません</li><li>アバターは絵文字から選択できます</li></ul></div><div><h4 class="font-bold text-gray-700 mb-1">管理画面（先生/管理者用）</h4><ul class="list-disc ml-4 space-y-1 text-xs"><li>設定画面から「管理パネル」ボタンで管理画面に移動できます</li><li>権限管理：ユーザーのロール（役割）を追加・削除できます</li><li>招待コード：新規登録用の招待コードを発行できます</li><li>承認待ち：生徒のプロフィール変更リクエストを承認/却下できます</li><li>統計：ユーザー数・学年別・ロール別・部活・委員会の統計が表示されます</li><li>診断：システムの稼働状況をチェックできます（DB・外部API等）</li><li>TV表示：委員会・部活動の投稿をフルスクリーンで表示できます（30秒自動更新）</li><li>ユーザー管理：ユーザーの編集・パスワード変更・停止・削除ができます</li><li>投稿管理：全投稿の一覧表示・削除ができます</li><li>一括生成：年度+組+番号で生徒アカウントを一括作成できます</li><li>通知配信：全ユーザーに一斉通知を送信できます</li><li>地震テスト：設定画面の「緊急地震速報テスト」「地震情報テスト」で表示テストができます（先生・管理者のみ。全員の画面にテスト表示が出ます）</li></ul></div><div><h4 class="font-bold text-gray-700 mb-1">気象・防災情報</h4><ul class="list-disc ml-4 space-y-1 text-xs"><li>ヘッダー下部にWBGT（暑さ指数）と防災情報が常時表示されます</li><li>WBGTはOpen-Meteoから直接取得、色分けで危険度を表示します</li><li>防災情報は気象庁の警報APIから自動取得します</li><li>レベル2以上の警報が発令されると防災バーが色分け表示されます</li><li>レベル3以上の警報はブラウザ通知でもお知らせします</li><li>天気予報モーダルでは今日・明日の天気、降水確率、気温が確認できます</li><li>防災バーをタップすると天気予報の詳細が表示されます</li></ul></div><div><h4 class="font-bold text-gray-700 mb-1">TV表示モード</h4><ul class="list-disc ml-4 space-y-1 text-xs"><li>管理画面から「TV表示」を選択するとフルスクリーン表示になります</li><li>左側に委員会連絡、右側に部活動連絡が表示されます（2カラム）</li><li>30秒おきに自動更新されます</li><li>画面上部に現在時刻が表示されます</li><li>気象警報発令時は画面上部に赤い警告バナーが表示されます</li><li>天気・気温・WBGT情報も常時表示されます</li><li>iPad等をテレビにミラーリングして使用することを想定しています</li><li>右上の「閉じる」ボタンで通常画面に戻ります</li></ul></div><div><h4 class="font-bold text-gray-700 mb-1">体育点検（体育委員会専用）</h4><ul class="list-disc ml-4 space-y-1 text-xs"><li>体育委員会のメンバーのみ使用できる点検ツールです</li><li>委員会タブの「用具確認」タブからアクセスできます</li><li>各クラスの体育用具の状態を記録・確認できます</li><li>貸出・返却の記録も行えます</li></ul></div><div><h4 class="font-bold text-gray-700 mb-1">PWA（アプリとして使う）</h4><ul class="list-disc ml-4 space-y-1 text-xs"><li>対応ブラウザ（Chrome/Edge/Safari）では「アプリをインストール」ボタンからホーム画面に追加できます</li><li>インストールするとオフラインでも一部の機能が使えます</li><li>プッシュ通知を受け取るには、ブラウザの許可設定をオンにしてください</li><li>インストール後はアプリアイコンから直接起動できます</li></ul></div><div><h4 class="font-bold text-gray-700 mb-1">トラブルシューティング</h4><ul class="list-disc ml-4 space-y-1 text-xs"><li><b>ログインできない</b>：ID・パスワードの大文字小文字をご確認ください。パスワードを忘れた場合は先生にパスワードリセットを依頼してください。アカウントが停止されている可能性もあります。招待コードが使えない場合はコードの有効期限や入力間違いを確認してください</li><li><b>ログインはできるがすぐにログアウトする</b>：ブラウザのCookieとキャッシュを削除して再度ログインしてください。シークレットモードで試すと原因切り分けになります</li><li><b>ページが真っ白になる・何も表示されない</b>：ブラウザを最新版にアップデートしてください。設定画面の「アップデート」ボタンを押すか、ブラウザのキャッシュを削除して再読み込みしてください。広告ブロッカー拡張機能を一時的に無効にすると改善する場合があります</li><li><b>CSSが崩れる・レイアウトがおかしい</b>：画面を再読み込みしてください。それでもダメならアップデートを実行してください。スマホの画面回転をロックしている場合は一度解除してお試しください</li><li><b>文字化けする</b>：ブラウザの文字エンコーディング設定が「UTF-8」になっているか確認してください。アップデートで改善しない場合はブラウザの再起動をお試しください</li><li><b>投稿が反映されない</b>：権限があるか確認してください（先生/部長/委員長のみ投稿可能なセクションがあります）。通信環境の良い場所で再度お試しください。投稿内容に不適切な文字列が含まれていないか確認してください</li><li><b>投稿を誤って削除した</b>：現時点では削除した投稿を元に戻せません。先生に連絡して再投稿を依頼してください</li><li><b>画像がアップロードできない</b>：対応形式はJPG/PNG/GIF/WebP、1ファイル最大10MBまでです。ファイルサイズを圧縮してお試しください。ファイル名に特殊文字が含まれていないか確認してください</li><li><b>ファイルが添付できない</b>：対応形式はJPG/PNG/GIF/WebP/PDFです。1ファイル10MBを超えるファイルはアップロードできません。スマホの場合はギャラリーから直接選択してください</li><li><b>画像が表示されない</b>：通信環境の良い場所で再度お試しください。キャッシュが原因の場合、アップデートで解消します。プライベートブラウズモードでは表示が制限される場合があります</li><li><b>通知が来ない</b>：設定画面の「通知設定」で該当項目がオンになっているか確認してください。ブラウザのプッシュ通知許可がブロックされていないか確認してください。iOS Safariの場合は設定アプリ＞Safari＞通知から許可をオンにしてください。端末のサイレントモードやおやすみモードが原因の場合もあります</li><li><b>通知バッジが消えない</b>：全ての通知を開いて既読にするとバッジが消えます。それでも消えない場合は画面を再読み込みしてください</li><li><b>通知が多すぎる</b>：設定画面の「通知設定」で不要な通知をオフにできます。リマインダーの場合は削除ボタンで取り消せます</li><li><b>メッセージが送れない</b>：相手が存在するか確認してください。グループから退出している場合は送れません。メッセージ機能は同校のユーザーのみ利用可能です</li><li><b>メッセージの既読がつかない</b>：相手がまだメッセージを開いていない可能性があります。通信エラーの場合は再送してください</li><li><b>グループを作成/退出できない</b>：グループ名が空欄でないか確認してください。既に同じ名前のグループが存在する可能性があります。自分が唯一のメンバーの場合はグループを退出できません</li><li><b>アンケートが使えない</b>：アンケート機能は近日公開です。公開までお待ちください</li><li><b>自分のクラス/委員会/部活が表示されない</b>：ログインしているアカウントの学年・クラス・所属が正しいか設定画面で確認してください。間違っている場合は先生に修正を依頼してください。委員会や部活に所属していない場合は表示されません</li><li><b>ロール（役割）が正しくない</b>：設定画面で現在のロールを確認できます。間違っている場合は先生に修正を依頼してください。ロールの変更には管理者権限が必要です</li><li><b>先生なのに投稿できない・管理画面に入れない</b>：アカウントにteacherまたはadminロールが設定されているか確認してください。設定画面の「ログイン情報」セクションで現在のロールが表示されます。正しいロールがあるのに使えない場合は先生に連絡してください</li><li><b>生徒なのに管理画面や先生専用機能が見える</b>：ログアウトして再ログインしてください。それでも改善しない場合は先生に連絡してください</li><li><b>プロフィールが変更できない</b>：名前・学年・クラス・番号・部活動・委員会の変更は先生の承認が必要です。変更申請後、先生が承認するまでお待ちください。アバター（絵文字）と自己紹介は承認不要で即時変更できます</li><li><b>パスワードを変更したい</b>：設定画面の「パスワード変更」から現在のパスワードと新しいパスワードを入力して変更してください。パスワードを忘れた場合は先生にリセットを依頼してください</li><li><b>アバターが変更できない</b>：絵文字一覧からタップして選択し、「保存」ボタンを押してください。保存後に反映されない場合は画面を再読み込みしてください</li><li><b>WBGT（暑さ指数）が表示されない</b>：外部API（Open-Meteo）からデータを取得しているため、通信環境によっては表示に数秒かかります。それでも表示されない場合は時間をおいて再度お試しください</li><li><b>天気予報が表示されない/古いまま</b>：画面を再読み込みすると最新情報に更新されます。気象庁のAPIデータ更新タイミングによって最大1時間の遅延があります</li><li><b>防災情報（警報）が表示されない</b>：気象庁の警報APIから取得しています。埼玉県に警報が発令されていない場合は何も表示されません。発令中なのに表示されない場合は再読み込みしてください</li><li><b>天気予報モーダルが開かない</b>：防災バーをタップすると開きます。タップしても開かない場合は再読み込みしてください</li><li><b>TV表示で何も表示されない</b>：委員会・部活動に投稿が1件もない場合、空の状態になります。投稿を作成すると表示されます。自動更新（30秒）を待つか、再読み込みしてください</li><li><b>TV表示の自動更新が止まった</b>：画面をタップまたはクリックしてください。通信環境が不安定な場合は更新が停止することがあります。閉じて再度開き直してください</li><li><b>TV表示のレイアウトが崩れる</b>：ブラウザの表示倍率が100%になっているか確認してください。iPadの画面回転ロックを解除すると改善する場合があります</li><li><b>相談所に相談を投稿できない</b>：ログイン状態を確認してください。名前を出したくない場合は「匿名で相談する」にチェックしてください。先生の回答には時間がかかる場合があります</li><li><b>質問が送れない</b>：質問内容が空でないか確認してください。あなたの名前も相手に伝わるため、宛先が誰か確認してから送信してください</li><li><b>アプリが重い・動作が遅い</b>：ブラウザのキャッシュを削除してください。不要なタブを閉じてメモリを確保してください。端末の再起動で改善する場合があります。長期間使用しているとデータ蓄積で遅くなることがあります</li><li><b>バッテリー消費が激しい</b>：アプリは常時接続のため一定のバッテリー消費があります。使用しないときはブラウザのタブを閉じてください。プッシュ通知の受信間隔を長くすると改善する場合があります</li><li><b>PWA（アプリ）がインストールできない</b>：対応ブラウザ（Chrome/Edge/Safari）を使用してください。iOSの場合はSafariの共有ボタン＞「ホーム画面に追加」からインストールできます。Androidの場合はChromeのメニュー＞「アプリをインストール」からインストールできます。既にインストール済みの場合は重複してインストールできません</li><li><b>PWAでオフライン時に使えない</b>：オフライン対応は一部の画面のみです。掲示板の閲覧など限定的な機能のみ利用可能で、投稿やメッセージなどの通信が必要な機能はオフラインでは使えません</li><li><b>「アプリをインストール」ボタンが出てこない</b>：対応ブラウザでないか、既にインストール済みの可能性があります。iOS Safariでは一度インストールするとボタンは非表示になります</li><li><b>アップデート後に古い画面が残る</b>：「アップデート」ボタンを押して最新バージョンに更新してください。それでも改善しない場合はブラウザのキャッシュを完全に削除してください</li><li><b>サーバーエラー（500）が表示される</b>：サーバー側の一時的な問題です。時間をおいて再度お試しください。長時間続く場合は先生に報告してください</li><li><b>404エラーが表示される</b>：URLが正しいか確認してください。ブックマークが古い可能性があります。トップページから再度アクセスしてください</li><li><b>ネットワークエラーが頻発する</b>：Wi-Fiとモバイルデータ通信を切り替えてお試しください。ルーターの再起動で改善する場合があります。学校のWi-Fiに接続している場合はネットワーク管理者に相談してください</li><li><b>画面の表示が途中で止まる・ローディングが終わらない</b>：画面を再読み込みしてください。通信環境を確認してください。広告ブロッカーを無効にすると改善する場合があります</li><li><b>日時がずれて表示される</b>：端末の日時設定が正しいか確認してください。自動設定をオンにすると改善します</li><li><b>画面が更新されない</b>：各画面は自動で更新されます。表示が古いままの場合はブラウザの更新ボタンを押すかF5キーを押してください</li><li><b>画面下のタブが反応しない</b>：タブを正確にタップしてください。スマホの画面下部は誤操作を防ぐため反応が鈍い場合があります。少し上めをタップしてみてください</li><li><b>自分のブラウザや端末が対応しているか分からない</b>：推奨環境はGoogle Chrome（最新版）またはSafari（最新版）です。iOS 15以上、Android 10以上を推奨します。Internet Explorerや古いブラウザはサポート対象外です</li><li><b>エラーメッセージが表示された場合の対処</b>：エラー内容をスクリーンショットに保存してください。可能であればエラーコードや番号をメモしてください。先生または運営管理者にスクリーンショット付きで報告してください。報告時はいつ・どこで・何をしようとしたかも伝えてください</li><li><b>上記のいずれでも解決しない場合</b>：アップデートを実行してください。ブラウザのキャッシュを削除して再読み込みしてください。端末を再起動してください。それでも解決しない場合は<span onclick="contactOperator()" style="color:#2563eb;text-decoration:underline;cursor:pointer">運営管理者に連絡</span>してください（押すと運営管理者とのチャット・意見箱が開きます）</li></ul></div></div></div>':'')+'</div><div class="settings-footer flex items-center justify-center gap-3 py-4"><span class="text-xs text-gray-400">部活動黒板 v3.0</span><button onclick="forceUpdate()" class="text-xs text-blue-600 hover:underline"><i class="fas fa-sync-alt mr-1"></i>アップデート</button></div>';loadNotifSettings(_notifP);if(isStaff)loadAdminSettings(_adminP);if(!isStaff)loadPendingChangesStatus();}catch(e){showListError(c,e,function(){loadSettings();});}}

async function loadAdminSettings(prefetched){const c=document.getElementById('admin-settings-content');if(!c)return;try{const r=await (prefetched||api('/api/admin/settings'));if(!r)throw new Error('load failed');const s=r.settings;const isAdmin=(currentUser.roles||[currentUser.role]).includes('admin');c.innerHTML='<div class="space-y-2">'+[['teacher_can_users','先生がユーザー管理を表示'],['teacher_can_posts','先生が投稿管理を表示'],['teacher_can_bulk','先生が一括生成を表示'],['notif_self_default','リマインダーを標準で有効'],['show_system_status','システム状態を先生に表示'],['pe_checklist_enabled','体育委員会の用具確認を使う']].map(([k,lb])=>{const on=k==='pe_checklist_enabled'?s[k]!=='false':s[k]==='true';const canTogglePE=isAdmin||(currentUser.roles||[currentUser.role]).includes('sub_admin');const disabled=k==='pe_checklist_enabled'?!canTogglePE:(!isAdmin&&k.startsWith('teacher_'));return'<div class="toggle-row"><span class="text-sm '+(disabled?'text-gray-400':'text-gray-700')+'">'+lb+'</span><span class="toggle-wrap"><span class="toggle-state">'+(on?'オン':'オフ')+'</span><div class="toggle'+(on?' on':'')+(disabled?' opacity-50 cursor-not-allowed':'')+'" role="switch" aria-checked="'+on+'" aria-label="'+lb+'" '+(disabled?'':'onclick="toggleAdminSetting(\''+k+'\',this)"')+'></div></span></div>';}).join('')+'</div>'+(isAdmin?'<div class="mt-3 pt-3 border-t"><label class="form-label">直接編集期間</label><p class="text-xs text-gray-400 mb-2">期間中は生徒が承認なしでプロフィールを直接編集できます。期間外は承認リクエスト方式（常時送信可）</p><div class="flex gap-2 flex-wrap"><button onclick="setDeadlineOffset(600000)" class="chip-btn">10分</button><button onclick="setDeadlineOffset(1200000)" class="chip-btn">20分</button><button onclick="setDeadlineOffset(1800000)" class="chip-btn">30分</button><button onclick="setDeadlineOffset(3600000)" class="chip-btn">1時間</button><button onclick="clearDeadline()" class="chip-btn">直接編集を許可しない</button></div><div class="flex gap-2 mt-2 items-center"><input id="setting-deadline" type="datetime-local" class="form-input flex-1" value="'+(s.allow_changes_until?s.allow_changes_until.slice(0,16):'')+'"><button onclick="saveDeadline()" class="primary-btn whitespace-nowrap"><i class="fas fa-save mr-1"></i>保存</button></div></div>':'')+'<p class="text-xs text-gray-400 mt-2">※システム状態表示をONにすると、先生（管理者・副管理者・先生）のヘッダーにだけ稼働状況インジケーターが表示されます。生徒には表示されません</p>';}catch{c.innerHTML='<p class="text-sm text-gray-400">読み込めませんでした</p>';}}

async function saveDeadline(){const v=document.getElementById('setting-deadline').value;try{await api('/api/admin/settings',{method:'PUT',body:{settings:{allow_changes_until:v?new Date(v).toISOString():''}}});toast('保存しました','success');}catch(e){toast(japaneseError(e,'失敗'),'error');}}
function setDeadlineOffset(ms){const d=new Date(Date.now()+ms);d.setSeconds(0,0);const y=d.getFullYear();const m=String(d.getMonth()+1).padStart(2,'0');const day=String(d.getDate()).padStart(2,'0');const h=String(d.getHours()).padStart(2,'0');const min=String(d.getMinutes()).padStart(2,'0');document.getElementById('setting-deadline').value=y+'-'+m+'-'+day+'T'+h+':'+min;saveDeadline();}
function clearDeadline(){document.getElementById('setting-deadline').value='';saveDeadline();}

async function toggleAdminSetting(key,el){try{await api('/api/admin/settings',{method:'PUT',body:{settings:{[key]:!el.classList.contains('on')?true:false}}});el.classList.toggle('on');syncToggleState(el);toast('更新しました','success');}catch(e){toast('失敗','error');}}

let _sysStatusTimer=null;
function startSystemStatusMonitor(){if(!(currentUser.roles||[currentUser.role]).some(rr=>['admin','sub_admin','teacher'].includes(rr))){stopSystemStatusMonitor();return;}updateSystemStatus();if(_sysStatusTimer)clearInterval(_sysStatusTimer);_sysStatusTimer=setInterval(()=>{if(!document.hidden)updateSystemStatus();},300000);const badge=document.getElementById('system-status-badge');if(badge)badge.style.display='';}
function stopSystemStatusMonitor(){if(_sysStatusTimer){clearInterval(_sysStatusTimer);_sysStatusTimer=null;}const badge=document.getElementById('system-status-badge');if(badge)badge.style.display='none';}

async function loadNotifSettings(prefetched){const c=document.getElementById('notif-settings-content');if(!c)return;try{const ns=await (prefetched||api('/api/auth/notification-settings'));if(!ns)throw new Error('load failed');c.innerHTML='<div class="space-y-2">'+['push_enabled','disaster_enabled','club_post_enabled','committee_post_enabled','school_notice_enabled','message_enabled'].map(k=>{const lb={'push_enabled':'プッシュ通知','disaster_enabled':'防災情報','club_post_enabled':'部活投稿','committee_post_enabled':'委員会投稿','school_notice_enabled':'学校連絡','message_enabled':'メッセージ'}[k];const on=ns[k]===1||ns[k]===true;return'<div class="toggle-row"><span class="text-sm text-gray-700">'+lb+'</span><span class="toggle-wrap"><span class="toggle-state">'+(on?'オン':'オフ')+'</span><div class="toggle'+(on?' on':'')+'" role="switch" aria-checked="'+on+'" aria-label="'+lb+'" onclick="toggleNotifSetting(\''+k+'\',this)"></div></span></div>';}).join('')+'</div><div id="push-status" class="mt-3 text-sm text-gray-600 bg-gray-50 border border-gray-200 rounded-xl px-3 py-2">この端末の通知登録を確認中…</div><button onclick="testPush()" class="mt-2 w-full bg-blue-50 text-blue-600 border border-blue-200 py-2 rounded-xl text-sm font-semibold hover:bg-blue-100"><i class="fas fa-paper-plane mr-1"></i>この端末にテスト通知を送信</button><details class="notif-help"><summary>タブレットを閉じていても届く条件</summary><div class="mt-2 text-xs text-gray-500 space-y-1"><p>・iPad／iPhone：iPadOS／iOS 16.4以上で、Safariの共有ボタンから「ホーム画面に追加」し、そのアイコンから開いて通知を許可してください。Safariのタブのままでは届きません。</p><p>・Android：Chromeで通知を許可し、設定アプリでこのアプリ／Chromeの通知と「バッテリー最適化の対象外」を確認してください。</p><p>・電源オフ・Wi-Fiオフの間は届きません。つながったときにまとめて届きます（プッシュ通知の保持は通常の連絡が1日、防災が1時間まで。地震バナーの表示時間とは別です）。</p><p>・おやすみモード／集中モード中は音や表示が抑えられることがあります。</p></div></details>';renderPushStatus(ns);}catch{c.innerHTML='<p class="text-sm text-gray-400">読み込めませんでした</p>';}}

async function toggleNotifSetting(key,el){
  if(key==='push_enabled'){
    var turningOn=!el.classList.contains('on');
    if(turningOn){
      if(!('PushManager' in window)){showPushUnsupported();return;}
      requestPushPermission();
      return;
    }
    try{
      var reg=await navigator.serviceWorker.ready;
      var sub=await reg.pushManager.getSubscription();
      if(sub)await sub.unsubscribe();
    }catch{}
  }
  try{await api('/api/auth/notification-settings',{method:'PUT',body:{[key]:!el.classList.contains('on')}});el.classList.toggle('on');syncToggleState(el);toast('更新しました','success');}catch(e){toast('失敗','error');}
}



function openProfileEdit(){const u=currentUser;const isStaff=(u.roles||[u.role]).some(r=>['admin','sub_admin','teacher'].includes(r));const pendingFields=isStaff?'':'(変更には承認が必要です)';const clubVal=normClub(u.club);showModal('プロフィール編集','<div class="space-y-3"><div><label class="form-label">名前 '+pendingFields+'</label><input id="pe-name" type="text" class="form-input" value="'+esc(u.name)+'"></div><div><label class="form-label">部活動</label><select id="pe-club" class="form-input"><option value="">なし</option>'+CLUBS.map(c=>'<option value="'+c+'"'+(clubVal===c?' selected':'')+'>'+c+'</option>').join('')+'</select></div><div><label class="form-label">委員会</label><select id="pe-committee" class="form-input"><option value="">なし</option>'+COMMITTEES.map(c=>'<option value="'+c+'"'+(u.committee===c?' selected':'')+'>'+c+'</option>').join('')+'</select></div></div>',[{label:'キャンセル',className:'border border-gray-300 text-gray-600 px-4 py-2 rounded-xl',action:closeModal},{label:'保存',className:'bg-green-600 text-white px-6 py-2 rounded-xl font-semibold',action:submitProfileEdit}]);}

function openPasswordChange(){showModal('パスワード変更','<div class="space-y-3"><div><label class="form-label">現在のパスワード</label><input id="pw-current" type="password" class="form-input"></div><div><label class="form-label">新しいパスワード（8文字以上）</label><input id="pw-new" type="password" class="form-input" minlength="8" autocomplete="new-password"><p class="form-help">8文字以上で入力してください。</p></div><div><label class="form-label">新しいパスワード（確認）</label><input id="pw-confirm" type="password" class="form-input"></div></div>',[{label:'キャンセル',className:'border border-gray-300 text-gray-600 px-4 py-2 rounded-xl',action:closeModal},{label:'変更',className:'bg-orange-600 text-white px-6 py-2 rounded-xl font-semibold',action:submitPasswordChange}]);}
async function submitPasswordChange(){const cur=document.getElementById('pw-current').value;const nw=document.getElementById('pw-new').value;const cf=document.getElementById('pw-confirm').value;if(!cur||!nw){toast('すべて入力してください','error');return;}if(nw!==cf){toast('新しいパスワードが一致しません','error');return;}try{await api('/api/auth/password',{method:'POST',body:{current_password:cur,new_password:nw}});closeModal();toast('変更しました','success');}catch(e){toast(japaneseError(e,'失敗'),'error');}}

async function submitProfileEdit(){try{const name=document.getElementById('pe-name').value.trim();if(!name){toast('名前は必須','error');return;}const body={name,club:document.getElementById('pe-club').value.trim()||null,committee:document.getElementById('pe-committee').value.trim()||null};const r=await api('/api/auth/profile',{method:'PUT',body});closeModal();if(r.pending){toast('変更リクエストを送信しました（承認待ち）','info');}else{toast('保存しました','success');currentUser.name=body.name;loadSettings();updateHeader();}}catch(e){toast(japaneseError(e,'失敗'),'error');}}

// === PE Checklist ===
function renderPEChecklist(container) {
  window._peActive='pe_checklist';
  var roles=currentUser.roles||[currentUser.role];
  var isManager=roles.some(function(r){return ['admin','teacher','chairman','vice_chairman'].indexOf(r)>=0});
  var navDiv=document.createElement('div');
  navDiv.style.cssText='display:flex;gap:8px;margin-bottom:16px;flex-wrap:wrap';
  navDiv.innerHTML='<button class="sub-nav-btn active" data-pechecktab="check">点検</button><button class="sub-nav-btn" data-pechecktab="history">履歴</button><button class="sub-nav-btn" data-pechecktab="rentals">貸出</button>'+(isManager?'<button class="sub-nav-btn" data-pechecktab="manage" style="margin-left:auto">⚙管理</button>':'');
  navDiv.onclick=function(e){
    var btn=e.target.closest('[data-pechecktab]');
    if(!btn)return;
    [].forEach.call(navDiv.querySelectorAll('.sub-nav-btn'),function(b){b.classList.remove('active')});
    btn.classList.add('active');
    var tab=btn.getAttribute('data-pechecktab');
    if(tab==='check')loadPEChecklist();
    else if(tab==='history')loadPEChecklistHistory();
    else if(tab==='rentals')loadPERentals();
    else if(tab==='manage')loadPEManage();
  };
  container.textContent='';
  container.appendChild(navDiv);
  var contentDiv=document.createElement('div');
  contentDiv.id='pe-checklist-content';
  contentDiv.innerHTML='<div class="skeleton" style="height:128px;border-radius:8px;background:linear-gradient(90deg,#f0f4f8 25%,#e8ecef 50%,#f0f4f8 75%);background-size:200% 100%;animation:skeleton-loading 1.5s infinite"></div>';
  container.appendChild(contentDiv);
  loadPEChecklist();
}

async function loadPEChecklist(){var c=document.getElementById('pe-checklist-content');if(!c)return;try{var r=await api('/api/checklist/items');if(!r.items||!r.items.length){c.innerHTML='<div class="empty-state" style="text-align:center;padding:48px 24px;color:#95a5a6"><i class="fas fa-inbox" style="font-size:48px;margin-bottom:12px;display:block"></i><p>点検項目がありません。管理タブから追加してください</p></div>';return;}var total=r.items.length,ok=[],ng=[],uncheck=[];for(var i=0;i<total;i++){var st=r.items[i].status;if(st==='ok')ok.push(r.items[i]);else if(st==='ng')ng.push(r.items[i]);else uncheck.push(r.items[i]);}var items=[].concat(uncheck,ng,ok);var done=ok.length+ng.length,pct=total?Math.round(done/total*100):0;var h='<div style="background:white;border-radius:14px;padding:16px;margin-bottom:16px;box-shadow:0 2px 8px rgba(0,0,0,0.08)"><div style="display:flex;gap:8px;margin-bottom:10px;flex-wrap:wrap"><span style="font-size:12px;padding:3px 10px;border-radius:99px;background:#dcfce7;color:#16a34a;font-weight:600">✔ OK '+ok.length+'</span><span style="font-size:12px;padding:3px 10px;border-radius:99px;background:#fef2f2;color:#dc2626;font-weight:600">✗ NG '+ng.length+'</span><span style="font-size:12px;padding:3px 10px;border-radius:99px;background:#f3f4f6;color:#6b7280;font-weight:600">─ 未 '+uncheck.length+'</span></div><div style="display:flex;justify-content:space-between;font-size:12px;color:#6b7280;margin-bottom:4px"><span>点検進捗</span><span>完了 '+done+'/'+total+' ('+pct+'%)</span></div><div style="background:#e5e7eb;border-radius:99px;height:8px;overflow:hidden"><div style="background:#22c55e;width:'+pct+'%;height:100%;border-radius:99px;transition:width 0.3s"></div></div></div>';h+='<div style="display:flex;flex-direction:column;gap:8px">';for(var i=0;i<items.length;i++){var it=items[i];var s=it.status==='ok'?'✔ OK':it.status==='ng'?'✗ NG':'──';var sc=it.status==='ok'?'#16a34a':it.status==='ng'?'#dc2626':'#d1d5db';var bg=it.status==='ok'?'#f0fdf4':it.status==='ng'?'#fef2f2':'#ffffff';var bc=it.status==='ok'?'#bbf7d0':it.status==='ng'?'#fecaca':'#e5e7eb';var avail=it.total_count-(it.active_rentals||0);var lastInfo=it.last_checked?'<span style="font-size:11px;color:#9ca3af">'+esc(it.last_checker||'')+' | '+formatRelative(it.last_checked)+'</span>':'';h+='<div style="background:'+bg+';border:1px solid '+bc+';border-left:4px solid '+sc+';border-radius:12px;padding:14px"><div style="display:flex;justify-content:space-between;align-items:start;margin-bottom:6px"><div><span style="font-weight:bold;font-size:14px;color:#1f2937">'+esc(it.name)+'</span>'+(it.location?'<span style="font-size:11px;color:#9ca3af;margin-left:6px">📍'+esc(it.location)+'</span>':'')+'</div><span style="font-size:11px;padding:2px 10px;border-radius:99px;background:'+sc+';color:white;font-weight:600">'+s+'</span></div><div style="display:flex;gap:12px;font-size:12px;color:#6b7280;margin-bottom:8px;flex-wrap:wrap"><span>📦総数 '+it.total_count+'</span><span>📤貸出中 '+(it.active_rentals||0)+'</span><span>📥残り '+avail+'</span></div>'+lastInfo+'<div style="margin-top:8px;display:flex;gap:6px">'+(it.can_check?'<button onclick="checkPEItem('+it.id+',\'ok\')" style="flex:1;padding:6px 0;border:1px solid #22c55e;border-radius:8px;background:white;color:#16a34a;font-size:12px;font-weight:600;cursor:pointer">✔ OK</button><button onclick="checkPEItem('+it.id+',\'ng\')" style="flex:1;padding:6px 0;border:1px solid #ef4444;border-radius:8px;background:white;color:#dc2626;font-size:12px;font-weight:600;cursor:pointer">✗ NG</button>':'<span style="font-size:11px;color:#9ca3af">点検は体育委員専用</span>')+'</div></div>';}h+='</div>';c.innerHTML=h;}catch{c.innerHTML='<div class="empty-state" style="text-align:center;padding:48px 24px;color:#95a5a6"><i class="fas fa-exclamation-circle" style="font-size:48px;margin-bottom:12px;display:block"></i><p>読み込めませんでした</p></div>';}}async function checkPEItem(id,status){try{await api('/api/checklist/items/'+id+'/check',{method:'POST',body:{status}});toast('記録しました','success');loadPEChecklist();}catch(e){toast(japaneseError(e,'失敗'),'error');}}

async function loadPEManage(){var c=document.getElementById('pe-checklist-content');if(!c)return;try{var r=await api('/api/checklist/items');var h='<div style="margin-bottom:12px"><button class="pe-add-item-btn" style="background:#2d6a4f;color:white;padding:6px 16px;border:none;border-radius:99px;font-size:14px;font-weight:600;cursor:pointer"><i class="fas fa-plus" style="margin-right:4px"></i>項目を追加</button></div>';if(!r.items||!r.items.length){c.innerHTML=h+'<div class="empty-state" style="text-align:center;padding:48px 24px;color:#95a5a6"><i class="fas fa-inbox" style="font-size:48px;margin-bottom:12px;display:block"></i><p>項目がありません</p></div>';}else{h+='<div style="display:flex;flex-direction:column;gap:8px">';for(var i=0;i<r.items.length;i++){var it=r.items[i];h+='<div class="pe-manage-row" data-id="'+it.id+'" data-name="'+esc(it.name)+'" data-total="'+it.total_count+'" style="display:flex;align-items:center;justify-content:space-between;background:white;border-radius:14px;padding:12px 16px;box-shadow:0 2px 8px rgba(0,0,0,0.06)"><div><span style="font-weight:600;font-size:14px">'+esc(it.name)+'</span><span style="font-size:12px;color:#95a5a6;margin-left:8px">総数: '+it.total_count+'</span></div><div style="display:flex;gap:4px"><button class="pe-edit-item-btn" style="background:#2563eb;color:white;padding:4px 10px;border:none;border-radius:99px;font-size:11px;cursor:pointer">編集</button><button class="pe-del-item-btn" style="background:#ef4444;color:white;padding:4px 10px;border:none;border-radius:99px;font-size:11px;cursor:pointer">削除</button></div></div>';}h+='</div>';c.innerHTML=h;}c.onclick=function(e){var add=e.target.closest('.pe-add-item-btn');if(add){openPEAddItem();return;}var edit=e.target.closest('.pe-edit-item-btn');if(edit){var row=edit.closest('.pe-manage-row');if(row)openPEAddItem(parseInt(row.getAttribute('data-id')),row.getAttribute('data-name'),parseInt(row.getAttribute('data-total')));return;}var del=e.target.closest('.pe-del-item-btn');if(del){var row2=del.closest('.pe-manage-row');if(row2)deletePEItem(parseInt(row2.getAttribute('data-id')));return;}}; }catch{c.innerHTML='<div class="empty-state" style="text-align:center;padding:48px 24px;color:#95a5a6"><i class="fas fa-exclamation-circle" style="font-size:48px;margin-bottom:12px;display:block"></i><p>読み込めませんでした</p></div>';}}

function openPEAddItem(id,name,total){if(id){showModal('項目編集','<div class="space-y-4"><div><label class="form-label" style="display:block;font-size:13px;font-weight:600;color:#374151;margin-bottom:4px">名前</label><input id="pe-item-name" type="text" class="form-input" style="width:100%;padding:8px 12px;border:1px solid #d1d5db;border-radius:10px;font-size:14px" value="'+esc(name||'')+'"></div><div><label class="form-label" style="display:block;font-size:13px;font-weight:600;color:#374151;margin-bottom:4px">総数</label><input id="pe-item-total" type="number" class="form-input" style="width:100%;padding:8px 12px;border:1px solid #d1d5db;border-radius:10px;font-size:14px" value="'+(total||1)+'" min="1"></div></div>',[{label:'キャンセル',className:'border border-gray-300 text-gray-600 px-4 py-2 rounded-xl',action:closeModal},{label:'保存',className:'bg-blue-600 text-white px-6 py-2 rounded-xl font-semibold',action:function(){submitPEItem(id)}}]);}else{showModal('項目追加','<div class="space-y-4"><div><label class="form-label" style="display:block;font-size:13px;font-weight:600;color:#374151;margin-bottom:4px">名前</label><input id="pe-item-name" type="text" class="form-input" style="width:100%;padding:8px 12px;border:1px solid #d1d5db;border-radius:10px;font-size:14px" placeholder="例: バレーボール"></div><div><label class="form-label" style="display:block;font-size:13px;font-weight:600;color:#374151;margin-bottom:4px">総数</label><input id="pe-item-total" type="number" class="form-input" style="width:100%;padding:8px 12px;border:1px solid #d1d5db;border-radius:10px;font-size:14px" value="1" min="1"></div></div>',[{label:'キャンセル',className:'border border-gray-300 text-gray-600 px-4 py-2 rounded-xl',action:closeModal},{label:'追加',className:'bg-green-600 text-white px-6 py-2 rounded-xl font-semibold',action:function(){submitPEItem(null)}}]);}}

async function submitPEItem(id){var nm=document.getElementById('pe-item-name')?.value.trim();var tl=parseInt(document.getElementById('pe-item-total')?.value)||1;if(!nm){toast('名前が必要です','error');return;}try{if(id){await api('/api/checklist/items/'+id,{method:'PUT',body:{name:nm,total_count:tl}});toast('保存しました','success');}else{await api('/api/checklist/items',{method:'POST',body:{name:nm,total_count:tl}});toast('追加しました','success');}closeModal();loadPEManage();}catch(e){toast(japaneseError(e,'失敗'),'error');}}

async function deletePEItem(id){if(!confirm('削除しますか？'))return;try{await api('/api/checklist/items/'+id,{method:'DELETE'});toast('削除しました','success');loadPEManage();}catch(e){toast(japaneseError(e,'失敗'),'error');}}

async function loadPEChecklistHistory(){var c=document.getElementById('pe-checklist-content');if(!c)return;try{var r=await api('/api/checklist/history');if(!r.history||!r.history.length){c.innerHTML='<div class="empty-state" style="text-align:center;padding:48px 24px;color:#95a5a6"><i class="fas fa-history" style="font-size:48px;margin-bottom:12px;display:block"></i><p>履歴なし</p></div>';return;}c.innerHTML='<div style="display:flex;flex-direction:column;gap:8px">'+r.history.map(function(h){return '<div style="background:white;border-radius:14px;padding:12px;box-shadow:0 2px 8px rgba(0,0,0,0.06);display:flex;justify-content:space-between;align-items:center"><div><span style="font-size:14px;font-weight:600">'+esc(h.item_name)+'</span><span style="font-size:12px;color:#95a5a6;margin-left:8px">'+esc(h.checker_name)+'</span></div><div style="display:flex;align-items:center;gap:8px"><span style="font-size:12px;'+(h.status==='ok'?'color:green':'color:red')+'">'+h.status.toUpperCase()+'</span><span style="font-size:12px;color:#95a5a6">'+formatRelative(h.created_at)+'</span></div></div>';}).join('')+'</div>';c.onclick=null;}catch{}}

async function loadPERentals(){var c=document.getElementById('pe-checklist-content');if(!c)return;try{var r=await api('/api/checklist/rentals');var h='<div style="margin-bottom:12px"><button onclick="openRentalModal()" style="background:#2563eb;color:white;padding:6px 16px;border:none;border-radius:99px;font-size:14px;font-weight:600;cursor:pointer"><i class="fas fa-plus" style="margin-right:4px"></i>貸出登録</button></div>';if(!r.rentals||!r.rentals.length){c.innerHTML=h+'<div class="empty-state" style="text-align:center;padding:48px 24px;color:#95a5a6"><i class="fas fa-box" style="font-size:48px;margin-bottom:12px;display:block"></i><p>貸出履歴なし</p></div>';return;}h+='<div style="display:flex;flex-direction:column;gap:8px">'+r.rentals.map(function(rn){var avail=rn.total_count-rn.active_rentals;return '<div style="background:white;border-radius:14px;padding:12px;box-shadow:0 2px 8px rgba(0,0,0,0.06)"><div style="display:flex;justify-content:space-between"><span style="font-weight:600;font-size:14px">'+esc(rn.item_name)+'</span><span style="font-size:12px;'+(rn.returned_at?'color:green':'color:#ca8a04')+'">'+(rn.returned_at?'返却済':'貸出中')+'</span></div><p style="font-size:12px;color:#95a5a6">借: '+esc(rn.borrower_name)+' | '+formatRelative(rn.borrowed_at)+'</p><p style="font-size:11px;color:#6b7280;margin-bottom:4px"><span>総数 '+rn.total_count+'</span> | <span>貸出中 '+rn.active_rentals+'</span> | <span>残り '+avail+'</span></p>'+(rn.notes?'<p style="font-size:12px;color:#95a5a6;margin-top:4px">'+esc(rn.notes)+'</p>':'')+(!rn.returned_at?'<button class="pe-return-btn" data-id="'+rn.id+'" style="color:#2563eb;font-size:12px;margin-top:8px;background:none;border:none;cursor:pointer;text-decoration:underline">返却</button>':'<p style="font-size:12px;color:#95a5a6;margin-top:4px">返却: '+formatRelative(rn.returned_at)+'</p>')+'</div>';}).join('')+'</div>';c.innerHTML=h;c.onclick=function(e){var ret=e.target.closest('.pe-return-btn');if(ret){returnRental(parseInt(ret.getAttribute('data-id')));}};}catch{}}

async function openRentalModal(){try{const items=await api('/api/checklist/items');const users=await api('/api/messages/users');const iop=items.items.map(i=>'<option value="'+i.id+'">'+esc(i.name)+'</option>').join('');const uop=users.users.filter(function(u){return u.role==='student';}).map(u=>'<option value="'+u.id+'">'+esc(u.name)+'</option>').join('');showModal('貸出登録','<div class="space-y-4"><div><label class="form-label">備品</label><select id="rental-item" class="form-input">'+iop+'</select></div><div><label class="form-label">借りる人</label><select id="rental-borrower" class="form-input">'+uop+'</select></div><div><label class="form-label">メモ（任意）</label><input id="rental-notes" type="text" class="form-input"></div></div>',[{label:'キャンセル',className:'border border-gray-300 text-gray-600 px-4 py-2 rounded-xl',action:closeModal},{label:'登録',className:'bg-blue-600 text-white px-6 py-2 rounded-xl font-semibold',action:submitRental}]);}catch(e){toast('読み込めませんでした','error');}}

async function submitRental(){const i=parseInt(document.getElementById('rental-item').value);const b=parseInt(document.getElementById('rental-borrower').value);const n=document.getElementById('rental-notes').value.trim()||null;try{await api('/api/checklist/rentals',{method:'POST',body:{item_id:i,borrower_id:b,notes:n}});closeModal();toast('登録しました','success');loadPERentals();}catch(e){toast(japaneseError(e,'登録失敗'),'error');}}
async function returnRental(id){if(!confirm('返却しますか？'))return;try{await api('/api/checklist/rentals/'+id+'/return',{method:'POST'});toast('返却しました','success');loadPERentals();}catch(e){toast('返却失敗','error');}}

// === Admin ===
function renderAdmin(container) {
  const roles=currentUser.roles||[currentUser.role];
  const isAdmin=roles.includes('admin');
  const isStaff=roles.some(r=>['admin','sub_admin','teacher'].includes(r));
  if(!isStaff){container.innerHTML='<div class="empty-state"><i class="fas fa-lock"></i><p>管理者のみアクセス可能</p></div>';return;}
  if(isAdmin){renderAdminFull(container);}else{renderAdminTeacher(container);}
}

async function renderAdminTeacher(container){
  try{const sr=await api('/api/admin/settings');const s=sr.settings||{};let tabs='<button onclick="switchAdminTab(\'users\',this)" class="sub-nav-btn active">ユーザー管理</button><button onclick="switchAdminTab(\'roles\',this)" class="sub-nav-btn">権限管理</button><button onclick="switchAdminTab(\'tokens\',this)" class="sub-nav-btn">招待コード</button><button onclick="switchAdminTab(\'profile\',this)" class="sub-nav-btn">承認待ち</button><button onclick="switchAdminTab(\'stats\',this)" class="sub-nav-btn">統計</button><button onclick="switchAdminTab(\'diag\',this)" class="sub-nav-btn">診断</button>';if(s.teacher_can_posts==='true')tabs+='<button onclick="switchAdminTab(\'posts\',this)" class="sub-nav-btn">投稿管理</button>';if(s.teacher_can_bulk==='true')tabs+='<button onclick="switchAdminTab(\'bulk\',this)" class="sub-nav-btn">一括生成</button>';tabs+='<button onclick="switchAdminTab(\'tv\',this)" class="sub-nav-btn"><i class="fas fa-tv mr-1"></i>TV表示</button><button onclick="switchAdminTab(\'earthquake\',this)" class="sub-nav-btn"><i class="fas fa-bolt mr-1"></i>地震テスト</button>';if((currentUser.roles||[currentUser.role]).includes('sub_admin'))tabs+='<button onclick="switchAdminTab(\'opmsg\',this)" class="sub-nav-btn"><i class="fas fa-comments mr-1"></i>運営者メッセージ<span id="opmsg-badge"></span></button>';container.innerHTML='<div class="bg-white border-b px-4 py-3"><h2 class="font-bold text-gray-800 flex items-center gap-2"><i class="fas fa-shield-alt text-green-700"></i>管理</h2></div><div class="p-4 space-y-4"><div class="admin-tabs">'+tabs+'</div><div id="admin-content"><div class="skeleton h-32"></div></div></div>';loadAdminUsers();}catch{renderAdminFull(container);}
}

function renderAdminFull(container){
  const roles=currentUser.roles||[currentUser.role];
  const isAdmin=roles.includes('admin');
  const isStaff=roles.some(r=>['admin','sub_admin','teacher'].includes(r));
  if(!isStaff){container.innerHTML='<div class="empty-state"><i class="fas fa-lock"></i><p>管理者のみアクセス可能</p></div>';return;}
  const tabs=isAdmin?'<button onclick="switchAdminTab(\'users\',this)" class="sub-nav-btn active">ユーザー管理</button><button onclick="switchAdminTab(\'roles\',this)" class="sub-nav-btn">権限管理</button><button onclick="switchAdminTab(\'profile\',this)" class="sub-nav-btn">承認待ち</button><button onclick="switchAdminTab(\'tokens\',this)" class="sub-nav-btn">招待コード</button><button onclick="switchAdminTab(\'bulk\',this)" class="sub-nav-btn">一括生成</button><button onclick="switchAdminTab(\'posts\',this)" class="sub-nav-btn">投稿管理</button><button onclick="switchAdminTab(\'broadcast\',this)" class="sub-nav-btn">通知配信</button><button onclick="switchAdminTab(\'stats\',this)" class="sub-nav-btn">統計</button><button onclick="switchAdminTab(\'diag\',this)" class="sub-nav-btn">診断</button><button onclick="switchAdminTab(\'tv\',this)" class="sub-nav-btn"><i class="fas fa-tv mr-1"></i>TV表示</button><button onclick="switchAdminTab(\'earthquake\',this)" class="sub-nav-btn"><i class="fas fa-bolt mr-1"></i>地震テスト</button><button onclick="switchAdminTab(\'opmsg\',this)" class="sub-nav-btn"><i class="fas fa-comments mr-1"></i>運営者メッセージ<span id="opmsg-badge"></span></button>':'<button onclick="switchAdminTab(\'users\',this)" class="sub-nav-btn active">ユーザー管理</button><button onclick="switchAdminTab(\'roles\',this)" class="sub-nav-btn">権限管理</button><button onclick="switchAdminTab(\'tokens\',this)" class="sub-nav-btn">招待コード</button><button onclick="switchAdminTab(\'stats\',this)" class="sub-nav-btn">統計</button><button onclick="switchAdminTab(\'tv\',this)" class="sub-nav-btn"><i class="fas fa-tv mr-1"></i>TV表示</button><button onclick="switchAdminTab(\'earthquake\',this)" class="sub-nav-btn"><i class="fas fa-bolt mr-1"></i>地震テスト</button>'+((currentUser.roles||[currentUser.role]).includes('sub_admin')?'<button onclick="switchAdminTab(\'opmsg\',this)" class="sub-nav-btn"><i class="fas fa-comments mr-1"></i>運営者メッセージ<span id="opmsg-badge"></span></button>':'');
  container.innerHTML='<div class="bg-white border-b px-4 py-3"><h2 class="font-bold text-gray-800 flex items-center gap-2"><i class="fas fa-shield-alt text-green-700"></i>管理</h2></div><div class="p-4 space-y-4"><div class="admin-tabs">'+tabs+'</div><div id="admin-content"><div class="skeleton h-32"></div></div></div>';
  loadAdminUsers();
}

function switchAdminTab(tab,btn){document.querySelectorAll('.sub-nav-btn').forEach(b=>b.classList.remove('active'));btn.classList.add('active');btn.scrollIntoView({behavior:'smooth',block:'nearest',inline:'nearest'});if(tab==='users')loadAdminUsers();else if(tab==='roles')loadAdminRoles();else if(tab==='profile')loadAdminProfileChanges();else if(tab==='tokens')loadAdminTokens();else if(tab==='bulk')loadAdminBulkCreate();else if(tab==='posts')loadAdminPosts();else if(tab==='broadcast')loadAdminBroadcast();else if(tab==='stats')loadAdminStats();else if(tab==='diag')loadAdminDiagnostics();else if(tab==='tv')loadAdminTV();else if(tab==='earthquake')loadAdminEarthquake();else if(tab==='opmsg')loadAdminOperatorMessages();}

async function loadAdminBroadcast(){const c=document.getElementById('admin-content');if(!c)return;c.innerHTML='<div class="card p-4"><h3 class="font-bold mb-3">全体通知配信</h3><div class="space-y-3"><div><label class="form-label">タイトル</label><input id="bc-title" type="text" class="form-input" placeholder="例: お知らせ"></div><div><label class="form-label">内容</label><textarea id="bc-body" class="form-input" rows="3" placeholder="通知内容"></textarea></div><button id="bc-submit-btn" onclick="submitBroadcast()" class="bg-blue-600 text-white px-6 py-2 rounded-full text-sm font-semibold"><i class="fas fa-bullhorn mr-1"></i>全員に配信</button><p class="text-xs text-gray-400 mt-2">プッシュ通知が有効なユーザーにはブラウザ通知も送信されます</p></div></div>';}
async function submitBroadcast(){const btn=document.getElementById('bc-submit-btn');if(btn&&btn.disabled)return;const title=document.getElementById('bc-title').value.trim();const body=document.getElementById('bc-body').value.trim();if(!title||!body){toast('タイトルと内容を入力','error');return;}if(btn){btn.disabled=true;btn.innerHTML='<i class="fas fa-spinner fa-spin mr-1"></i>配信中...';btn.classList.add('opacity-60');}try{const r=await api('/api/admin/notifications/broadcast',{method:'POST',body:{title,body,type:'normal'}});if(r.error){toast(r.error,'error');return;}toast('通知を配信しました（'+r.sent+'件）','success');document.getElementById('bc-title').value='';document.getElementById('bc-body').value='';}catch(e){toast('失敗: '+japaneseError(e,'もう一度お試しください'),'error');}finally{if(btn){btn.disabled=false;btn.innerHTML='<i class="fas fa-bullhorn mr-1"></i>全員に配信';btn.classList.remove('opacity-60');}}}

async function loadAdminUsers(){const c=document.getElementById('admin-content');if(!c)return;try{const r=await api('/api/admin/users');const isAdmin=(currentUser.roles||[currentUser.role]).includes('admin');const users=r.users.filter(u=>{const ur=(u.all_roles||u.role||'').split(',').map(x=>x.trim());return isAdmin||!ur.includes('admin');});window._adminUsers=users;const grades=[...new Set(users.map(u=>u.grade).filter(Boolean))].sort((a,b)=>a-b);const classes=[...new Set(users.map(u=>u.class_num).filter(Boolean))].sort((a,b)=>a-b);c.innerHTML='<div class="admin-user-tools"><div class="admin-user-create">'+(isAdmin?'<button onclick="openBulkCreateStudentModal()" class="primary-btn"><i class="fas fa-user-plus mr-1"></i>生徒一括作成</button>':'')+'</div><div class="admin-user-filters"><input id="admin-user-search" type="search" class="form-input" placeholder="名前・ログインIDで検索" oninput="filterAdminUsers()"><select id="admin-user-grade" class="form-input" onchange="filterAdminUsers()"><option value="">全学年</option>'+grades.map(g=>'<option value="'+g+'">'+g+'年</option>').join('')+'</select><select id="admin-user-class" class="form-input" onchange="filterAdminUsers()"><option value="">全クラス</option>'+classes.map(g=>'<option value="'+g+'">'+g+'組</option>').join('')+'</select></div>'+(isAdmin?'<div class="admin-user-danger"><button onclick="openBulkDeleteModal()" class="danger-btn"><i class="fas fa-user-minus mr-1"></i>一括削除</button></div>':'')+'</div><p id="admin-user-count" class="admin-user-count"></p><div id="admin-user-list" class="admin-user-list"></div>';renderAdminUserRows(users);}catch{c.innerHTML='<div class="empty-state"><i class="fas fa-exclamation-circle"></i><p>読み込めませんでした</p></div>';}}
function renderAdminUserRows(users){const list=document.getElementById('admin-user-list');if(!list)return;const isAdmin=(currentUser.roles||[currentUser.role]).includes('admin');const encode=encodeURIComponent;const count=document.getElementById('admin-user-count');if(count)count.textContent=users.length+'人を表示中';list.innerHTML=users.length?users.map(u=>{const ur=(u.all_roles||u.role||'').split(',').map(x=>x.trim());const isTargetAdmin=ur.includes('admin');const meta=[u.grade?formatClassLabel(u.grade,u.class_num)+(u.number?' '+u.number+'番':''):'',u.club||'',u.committee||''].filter(Boolean).join(' / ');return'<div class="admin-user-row"><div class="admin-user-main"><span class="admin-user-name">'+esc(u.name)+'</span><span class="admin-user-sub">'+esc(u.username||'')+(meta?' ・ '+esc(meta):'')+'</span><span class="admin-user-status '+(!u.is_active?'is-off':'is-on')+'">'+(!u.is_active?'停止中':'有効')+'</span></div><div class="admin-user-actions"><button onclick="openDirectNotify('+u.id+',\''+encode(JSON.stringify(u.name))+'\')" class="admin-action-btn"><i class="fas fa-bell mr-1"></i>通知</button>'+((isAdmin||!isTargetAdmin)?'<button onclick="editUserInline('+u.id+',\''+encode(JSON.stringify(u.name))+'\',\''+encode(JSON.stringify(u.club||''))+'\',\''+encode(JSON.stringify(u.committee||''))+'\','+(u.grade||'')+','+(u.class_num||'')+','+(u.number||'')+')" class="admin-action-btn">編集</button><button onclick="changeUserPassword('+u.id+')" class="admin-action-btn">パスワード</button>'+(isAdmin?'<button onclick="toggleUserActive('+u.id+')" class="admin-action-btn'+(!u.is_active?'':' danger-text')+'">'+(!u.is_active?'復活':'停止')+'</button>':'')+'<button onclick="deleteUser('+u.id+')" class="admin-action-btn danger-text">削除</button>':'')+'</div></div>';}).join(''):'<div class="empty-state"><i class="fas fa-user-slash"></i><p class="font-bold">条件に合うユーザーはいません</p><p class="text-sm mt-1">検索や絞り込みを変えてみてください。</p></div>';}
function filterAdminUsers(){const q=(document.getElementById('admin-user-search')?.value||'').trim().toLowerCase();const g=document.getElementById('admin-user-grade')?.value||'';const cl=document.getElementById('admin-user-class')?.value||'';const users=(window._adminUsers||[]).filter(u=>(!q||String(u.name||'').toLowerCase().includes(q)||String(u.username||'').toLowerCase().includes(q))&&(!g||String(u.grade)===g)&&(!cl||String(u.class_num)===cl));renderAdminUserRows(users);}

function normClub(v){return(CLUBS.includes(v)?v:{'男子卓球部':'卓球部','女子卓球部':'卓球部'}[v])||v;}
function editUserInline(id,name,club,committee,grade,class_num,number){try{name=JSON.parse(decodeURIComponent(name));club=JSON.parse(decodeURIComponent(club));committee=JSON.parse(decodeURIComponent(committee));}catch{}club=normClub(club);showModal('ユーザー編集 #'+id,'<div class="space-y-3"><div><label class="form-label">名前</label><input id="eu-name" type="text" class="form-input" value="'+esc(name)+'"></div><div class="grid grid-cols-3 gap-2"><div><label class="form-label">学年</label><input id="eu-grade" type="number" class="form-input" value="'+(grade||'')+'"></div><div><label class="form-label">クラス</label><input id="eu-class" type="number" class="form-input" value="'+(class_num||'')+'"></div><div><label class="form-label">番号</label><input id="eu-number" type="number" class="form-input" value="'+(number||'')+'"></div></div><div><label class="form-label">部活動</label><select id="eu-club" class="form-input"><option value="">なし</option>'+CLUBS.map(c=>'<option value="'+c+'"'+(club===c?' selected':'')+'>'+c+'</option>').join('')+'</select></div><div><label class="form-label">委員会</label><select id="eu-committee" class="form-input"><option value="">なし</option>'+COMMITTEES.map(c=>'<option value="'+c+'"'+(committee===c?' selected':'')+'>'+c+'</option>').join('')+'</select></div></div>',[{label:'キャンセル',className:'border border-gray-300 text-gray-600 px-4 py-2 rounded-xl',action:closeModal},{label:'保存',className:'bg-green-600 text-white px-6 py-2 rounded-xl font-semibold',action:()=>submitUserEdit(id)}]);}
async function submitUserEdit(id){const body={name:document.getElementById('eu-name').value.trim()};const g=document.getElementById('eu-grade').value;if(g)body.grade=parseInt(g);const cn=document.getElementById('eu-class').value;if(cn)body.class_num=parseInt(cn);const nu=document.getElementById('eu-number').value;if(nu)body.number=parseInt(nu);body.club=document.getElementById('eu-club').value.trim()||null;body.committee=document.getElementById('eu-committee').value.trim()||null;try{await api('/api/admin/users/'+id,{method:'PUT',body});closeModal();toast('保存しました','success');loadAdminUsers();}catch(e){toast(japaneseError(e,'失敗'),'error');}}

async function changeUserPassword(id){const p=prompt('新しいパスワードを入力:');if(!p)return;try{await api('/api/admin/users/'+id+'/change-password',{method:'POST',body:{password:p}});toast('変更しました','success');}catch(e){toast(japaneseError(e,'失敗'),'error');}}
function openDirectNotify(id,name){try{name=JSON.parse(decodeURIComponent(name));}catch{}showModal(name+'さんへ通知を送る','<div class="space-y-3"><p class="text-sm text-gray-600">このユーザーの端末に通知を送ります。プッシュ通知が有効な端末にはブラウザ通知も届きます。</p><div><label class="form-label">タイトル（省略可）</label><input id="dn-title" type="text" class="form-input" maxlength="100" placeholder="先生からのお知らせ"></div><div><label class="form-label">内容</label><textarea id="dn-body" class="form-input" rows="3" maxlength="1000" placeholder="例: 放課後、職員室に来てください"></textarea></div></div>',[{label:'キャンセル',className:'border border-gray-300 text-gray-600 px-4 py-2 rounded-xl',action:closeModal},{label:'送信',className:'bg-green-600 text-white px-6 py-2 rounded-xl font-semibold',action:()=>submitDirectNotify(id)}]);}
async function submitDirectNotify(id){const title=document.getElementById('dn-title').value.trim();const body=document.getElementById('dn-body').value.trim();if(!body){toast('内容を入力してください','error');return;}try{const r=await api('/api/admin/notifications/send-to-user',{method:'POST',body:{user_id:id,title,body}});closeModal();toast('通知を送信しました'+(r.pushDevices?'（端末'+r.pushDevices+'台へプッシュ）':'（プッシュ未設定のため通知一覧に届きます）'),'success');}catch(e){toast(japaneseError(e,'送信に失敗しました'),'error');}}

async function toggleUserActive(id){try{await api('/api/admin/users/'+id+'/toggle',{method:'POST'});toast('更新しました','success');loadAdminUsers();}catch(e){toast('失敗','error');}}
async function deleteUser(id){if(!confirm('本当に削除しますか？'))return;try{await api('/api/admin/users/'+id,{method:'DELETE'});toast('削除しました','success');loadAdminUsers();}catch(e){toast('失敗','error');}}

function updateBulkDeleteCount(){const el=document.getElementById('bulk-delete-count');if(!el)return;const g=parseInt(document.getElementById('bulk-grade')?.value);const cn=document.getElementById('bulk-class')?.value?parseInt(document.getElementById('bulk-class').value):undefined;if(!g){el.textContent='学年を入力すると対象人数が表示されます。';return;}const n=(window._adminUsers||[]).filter(u=>u.grade===g&&(!cn||u.class_num===cn)).length;el.textContent='対象は '+g+'年'+(cn?cn+'組':'全クラス')+' の '+n+'人です。';}
function openBulkDeleteModal(){showModal('一括削除','<div class="space-y-4"><p class="text-sm text-gray-600">学年とクラスを指定してユーザーを一括削除します。</p><div><label class="form-label">学年</label><input id="bulk-grade" type="number" class="form-input" placeholder="例: 1" oninput="updateBulkDeleteCount()"></div><div><label class="form-label">クラス（任意、省略で学年全員）</label><input id="bulk-class" type="number" class="form-input" placeholder="例: 2" oninput="updateBulkDeleteCount()"></div><p id="bulk-delete-count" class="bulk-delete-count">学年を入力すると対象人数が表示されます。</p></div>',[{label:'キャンセル',className:'border border-gray-300 text-gray-600 px-4 py-2 rounded-xl',action:closeModal},{label:'削除',className:'bg-red-600 text-white px-6 py-2 rounded-xl font-semibold',action:submitBulkDelete}]);}

async function submitBulkDelete(){const g=parseInt(document.getElementById('bulk-grade').value);const cn=document.getElementById('bulk-class').value?parseInt(document.getElementById('bulk-class').value):undefined;if(!g){toast('学年を入力','error');return;}const targets=(window._adminUsers||[]).filter(u=>u.grade===g&&(!cn||u.class_num===cn));const label=g+'年'+(cn?cn+'組':'全クラス');if(!confirm(label+'の'+targets.length+'人を削除しますか？\n元に戻せません。'))return;try{const r=await api('/api/admin/users/bulk-delete',{method:'POST',body:{grade:g,class_num:cn}});closeModal();toast((r.deleted??r.count??targets.length)+'人削除しました','success');loadAdminUsers();}catch(e){toast(japaneseError(e,'失敗'),'error');}}


// 一括生成（複数クラス）: 年度・組・開始番号・人数の行を増やしてまとめて生成する
function currentSchoolYear(){const now=new Date();return now.getMonth()>=3?now.getFullYear():now.getFullYear()-1;}
function gradeFromEntranceYear(year){return currentSchoolYear()-parseInt(year)+1;}
function bulkGradeLabel(year){const g=gradeFromEntranceYear(year);return (g>=1&&g<=12)?'現在'+g+'年生':'学年が範囲外です';}
function updateBulkGrade(input){const row=input.closest('.bulk-class-row');if(!row)return;const el=row.querySelector('.bulk-grade-label');if(el)el.textContent=bulkGradeLabel(input.value);}
function bulkClassRowHtml(year,classNum){
  const y=year||currentSchoolYear();
  return '<div class="bulk-class-row">'
    +'<div><label class="form-label">入学年度</label><input type="number" class="form-input bulk-year" value="'+y+'" min="2000" max="2100" oninput="updateBulkGrade(this)"><div class="bulk-grade-label text-xs text-green-700 font-semibold mt-1">'+bulkGradeLabel(y)+'</div></div>'
    +'<div><label class="form-label">組</label><input type="number" class="form-input bulk-class" value="'+(classNum||1)+'" min="1" max="30"></div>'
    +'<div><label class="form-label">開始番号</label><input type="number" class="form-input bulk-start" value="1" min="1"></div>'
    +'<div><label class="form-label">人数</label><input type="number" class="form-input bulk-count" value="40" min="1" max="200"></div>'
    +'<button type="button" class="bulk-row-remove" onclick="removeBulkClassRow(this)" aria-label="このクラスを削除"><i class="fas fa-trash"></i></button>'
    +'</div>';
}
function bulkStudentFormHtml(prefix){
  return '<div class="space-y-3"><p class="text-sm text-gray-600">入学年度+組+番号でログインID生成（例: 2024年度入学3組28番 → 24328）。入学年度から現在の学年を自動計算します。「クラスを追加」で3クラス・4クラスなどまとめて生成できます。</p>'
    +'<div id="'+prefix+'-rows" class="space-y-2">'+bulkClassRowHtml(currentSchoolYear(),1)+'</div>'
    +'<button type="button" class="bulk-add-row-btn" onclick="addBulkClassRow(\''+prefix+'\')"><i class="fas fa-plus mr-1"></i>クラスを追加</button>'
    +'<div><label class="form-label">初期パスワード（8文字以上・必須。初回ログインで本人が変更します）</label><input id="'+prefix+'-password" type="password" class="form-input" placeholder="8文字以上・必須" autocomplete="new-password"></div>'
    +'<div id="'+prefix+'-result" class="mt-2"></div></div>';
}
function addBulkClassRow(prefix){
  const wrap=document.getElementById(prefix+'-rows'); if(!wrap)return;
  const rows=wrap.querySelectorAll('.bulk-class-row');
  if(rows.length>=12){toast('一度に追加できるのは12クラスまでです','error');return;}
  const last=rows[rows.length-1];
  const year=last?parseInt(last.querySelector('.bulk-year').value)||currentSchoolYear():currentSchoolYear();
  const cls=last?(parseInt(last.querySelector('.bulk-class').value)||0)+1:1;
  wrap.insertAdjacentHTML('beforeend',bulkClassRowHtml(year,cls));
}
function removeBulkClassRow(btn){
  const row=btn.closest('.bulk-class-row'); if(!row)return;
  const wrap=row.parentElement;
  if(wrap.querySelectorAll('.bulk-class-row').length<=1){toast('最低1クラスは必要です','error');return;}
  row.remove();
}
function collectBulkClasses(prefix){
  const wrap=document.getElementById(prefix+'-rows'); if(!wrap)return null;
  const classes=[]; let total=0;
  for(const row of wrap.querySelectorAll('.bulk-class-row')){
    const year=parseInt(row.querySelector('.bulk-year').value);
    const class_num=parseInt(row.querySelector('.bulk-class').value);
    const start_num=parseInt(row.querySelector('.bulk-start').value)||1;
    const count=parseInt(row.querySelector('.bulk-count').value);
    if(!year||!class_num||!count){toast('すべての行に入学年度・組・人数を入力してください','error');return null;}
    if(count<1||count>200){toast('人数は1クラスあたり1〜200人です','error');return null;}
    const grade=gradeFromEntranceYear(year);
    if(grade<1||grade>12){toast(year+'年度入学は現在の学年が範囲外です','error');return null;}
    total+=count;
    classes.push({year,class_num,start_num,count});
  }
  if(!classes.length){toast('クラスを1つ以上追加してください','error');return null;}
  if(total>1000){toast('一度に生成できるのは合計1000人までです','error');return null;}
  return classes;
}
function bulkResultHtml(r){
  const lines=(r.results||[]).map(function(x){
    return '<div class="flex justify-between gap-2"><span>'+esc(x.year)+'年度入学（現在'+esc(x.grade)+'年）'+esc(x.class_num)+'組</span><span class="font-semibold">'+x.created_count+'人作成'+(x.skipped?'（'+x.skipped+'人スキップ）':'')+'</span></div>';
  }).join('');
  return '<div class="card p-3 bg-green-50 text-green-700 text-sm space-y-1"><div class="font-bold">合計 '+r.count+'人作成しました</div>'+lines+'</div>';
}
async function submitBulkStudents(prefix){
  const classes=collectBulkClasses(prefix); if(!classes)return null;
  const password=document.getElementById(prefix+'-password').value;
  if(!password||password.length<8){toast('初期パスワードを8文字以上で入力してください','error');return null;}
  const resultEl=document.getElementById(prefix+'-result');
  if(resultEl)resultEl.innerHTML='<div class="skeleton h-12"></div>';
  try{
    const r=await api('/api/admin/bulk-create/students',{method:'POST',body:{classes,password}});
    if(resultEl)resultEl.innerHTML=bulkResultHtml(r);
    toast(r.count+'人作成しました','success');
    return r;
  }catch(e){
    if(resultEl)resultEl.innerHTML='<div class="card p-3 bg-red-50 text-red-600 text-sm">'+japaneseError(e,'失敗しました。もう一度お試しください。')+'</div>';
    toast(japaneseError(e,'失敗'),'error');
    return null;
  }
}

function openBulkCreateStudentModal(){showModal('一括生成','<div class="space-y-4"><div class="flex gap-2"><button onclick="switchBulkTab(\'student\',this)" class="sub-nav-btn active">生徒</button><button onclick="switchBulkTab(\'teacher\',this)" class="sub-nav-btn">先生</button></div><div id="bulk-form-content">'+bulkStudentFormHtml('bc')+'</div></div>',[{label:'閉じる',className:'border border-gray-300 text-gray-600 px-4 py-2 rounded-xl',action:closeModal},{label:'作成',className:'bg-green-600 text-white px-6 py-2 rounded-xl font-semibold',action:submitBulkCreateStudent}]);}

let bulkTab='student'
function switchBulkTab(tab,btn){bulkTab=tab;document.querySelectorAll('.sub-nav-btn').forEach(b=>b.classList.remove('active'));btn.classList.add('active');const f=document.getElementById('bulk-form-content');if(tab==='student'){f.innerHTML=bulkStudentFormHtml('bc');}else{f.innerHTML='<div class="space-y-3"><p class="text-sm text-gray-600">T001〜Txxx 形式で先生アカウントを生成</p><div><label class="form-label">人数</label><input id="bc-tcount" type="number" class="form-input" value="5"></div><div><label class="form-label">初期パスワード（8文字以上・必須。初回ログインで本人が変更します）</label><input id="bc-tpassword" type="password" class="form-input" placeholder="8文字以上・必須" autocomplete="new-password"></div></div>';}}

async function submitBulkCreateStudent(){if(bulkTab==='student'){const r=await submitBulkStudents('bc');if(r)loadAdminUsers();}else{const count=parseInt(document.getElementById('bc-tcount').value);const password=document.getElementById('bc-tpassword').value;if(!count){toast('人数を入力','error');return;}if(!password||password.length<8){toast('初期パスワードを8文字以上で入力してください','error');return;}try{const r=await api('/api/admin/bulk-create/teachers',{method:'POST',body:{count,password}});closeModal();toast(r.count+'人作成しました','success');loadAdminUsers();}catch(e){toast(japaneseError(e,'失敗'),'error');}}}

async function loadAdminProfileChanges(){const c=document.getElementById('admin-content');if(!c)return;c.innerHTML='<div class="space-y-4"><p class="text-sm text-gray-600">生徒がプロフィール（名前・部活・委員会など）の変更を申請しています。内容が正しければ「承認」、違えば「却下」を押してください。承認するまで本人の情報は変わりません。</p><div class="flex gap-2 flex-wrap"><button onclick="loadAdminProfileChanges()" class="bg-blue-600 text-white px-4 py-1.5 rounded-full text-sm"><i class="fas fa-sync mr-1"></i>再読込</button><button onclick="approveAllProfileChanges()" class="bg-green-700 text-white px-4 py-1.5 rounded-full text-sm"><i class="fas fa-check-double mr-1"></i>全件一括承認</button><button onclick="approveSelectedProfileChanges()" class="bg-green-600 text-white px-4 py-1.5 rounded-full text-sm"><i class="fas fa-check mr-1"></i>選択を承認</button><button onclick="rejectSelectedProfileChanges()" class="bg-red-500 text-white px-4 py-1.5 rounded-full text-sm"><i class="fas fa-times mr-1"></i>選択を却下</button></div><div id="profile-changes-list"><div class="skeleton h-20"></div></div></div>';try{const r=await api('/api/admin/profile-changes');const l=document.getElementById('profile-changes-list');if(!r.requests.length){l.innerHTML='<div class="empty-state"><i class="fas fa-check-circle"></i><p>承認待ちのリクエストはありません</p></div>';return;}const grouped={};for(const req of r.requests){const key=req.user_id;if(!grouped[key])grouped[key]={user_name:req.user_name,user_id:req.user_id,grade:req.grade,class_num:req.class_num,number:req.number,requests:[]};grouped[key].requests.push(req);}const FL={name:'名前',grade:'学年',class_num:'クラス',number:'番号',club:'部活',committee:'委員会'};const val=v=>(v==null||v===''||v==='null')?'（なし）':esc(v);l.innerHTML=Object.values(grouped).map(g=>'<div class="card p-4 mb-3"><div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:10px"><div><span class="font-semibold">'+esc(g.user_name)+'</span><span class="text-xs text-gray-500 ml-2">'+(g.grade?g.grade+'年'+g.class_num+'組'+g.number+'番':'')+'</span></div><div class="flex gap-2"><button onclick="approveUserProfileChanges('+g.user_id+')" class="bg-green-600 text-white px-3 py-1 rounded-full text-xs"><i class="fas fa-check mr-1"></i>全て承認</button><button onclick="rejectUserProfileChanges('+g.user_id+')" class="bg-red-400 text-white px-3 py-1 rounded-full text-xs"><i class="fas fa-times mr-1"></i>全て却下</button></div></div>'+g.requests.map(req=>'<div style="display:flex;align-items:center;gap:10px;background:#f9fafb;border-radius:10px;padding:10px 12px;margin-bottom:8px"><input type="checkbox" class="profile-change-cb" value="'+req.id+'" style="width:20px;height:20px;flex:none"><div style="flex:1;font-size:14px"><b>'+(FL[req.field_name]||esc(req.field_name))+'</b>を「'+val(req.old_value)+'」から「<b>'+val(req.new_value)+'</b>」に変えたい <span class="text-xs text-gray-400">'+formatRelative(req.created_at)+'</span></div><button onclick="approveProfileChange('+req.id+')" class="bg-green-600 text-white px-3 py-1 rounded-full text-xs" style="flex:none">承認</button><button onclick="rejectProfileChange('+req.id+')" class="bg-red-400 text-white px-3 py-1 rounded-full text-xs" style="flex:none">却下</button></div>').join('')+'</div>').join('');}catch{const l=document.getElementById('profile-changes-list');if(l)l.innerHTML='<div class="empty-state"><i class="fas fa-exclamation-circle"></i><p>読み込めませんでした</p></div>';}}
async function approveAllProfileChanges(){if(!confirm('全ての承認待ちリクエストを一括承認しますか？'))return;try{const r=await api('/api/admin/profile-changes/bulk-approve',{method:'POST'});toast(r.count+'件承認しました','success');loadAdminProfileChanges();}catch(e){toast(japaneseError(e,'失敗'),'error');}}
async function approveUserProfileChanges(userId){if(!confirm('このユーザーの全てのリクエストを承認しますか？'))return;try{const r=await api('/api/admin/profile-changes/bulk-approve',{method:'POST',body:{user_id:userId}});toast(r.count+'件承認しました','success');loadAdminProfileChanges();}catch(e){toast(japaneseError(e,'失敗'),'error');}}
async function rejectUserProfileChanges(userId){if(!confirm('このユーザーの全てのリクエストを却下しますか？'))return;try{const r=await api('/api/admin/profile-changes/bulk-reject',{method:'POST',body:{user_id:userId}});toast(r.count+'件却下しました','success');loadAdminProfileChanges();}catch(e){toast(japaneseError(e,'失敗'),'error');}}
function getSelectedProfileChangeIds(){return Array.from(document.querySelectorAll('.profile-change-cb:checked')).map(cb=>parseInt(cb.value));}
async function approveSelectedProfileChanges(){const ids=getSelectedProfileChangeIds();if(!ids.length){toast('選択されたリクエストがありません','error');return;}if(!confirm(ids.length+'件のリクエストを承認しますか？'))return;try{const r=await api('/api/admin/profile-changes/bulk-approve',{method:'POST',body:{ids}});toast(r.count+'件承認しました','success');loadAdminProfileChanges();}catch(e){toast(japaneseError(e,'失敗'),'error');}}
async function rejectSelectedProfileChanges(){const ids=getSelectedProfileChangeIds();if(!ids.length){toast('選択されたリクエストがありません','error');return;}if(!confirm(ids.length+'件のリクエストを却下しますか？'))return;try{const r=await api('/api/admin/profile-changes/bulk-reject',{method:'POST',body:{ids}});toast(r.count+'件却下しました','success');loadAdminProfileChanges();}catch(e){toast(japaneseError(e,'失敗'),'error');}}

async function loadAdminRoles(){const c=document.getElementById('admin-content');if(!c)return;try{if(!window._roleUsers){const r=await api('/api/admin/users');const isAdmin=(currentUser.roles||[currentUser.role]).includes('admin');window._roleUsers=r.users.filter(u=>{const ur=(u.all_roles||u.role||'').split(',').map(x=>x.trim());return isAdmin||!ur.includes('admin');});window._isAdmin=isAdmin;}let users=window._roleUsers;const isAdmin=window._isAdmin;let sq=document.getElementById('role-search-input');let q='';if(sq){q=sq.value.toLowerCase();}if(q){users=users.filter(u=>(u.name||'').toLowerCase().includes(q)||(u.login_id||u.username||'').toLowerCase().includes(q));}if(!document.getElementById('role-search-wrap')){c.innerHTML='<div id="role-search-wrap" class="mb-3"><p class="text-xs text-gray-500 mb-2">緑色が今の権限です。「+」で追加、「×」で外せます。重要な操作は先生全員に通知されます。</p><input id="role-search-input" class="form-input" placeholder="名前またはIDで検索" oninput="loadAdminRoles()"></div><div id="role-results" class="space-y-2"></div>';sq=document.getElementById('role-search-input');if(sq)sq.value=q;}const resultsDiv=document.getElementById('role-results');if(resultsDiv){resultsDiv.innerHTML=users.map(u=>{const roles=(u.all_roles||'').split(',').filter(Boolean);const isTargetAdmin=roles.includes('admin');return'<div class="card p-3"><div class="flex justify-between items-center mb-2"><div><span class="font-semibold text-sm">'+esc(u.name)+'</span><span class="text-xs text-gray-500 ml-2">'+esc(u.login_id||u.username||'')+'</span></div><span class="text-xs text-gray-400">'+u.role+(u.grade?' '+u.grade+'-'+u.class_num:'')+'</span></div><div class="role-chip-row">'+(roles.length?roles.map(r=>'<span class="role-chip is-current">'+(ROLE_LABELS[r]||r)+(isAdmin||(!isTargetAdmin&&!['admin','sub_admin','teacher'].includes(r))?' <button onclick="removeUserRole('+u.id+',\''+r+'\')" class="role-chip-remove" aria-label="'+(ROLE_LABELS[r]||r)+'を外す">&times;</button>':'')+'</span>').join(''):'<span class="text-xs text-gray-400">ロールなし</span>')+'</div>'+(isAdmin||!isTargetAdmin?'<div class="role-chip-row role-add-row"><span class="role-add-label">追加:</span>'+ALL_ROLES.filter(r=>!roles.includes(r)&&r!=='admin'&&(isAdmin||!['sub_admin','teacher'].includes(r))).map(r=>'<button onclick="addUserRole('+u.id+',\''+r+'\')" class="role-chip role-add-btn">+'+(ROLE_LABELS[r]||r)+'</button>').join('')+'</div>':'')+'</div></div>';}).join('');}}catch{c.innerHTML='<div class="empty-state"><i class="fas fa-exclamation-circle"></i><p>読み込めませんでした</p></div>';}}

async function updateSystemStatus(){if(!(currentUser.roles||[currentUser.role]).some(rr=>['admin','sub_admin','teacher'].includes(rr))){stopSystemStatusMonitor();return;}try{const r=await api('/api/admin/health' + schoolQuery());const badge=document.getElementById('system-status-badge');if(!badge)return;if(!r.show_system_status){badge.style.display='none';return;}const dot=badge.querySelector('.status-dot');if(r.status==='ok'&&r.db==='connected'){if(dot)dot.className='status-dot w-2 h-2 rounded-full bg-green-400';badge.title='システム正常 | DB OK | '+r.response_ms+'ms';badge.style.display='';}else{if(dot)dot.className='status-dot w-2 h-2 rounded-full bg-red-500 animate-pulse';badge.title='システム異常 | DB接続エラー';badge.style.display='';}}catch{const badge=document.getElementById('system-status-badge');if(badge){const dot=badge.querySelector('.status-dot');if(dot)dot.className='status-dot w-2 h-2 rounded-full bg-red-500 animate-pulse';badge.title='接続エラー';badge.style.display='none';}}}async function addUserRole(id,role){try{await api('/api/admin/users/'+id+'/roles',{method:'POST',body:{role}});toast('追加しました','success');delete window._roleUsers;loadAdminRoles();}catch(e){toast(japaneseError(e,'失敗'),'error');}}
async function removeUserRole(id,role){try{await api('/api/admin/users/'+id+'/roles/'+role,{method:'DELETE'});toast('削除しました','success');delete window._roleUsers;loadAdminRoles();}catch(e){toast(japaneseError(e,'失敗'),'error');}}

async function loadAdminStats(){const c=document.getElementById('admin-content');if(!c)return;c.innerHTML='<div class="skeleton h-32"></div>';try{const r=await api('/api/admin/stats');c.innerHTML='<div class="grid grid-cols-2 gap-3"><div class="card p-4 text-center"><p class="text-2xl font-bold text-green-600">'+r.total+'</p><p class="text-xs text-gray-500">総ユーザー数</p></div></div><div class="mt-4 grid grid-cols-1 md:grid-cols-2 gap-4"><div class="card p-4"><h4 class="text-sm font-bold mb-2">学年別</h4><canvas id="stats-grade-chart" height="180" class="w-full"></canvas></div><div class="card p-4"><h4 class="text-sm font-bold mb-2">ロール別</h4><canvas id="stats-role-chart" height="180" class="w-full"></canvas></div><div class="card p-4"><h4 class="text-sm font-bold mb-2">部活動</h4><div id="stats-club-list" class="space-y-1"></div></div><div class="card p-4"><h4 class="text-sm font-bold mb-2">委員会</h4><div id="stats-committee-list" class="space-y-1"></div></div></div>';drawBarChart('stats-grade-chart',r.byGrade.map((x)=>({label:''+x.grade+'年',value:x.cnt})));drawBarChart('stats-role-chart',r.byRole.map((x)=>({label:{admin:'管理者',teacher:'先生',student:'生徒',captain:'部長',chairman:'委員長'}[x.role]||x.role,value:x.cnt})));document.getElementById('stats-club-list').innerHTML=r.byClub.map((x)=>'<div class="flex justify-between text-sm"><span>'+esc(x.club)+'</span><span class="font-bold">'+x.cnt+'</span></div>').join('');document.getElementById('stats-committee-list').innerHTML=r.byCommittee.map((x)=>'<div class="flex justify-between text-sm"><span>'+esc(x.committee)+'</span><span class="font-bold">'+x.cnt+'</span></div>').join('');}catch{c.innerHTML='<div class="empty-state"><i class="fas fa-exclamation-circle"></i><p>読み込めませんでした</p></div>';}}

function drawBarChart(canvasId,data){const cv=document.getElementById(canvasId);if(!cv)return;const ctx=cv.getContext('2d');const w=cv.parentElement.clientWidth||300;cv.width=w;cv.height=180;const barW=Math.max(6,w/data.length/2-2);const max=Math.max(...data.map((d)=>d.value),1);ctx.clearRect(0,0,w,180);data.forEach((d,i)=>{const x=i*(w/data.length)+(w/data.length-barW)/2;const h=(d.value/max)*140;ctx.fillStyle='#40916c';ctx.beginPath();ctx.roundRect(x,165-h,barW,h,3);ctx.fill();ctx.fillStyle='#555';ctx.font='bold 12px sans-serif';ctx.textAlign='center';ctx.fillText(d.label,x+barW/2,180);ctx.fillStyle='#222';ctx.font='bold 14px sans-serif';ctx.fillText(d.value,x+barW/2,158-h);});}

async function loadAutoDiagnostics(){const el=document.getElementById('diag-auto');if(!el)return;try{const r=await api('/api/admin/diagnostics/latest');if(!r.latest||!r.latest.school){el.innerHTML='<div class="card p-3 text-sm text-gray-500">朝6時の自動システム診断はまだ実行されていません。実行されると自校分の結果がここに自動表示されます。</div>';return;}const sc=r.latest.school;const labels={ok:'正常',warn:'警告',error:'異常'};const icons={ok:'fa-check-circle text-green-500',warn:'fa-exclamation-triangle text-amber-500',error:'fa-exclamation-circle text-red-500'};el.innerHTML='<div class="card p-3"><p class="text-sm font-bold mb-2"><i class="fas fa-stethoscope mr-1"></i>自動システム診断（'+esc(r.latest.run_date)+' '+(r.latest.trigger==='auto'?'朝6時・自動':'手動')+'）: '+esc(labels[sc.status]||sc.status)+'</p><div class="space-y-2">'+sc.checks.map(function(ch){return'<div class="flex items-center gap-3"><i class="fas '+(icons[ch.status]||'fa-circle text-gray-400')+'"></i><div class="flex-1"><p class="text-sm font-semibold">'+esc(ch.name)+'</p><p class="text-xs text-gray-500">'+esc(ch.message)+'</p></div></div>';}).join('')+'</div></div>';}catch{el.innerHTML='';}}
async function loadAdminDiagnostics(){const c=document.getElementById('admin-content');if(!c)return;c.innerHTML='<div class="space-y-4"><div id="diag-auto"><div class="skeleton h-32"></div></div><div class="flex gap-2"><button onclick="loadAdminDiagnostics()" class="bg-blue-600 text-white px-4 py-1.5 rounded-full text-sm"><i class="fas fa-sync mr-1"></i>再診断</button></div><div id="diag-results"><div class="skeleton h-32"></div></div></div>';loadAutoDiagnostics();try{const r=await api('/api/admin/diagnostics');const l=document.getElementById('diag-results');var ok=0,err=0,info=0;r.checks.forEach(function(ch){if(ch.status==='ok')ok++;else if(ch.status==='error')err++;else info++;});var summary='';if(err>0)summary='<div class="flex items-center gap-3 p-3 bg-red-50 rounded-lg mb-3"><i class="fas fa-exclamation-circle text-red-500 text-lg"></i><span class="text-sm font-semibold text-red-700">'+err+'件のエラー</span><span class="text-sm text-gray-500">| OK: '+ok+' | 情報: '+info+'</span></div>';else summary='<div class="flex items-center gap-3 p-3 bg-green-50 rounded-lg mb-3"><i class="fas fa-check-circle text-green-500 text-lg"></i><span class="text-sm font-semibold text-green-700">全'+r.checks.length+'件 OK</span></div>';l.innerHTML=summary+'<div class="space-y-2">'+r.checks.map(function(ch){var icon={ok:'fa-check-circle text-green-500',error:'fa-exclamation-circle text-red-500',info:'fa-info-circle text-blue-500'}[ch.status]||'fa-circle text-gray-400';return'<div class="card p-3 flex items-center gap-3"><i class="fas '+icon+'"></i><div class="flex-1"><p class="text-sm font-semibold">'+esc(ch.name)+'</p><p class="text-xs text-gray-500">'+esc(ch.message)+'</p></div></div>';}).join('')+'</div>';}catch{const l=document.getElementById('diag-results');if(l)l.innerHTML='<div class="empty-state"><i class="fas fa-exclamation-circle"></i><p>診断失敗</p></div>';}}

async function loadAdminTokens(){const c=document.getElementById('admin-content');if(!c)return;c.innerHTML='<div class="space-y-4"><div class="card p-4"><h3 class="font-bold mb-3">招待コード発行</h3><div class="grid grid-cols-3 gap-2 mb-3"><div><label class="form-label">ロール</label><select id="token-role-select" class="form-input"><option value="student">生徒</option><option value="teacher">先生</option></select></div><div><label class="form-label">有効時間(h)</label><input id="token-hours" type="number" value="72" class="form-input"></div><div><label class="form-label">発行数</label><input id="token-count" type="number" value="1" min="1" max="100" class="form-input"></div></div><button onclick="generateTokens()" class="bg-blue-600 text-white px-6 py-2 rounded-full text-sm font-semibold"><i class="fas fa-key mr-1"></i>発行</button></div><div id="token-results" class="space-y-2"></div></div>';}

async function loadAdminBulkCreate(){const c=document.getElementById('admin-content');if(!c)return;c.innerHTML='<div class="space-y-4"><div class="flex gap-2 mb-3"><button onclick="switchBulkTab2(\'student\',this)" class="sub-nav-btn active">生徒</button><button onclick="switchBulkTab2(\'teacher\',this)" class="sub-nav-btn">先生</button></div><div id="bulk-form2"><div class="card p-4"><h3 class="font-bold mb-3">生徒一括生成</h3>'+bulkStudentFormHtml('bc2')+'<button onclick="submitBulkCreateStudent2()" class="mt-3 bg-green-600 text-white px-6 py-2 rounded-full text-sm font-semibold"><i class="fas fa-user-plus mr-1"></i>一括作成</button></div></div></div>';}

let bulkTab2='student'
function switchBulkTab2(tab,btn){bulkTab2=tab;document.querySelectorAll('.sub-nav-btn').forEach(b=>b.classList.remove('active'));btn.classList.add('active');const f=document.getElementById('bulk-form2');if(tab==='student'){f.innerHTML='<div class="card p-4"><h3 class="font-bold mb-3">生徒一括生成</h3>'+bulkStudentFormHtml('bc2')+'<button onclick="submitBulkCreateStudent2()" class="mt-3 bg-green-600 text-white px-6 py-2 rounded-full text-sm font-semibold"><i class="fas fa-user-plus mr-1"></i>一括作成</button></div>';}else{f.innerHTML='<div class="card p-4"><h3 class="font-bold mb-3">先生一括生成</h3><p class="text-sm text-gray-600 mb-3">T001〜Txxx 形式で先生アカウントを生成</p><div><label class="form-label">人数</label><input id="bc2-tcount" type="number" class="form-input" value="5"></div><div class="mt-2"><label class="form-label">初期パスワード（8文字以上・必須）</label><input id="bc2-tpassword" type="password" class="form-input" placeholder="8文字以上・必須" autocomplete="new-password"></div><button onclick="submitBulkCreateTeacher2()" class="mt-3 bg-green-600 text-white px-6 py-2 rounded-full text-sm font-semibold"><i class="fas fa-user-plus mr-1"></i>一括作成</button><div id="bulk-result" class="mt-2"></div></div>';}}

async function submitBulkCreateStudent2(){if(bulkTab2==='teacher'){submitBulkCreateTeacher2();return;}await submitBulkStudents('bc2');}

async function submitBulkCreateTeacher2(){const count=parseInt(document.getElementById('bc2-tcount').value);const password=document.getElementById('bc2-tpassword').value;if(!count){toast('人数を入力','error');return;}if(!password||password.length<8){toast('初期パスワードを8文字以上で入力してください','error');return;}try{document.getElementById('bulk-result').innerHTML='<div class="skeleton h-12"></div>';const r=await api('/api/admin/bulk-create/teachers',{method:'POST',body:{count,password}});document.getElementById('bulk-result').innerHTML='<div class="card p-3 bg-green-50 text-green-700 text-sm">'+r.count+'人作成しました</div>';toast(r.count+'人作成しました','success');}catch(e){document.getElementById('bulk-result').innerHTML='<div class="card p-3 bg-red-50 text-red-600 text-sm">'+japaneseError(e,'失敗しました。もう一度お試しください。')+'</div>';}}

async function loadAdminPosts(){const c=document.getElementById('admin-content');if(!c)return;c.innerHTML='<div class="space-y-4"><div class="flex gap-2"><button onclick="loadAdminPosts()" class="bg-blue-600 text-white px-4 py-1.5 rounded-full text-sm"><i class="fas fa-sync mr-1"></i>再読込</button></div><div id="admin-posts-list"><div class="skeleton h-32"></div></div></div>';try{const r=await api('/api/admin/posts');const l=document.getElementById('admin-posts-list');if(!r.posts.length){l.innerHTML='<div class="empty-state"><i class="fas fa-inbox"></i><p>投稿なし</p></div>';return;}l.innerHTML=r.posts.map(p=>'<div class="card p-3 flex items-start gap-3"><div class="flex-1 min-w-0"><div class="flex justify-between items-start"><p class="text-sm font-semibold truncate">'+esc(p.author_name)+'</p><span class="text-xs text-gray-400">'+formatRelative(p.created_at)+'</span></div><p class="text-sm mt-1 line-clamp-2">'+esc(p.content||'')+'</p></div><button onclick="deleteAdminPost('+p.id+')" class="text-red-500 hover:text-red-700 flex-shrink-0"><i class="fas fa-trash"></i></button></div>').join('');}catch{const l=document.getElementById('admin-posts-list');if(l)l.innerHTML='<div class="empty-state"><i class="fas fa-exclamation-circle"></i><p>読み込めませんでした</p></div>';}}

async function deleteAdminPost(id){if(!confirm('この投稿を削除しますか？'))return;try{await api('/api/admin/posts/bulk-delete',{method:'POST',body:{ids:[id]}});toast('削除しました','success');loadAdminPosts();}catch(e){toast(japaneseError(e,'失敗'),'error');}}

async function generateTokens(){const c=document.getElementById('token-results');if(!c)return;c.innerHTML='<div class="skeleton h-12"></div>';try{const r=await api('/api/admin/tokens',{method:'POST',body:{role:document.getElementById('token-role-select').value,hours:parseInt(document.getElementById('token-hours').value)||72,count:parseInt(document.getElementById('token-count').value)||1}});c.innerHTML='<div class="card p-4 bg-green-50"><p class="text-sm text-green-700 font-semibold mb-2">発行完了！（期限: '+formatRelative(r.expires_at)+'）</p><p class="text-xs text-gray-600 mb-2">登録する人は、ログアウトしてからこの学校の入口（/s/'+esc(currentSchool.code)+'）を開き、「新規登録（招待コードをお持ちの方）」でコードと好きなログインIDを入力してください。1コードにつき1人だけ登録できます。</p><div class="space-y-1">'+r.tokens.map(t=>'<div class="flex items-center gap-2 bg-white rounded-lg px-3 py-2 border"><code class="flex-1 text-sm font-mono">'+esc(t)+'</code><button onclick="copyToken(\''+t+'\')" class="text-blue-600 text-xs hover:underline">コピー</button></div>').join('')+'</div></div>';}catch(e){c.innerHTML='<div class="card p-4 bg-red-50 text-red-600 text-sm">発行失敗: '+japaneseError(e,'もう一度お試しください')+'</div>';}}

function copyToken(t){navigator.clipboard.writeText(t).then(()=>toast('コピーしました','success')).catch(()=>toast('手動でコピーしてください','error'));}

// === Notifications ===
function renderNotifications(container,sub) {
  const initial=sub==='self'?'self':'list';
  window._notifTab=initial;
  container.innerHTML='<div class="bg-white border-b px-4 py-3"><h2 class="font-bold text-gray-800 flex items-center gap-2"><i class="fas fa-bell text-red-500"></i>通知</h2><p class="screen-desc" style="padding:6px 0 0">届いた通知と、自分宛てのリマインダーをここでまとめて確認できます。未読があると下部ナビの「通知」に数字が表示されます。</p></div><div class="p-3"><div class="flex gap-2 mb-3"><button onclick="switchNotifTab(\'list\',this)" class="sub-nav-btn'+(initial==='list'?' active':'')+'"><i class="fas fa-list mr-1"></i>届いた通知</button><button onclick="switchNotifTab(\'self\',this)" class="sub-nav-btn'+(initial==='self'?' active':'')+'"><i class="fas fa-clock mr-1"></i>リマインダー</button><button id="notif-read-all" onclick="markAllNotificationsRead()" class="sub-nav-btn" style="margin-left:auto"><i class="fas fa-check-double mr-1"></i>すべて既読</button></div><div id="notif-list">'+loadingHTML('通知を読み込み中…')+'</div></div>';
  if(initial==='self')loadSelfNotifications();else loadNotifications();
}

function switchNotifTab(tab,btn){window._notifTab=tab;setSubHash(tab==='self'?'self':'');document.querySelectorAll('.sub-nav-btn').forEach(b=>b.classList.remove('active'));btn.classList.add('active');delete _listHtmlCache['notif-list'];delete _listIdCache['notif-list'];delete _listHtmlCache['self-notif-list'];delete _listIdCache['self-notif-list'];const c=document.getElementById('notif-list');if(c)c.innerHTML=loadingHTML('読み込み中…');if(tab==='list')loadNotifications();else if(tab==='self')loadSelfNotifications();}

async function loadSelfNotifications(opts){opts=opts||{};const c=document.getElementById('notif-list');if(!c)return;
  if(!document.getElementById('self-notif-list')){
    c.innerHTML='<div class="space-y-4"><div class="card p-4"><h3 class="font-bold text-sm mb-1">リマインダーを作る</h3><p class="text-sm text-gray-600 mb-3">指定した日時に、自分宛ての通知が届きます。</p><div><label class="form-label">通知内容</label><textarea id="self-notif-msg" class="form-input" rows="2" placeholder="例: 3限の数学、小テストがあります"></textarea></div><div><label class="form-label">予約日時（省略で今すぐ）</label><input id="self-notif-time" type="datetime-local" class="form-input"></div><button onclick="submitSelfNotification()" class="mt-2 '+POST_BTN_CLASS+'"><i class="fas fa-plus mr-1"></i>作成</button></div><div id="self-notif-list">'+loadingHTML('リマインダーを読み込み中…')+'</div></div>';
  }
  const l=document.getElementById('self-notif-list');if(!l)return;
  try{const r=await api('/api/admin/notifications/self');
  const html=!r.notifications.length?emptyHTML('fa-clock','リマインダーはまだありません','上の欄から、忘れたくないことを登録できます。'):r.notifications.map(n=>'<div class="card p-3 mb-2 flex justify-between items-center gap-3" data-new-id="selfnotif-'+n.id+'"><div><p class="text-sm">'+esc(n.title||n.message||'')+'</p><span class="text-xs text-gray-500">'+(n.scheduled_at?'予定: '+formatRelative(n.scheduled_at):'今すぐ')+'</span></div><button onclick="deleteSelfNotif('+n.id+')" class="text-red-600 text-sm font-semibold hover:underline flex-none">削除</button></div>').join('');
  applyListUpdate(l,html,{force:!opts.soft,silentNew:true});
  }catch(e){showListError(l,e,function(){loadSelfNotifications();},opts);}}
async function submitSelfNotification(){const msg=document.getElementById('self-notif-msg').value.trim();if(!msg){toast('メッセージを入力','error');return;}const scheduled=document.getElementById('self-notif-time').value||null;try{await api('/api/admin/notifications/self',{method:'POST',body:{message:msg,scheduled_at:scheduled?new Date(scheduled).toISOString():null}});document.getElementById('self-notif-msg').value='';document.getElementById('self-notif-time').value='';toast('作成しました','success');loadSelfNotifications();}catch(e){toast(japaneseError(e,'失敗'),'error');}}

async function deleteSelfNotif(id){if(!confirm('このリマインダーを削除しますか？'))return;try{await api('/api/admin/notifications/self/'+id,{method:'DELETE'});toast('削除しました','success');delete _listHtmlCache['self-notif-list'];loadSelfNotifications();}catch(e){toast(japaneseError(e,'削除に失敗しました。もう一度お試しください。'),'error');}}
async function renderPushStatus(ns){
  const el=document.getElementById('push-status');if(!el)return;
  const standalone=window.matchMedia&&window.matchMedia('(display-mode: standalone)').matches||window.navigator.standalone===true;
  if(!('Notification' in window)||!('PushManager' in window)){
    el.innerHTML='<b>この端末ではまだ通知を受け取れません。</b><br>iPad／iPhoneの場合は、Safariの共有ボタンから「ホーム画面に追加」して、そのアイコンから開いてください（iPadOS／iOS 16.4以上）。';
    return;
  }
  const perm=Notification.permission;
  let sub=null;
  try{const reg=await navigator.serviceWorker.ready;sub=await reg.pushManager.getSubscription();}catch{}
  let devices=0;
  try{const raw=ns&&ns.push_subscription;if(raw){const parsed=JSON.parse(raw);devices=Array.isArray(parsed)?parsed.length:1;}}catch{}
  const permText=perm==='granted'?'許可済み':(perm==='denied'?'ブロック中（ブラウザ／端末の設定で許可してください）':'未許可');
  el.innerHTML='この端末：<b>'+(sub?'通知に登録済み':'通知に未登録')+'</b>／許可：'+permText+'／登録端末：'+devices+'台'+(standalone?'／ホーム画面アプリで起動中':'')+(perm==='granted'&&!sub?'<br>登録が切れています。上の「プッシュ通知」を一度オフ→オンにするか、アプリを開き直してください。':'');
}
async function testPush(){
  try{
    let endpoint='';
    if('Notification' in window&&Notification.permission==='granted'&&'PushManager' in window){
      const r0=await ensurePushSubscription().catch(()=>null);
      if(r0&&r0.sub)endpoint=r0.sub.endpoint;
    }
    const r=await api('/api/admin/notifications/test',{method:'POST',body:endpoint?{endpoint:endpoint}:{}});
    if(r.error){toast(r.error,'error');}
    else toast(r.message||'送信しました',r.success?'success':'error');
    loadNotifSettings();
  }catch(e){toast('テスト失敗: '+japaneseError(e,'もう一度お試しください'),'error');}
}

let _lastNotifId = 0
let _lastNotifInit = false
function getLastReadNotifId() { return parseInt(localStorage.getItem('lastReadNotifId') || '0') }
function setLastReadNotifId(id) { localStorage.setItem('lastReadNotifId', String(id)) }
async function pollNotifications() { if(document.hidden){ setTimeout(pollNotifications, 60000); return; }
  try {
    const list = await api('/api/auth/notifications?peek=1')
    if (_lastNotifInit) {
      if (Notification.permission === 'granted') {
        for (const n of list.notifications || []) {
          if (n.id > _lastNotifId && n.title) {
            try { new Notification('部活動黒板', { body: n.title, icon: '/icons/icon-192.png' }) } catch {}
          }
        }
      }
    }
    if (list.notifications?.length) _lastNotifId = list.notifications[0].id
    _lastNotifInit = true
    updateNotifBadge()
  } catch {}
  setTimeout(pollNotifications, 60000)
}

async function loadNotifications(opts){opts=opts||{};const c=document.getElementById('notif-list');if(!c)return;if(!opts.soft&&!c.querySelector('.card'))c.innerHTML=loadingHTML('通知を読み込み中…');try{const r=await api('/api/auth/notifications');
const html=!r.notifications.length?emptyHTML('fa-bell-slash','通知はまだありません','新しいお知らせが届くと、ここに自動で表示されます。'):r.notifications.map(n=>{const unread=!n.is_read;return '<div class="card p-4 mb-2 flex items-start gap-3 cursor-pointer" data-nid="'+n.id+'" data-new-id="notif-'+n.id+'" onclick="openNotification('+n.id+','+jsArg(n.type||'')+','+jsArg(n.title||'')+')"><div class="w-8 h-8 rounded-full '+(unread?'bg-green-100':'bg-gray-200')+' flex items-center justify-center text-sm flex-none"><i class="fas '+(n.icon||'fa-bell')+' '+(unread?'text-green-700':'text-gray-400')+'"></i></div><div class="flex-1"><p class="text-sm '+(unread?'font-bold text-gray-900':'text-gray-500')+'">'+esc(n.title||n.message||n.body||'')+'</p><span class="text-xs text-gray-500">'+formatRelative(n.created_at)+(unread?' ・未読':'')+'</span></div>'+(unread?'<span class="w-2.5 h-2.5 rounded-full bg-red-500 flex-none mt-1.5"></span>':'')+'</div>';}).join('');
applyListUpdate(c,html,{force:!opts.soft,newLabel:'新しい通知があります'});updateNotifBadge();
}catch(e){showListError(c,e,function(){loadNotifications();},opts);}}


// 通知を押したら、その1件だけ既読にしてバッジを1つ減らし、該当画面へ飛ぶ（LINE方式）


// その画面を開いたら、同じ種類の通知はまとめて既読（LINE方式）
function markNotifTypeRead(prefix){
  api('/api/auth/notifications/read-by-type',{method:'POST',body:{prefix}}).then(()=>updateNotifBadge()).catch(()=>{});
}

async function markAllNotificationsRead(){
  try{await api('/api/auth/notifications/read-all',{method:'POST'});}catch(e){toast(japaneseError(e,'既読にできませんでした'),'error');return;}
  updateNotifBadge();loadNotifications();
  toast('すべて既読にしました','success');
}

async function openNotification(id,type,title){
  try{await api('/api/auth/notifications/'+id+'/read',{method:'POST'});}catch{}
  updateNotifBadge();
  const t=String(type||'');const ti=String(title||'');
  if(t==='opinion_box'||ti.includes('意見箱')){openOpinionBox();return;}
  if(t==='operator_message'||ti.includes('運営者からメッセージ')){contactOperator();return;}
  if(t.includes('message')){navigateTo('messages');return;}
  if(t.includes('question')){navigateTo('question');return;}
  if(t.includes('consult')){navigateTo('consult');return;}
  if(t.includes('club')){navigateTo('club');return;}
  if(t.includes('committee')){navigateTo('committee');return;}
  if(t.includes('bulletin')){navigateTo('bulletin');return;}
  if(t.includes('notice')||t.includes('post')){navigateTo('notice');return;}
  if(t.includes('profile')){navigateTo('settings');return;}
  loadNotifications({soft:true});
}

async function markNotifRead(id){setLastReadNotifId(id);loadNotifications();updateNotifBadge();try{await api('/api/auth/notifications/'+id+'/read',{method:'POST'})}catch{}setLastReadNotifId(id)}

function esc(str){if(!str)return '';return String(str).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#x27;');}
function jsArg(v){return esc(JSON.stringify(String(v==null?'':v)));}

// === Utilities ===
function toDate(d){if(!d)return null;if(typeof d==='string'&&(d.endsWith('Z')||d.includes('+'))&&d.includes('T'))return new Date(d);return new Date((d+'').replace(' ','T')+'Z');}
function formatRelative(d){if(!d)return '';const t=toDate(d);if(!t)return '';const n=new Date();const diff=(n-t)/1000;if(diff<60)return 'たった今';if(diff<3600)return Math.floor(diff/60)+'分前';if(diff<86400)return Math.floor(diff/3600)+'時間前';if(diff<172800)return '昨日';if(diff<2592000)return Math.floor(diff/86400)+'日前';return t.toLocaleDateString('ja-JP',{month:'short',day:'numeric',year:diff>31536000?'numeric':undefined});}

function formatDate(d){if(!d)return '';const t=toDate(d);if(!t)return '';return t.toLocaleDateString('ja-JP',{year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'});}

function renderFilePreview(url,type){if(!url||!/^\/api\/upload\/uploads\/[0-9]+\/[A-Za-z0-9._-]+$/.test(url))return '';const u=esc(url);if(type==='image')return '<img src="'+u+'" class="mt-2 max-h-64 rounded-lg object-contain border" onerror="this.style.display=\'none\'">';if(type==='pdf')return '<a href="'+u+'" target="_blank" rel="noopener" class="mt-2 flex items-center gap-2 text-blue-600 hover:underline text-sm"><i class="fas fa-file-pdf text-red-500"></i> PDF閲覧</a>';return'';}

function showModal(title,body,actions){const o=document.getElementById('modal-overlay'),c=document.getElementById('modal-box'),t=document.getElementById('modal-title'),b=document.getElementById('modal-body'),a=document.getElementById('modal-footer');if(!o)return;t.textContent=title;b.innerHTML=body;a.innerHTML='';(actions||[]).forEach(ac=>{const btn=document.createElement('button');btn.textContent=ac.label;btn.className=ac.className||'px-4 py-2 rounded-xl font-semibold';btn.onclick=async function(){if(btn.dataset.busy)return;const buttons=[...a.querySelectorAll('button')];const isCancel=/キャンセル|閉じる|スキップ/.test(ac.label);if(!isCancel){btn.dataset.busy='1';buttons.forEach(x=>x.disabled=true);btn.dataset.origText=btn.textContent;btn.innerHTML='<i class="fas fa-spinner fa-spin mr-1"></i>送信中…';}try{await ac.action();}finally{if(btn.isConnected){delete btn.dataset.busy;buttons.forEach(x=>x.disabled=false);if(btn.dataset.origText)btn.textContent=btn.dataset.origText;}}};a.appendChild(btn);});o.classList.remove('hidden');c.classList.add('modal-enter');}

function closeModal(){const o=document.getElementById('modal-overlay'),c=document.getElementById('modal-box');if(!o)return;c.classList.remove('modal-enter');o.classList.add('hidden');setTimeout(flushPendingListUpdates,50);}

function toast(msg,type){const tc=document.getElementById('toast-container');if(!tc)return;const t=document.createElement('div');t.className='toast toast-'+(type||'info');t.textContent=japaneseError({message:msg},type==='error'?'うまくいきませんでした。もう一度お試しください。':msg);tc.appendChild(t);setTimeout(()=>{t.classList.add('toast-out');setTimeout(()=>t.remove(),300);},3500);}

async function api(path,opts){
  const cfg=opts||{};const isForm=cfg.body instanceof FormData;
  let resp;
  try{
    resp=await fetch(path,{method:cfg.method||'GET',headers:isForm?{}:{'Content-Type':'application/json'},body:cfg.body?(isForm?cfg.body:JSON.stringify(cfg.body)):undefined,credentials:'include',signal:cfg.signal||AbortSignal.timeout(isForm?120000:20000)});
  }catch(e){
    const err=new Error(japaneseError(e));err.isOffline=isOfflineError(e);err.cause=e;throw err;
  }
  const ct=resp.headers.get('content-type')||'';
  if(cfg.noJson||ct.includes('text/')||ct.includes('application/octet-stream')){
    if(!resp.ok){const txt=await resp.text().catch(()=>'');const err=new Error(japaneseError({message:txt,status:resp.status}));err.status=resp.status;if(resp.status===401&&currentUser&&!path.startsWith('/api/auth/login'))handleSessionExpired();throw err;}
    return resp;
  }
  let data={};
  try{data=await resp.json();}catch{data={};}
  if(!resp.ok){
    const err=new Error(japaneseError({message:data.error||data.message||'',status:resp.status,code:data.code}));
    err.status=resp.status;err.code=data.code;err.data=data;
    if(resp.status===401&&currentUser&&!path.startsWith('/api/auth/login'))handleSessionExpired();
    throw err;
  }
  return data;
}

function logout(){fetch('/api/auth/logout',{method:'POST',credentials:'include'}).then(()=>{window.location.reload();}).catch(()=>{window.location.reload();});}

async function fetchWBGT(){const el=document.getElementById('wbgt-text');const prev=el?el.innerHTML:'';const hasData=prev&&prev!=='気象情報を取得中...'&&prev!=='気象情報取得失敗';if(!hasData&&el)el.innerHTML='気象情報を取得中...';const tm=setTimeout(function(){if(el&&el.innerHTML==='気象情報を取得中...')el.innerHTML='気象情報取得失敗';},4000);try{const d=await api('/api/weather/wn' + schoolQuery());clearTimeout(tm);if(!d||d.error){if(el&&!hasData)el.textContent='気象情報取得失敗';return;}const ta=d.temperature;const rh=d.humidity;const wc=d.weather_code;const pr=d.precipitation;let weather=d.weather_emoji+d.weather_label;if(pr>0&&(!wc||parseInt(wc)<=3)){weather='🌦弱い雨';}if(el&&ta!=null&&rh!=null){const tw=ta*Math.atan(0.151977*Math.sqrt(rh+8.313659))+Math.atan(ta+rh)-Math.atan(rh-1.676331)+0.00391838*Math.pow(rh,1.5)*Math.atan(0.023101*rh)-4.686035;const wbgt=0.7*tw+0.3*ta;let level='注意';let alert=null;if(wbgt>=31){level='危険';alert='運動は原則中止'}else if(wbgt>=28){level='危険';alert='激しい運動は中止'}else if(wbgt>=25){level='厳重警戒';alert='積極的に休息'}else if(wbgt>=21){level='警戒';alert='こまめに休息'}const lm={'危険':'text-red-300','厳重警戒':'text-yellow-300','警戒':'text-yellow-200','注意':'text-green-200'};el.innerHTML=(weather?esc(weather)+' ':'')+'<strong>'+esc(ta)+'°C</strong> 湿度'+esc(rh)+'% | WBGT: <strong>'+(Math.round(wbgt*10)/10)+'°C</strong> <span class="'+(lm[level]||'')+'">('+level+')</span>'+(alert?' <span class="text-yellow-200">⚠'+alert+'</span>':'');}else if(el&&!hasData){el.textContent='気象情報取得失敗';}}catch{clearTimeout(tm);if(el&&!hasData)el.textContent='気象情報取得失敗';}}
async function fetchDisasterInfo(){try{const r=await api('/api/disaster/current' + schoolQuery(),{signal:AbortSignal.timeout(5000)});const el=document.getElementById('disaster-text');const bar=document.getElementById('disaster-bar');if(el&&r.title){const lvLabel=r.level>=2?'[警戒レベル'+r.level+'] ':'['+r.level+'] ';el.innerHTML=lvLabel+esc(r.title);if(bar){bar.classList.remove('hidden','level2','level3','level4','level5');if(r.level>=5)bar.classList.add('level5');else if(r.level>=4)bar.classList.add('level4');else if(r.level>=3)bar.classList.add('level3');else if(r.level>=2)bar.classList.add('level2');bar.style.cursor='pointer';bar.onclick=function(){showWeatherModal();}}}else if(el){el.innerHTML='防災情報: 現在警報はありません';if(bar){bar.classList.remove('level2','level3','level4','level5');bar.style.cursor='pointer';bar.onclick=function(){showWeatherModal();}}}try{if(el&&r.title&&r.level>=3&&Notification.permission==='granted'&&!sessionStorage.getItem('disaster-notified')){new Notification('部活動黒板 - 気象警報',{body:r.title,icon:'/icons/icon-192.png'});sessionStorage.setItem('disaster-notified','1');}}catch{}}catch{const el=document.getElementById('disaster-text');if(el)el.innerHTML='防災情報: 現在警報はありません';const bar=document.getElementById('disaster-bar');if(bar){bar.classList.remove('level2','level3','level4','level5');bar.style.cursor='pointer';bar.onclick=function(){showWeatherModal();}}}}

async function showWeatherModal(){showModal('天気予報','<div class="skeleton h-48"></div>',[]);try{const r=await api('/api/weather/forecast' + schoolQuery());const f=r.forecasts?.[0];if(!f){document.getElementById('modal-body').innerHTML='<p class="text-sm text-gray-400 p-4">読み込めませんでした</p>';return;}const pops=f.pops||[];const wd=f.weather||'';const wd2=f.weatherTomorrow||'';const h='<div class="space-y-3 p-2">'+(wd?'<div class="border border-gray-300 rounded-lg p-3"><div class="text-lg font-bold mb-1">今日の天気</div><p class="text-sm leading-relaxed">'+(function(t){if(!t)return'';var parts=t.split(/\u3000/g).filter(Boolean);if(!parts.length)return'';var lines=[],cur='';var timeRe=/^(朝|昼前|昼過ぎ|昼頃|昼|夕方|夜|明け方|未明|主に)/;for(var i=0;i<parts.length;i++){var s=parts[i];if(timeRe.test(s)&&cur){lines.push(cur);cur=s;}else if(cur){cur=cur+' '+s;}else{cur=s;}}if(cur)lines.push(cur);return lines.map(function(s,i){var cls=i===0?'font-semibold text-base':'text-gray-600 text-sm mt-0.5';return'<div class="'+cls+'">'+esc(s)+'</div>';}).join('');})(wd)+'</p>'+(f.wind?'<p class="text-xs text-gray-500 mt-1">風: '+esc(f.wind)+'</p>':'')+'</div>':'')+(pops.length?'<div class="border border-gray-300 rounded-lg p-3"><div class="text-sm font-bold mb-2">降水確率</div><div class="grid grid-cols-4 gap-1 text-center">'+['6-12時','12-18時','18-24時','24-6時'].map((t,i)=>'<div><div class="text-xs text-gray-500">'+t+'</div><div class="text-xl font-bold'+(parseInt(pops[i])>=50?' text-blue-600':'')+'">'+(pops[i]||'-')+'%</div></div>').join('')+'</div></div>':'')+(f.temps?'<div class="border border-gray-300 rounded-lg p-3"><div class="text-sm font-bold mb-2">気温</div><div class="grid grid-cols-2 gap-2 text-center">'+(f.temps.today?'<div><div class="text-xs text-gray-500">日中</div><div class="text-xl font-bold">'+f.temps.today+'°C</div></div>':'')+(f.temps.tonight?'<div><div class="text-xs text-gray-500">夜</div><div class="text-xl font-bold">'+f.temps.tonight+'°C</div></div>':'')+'</div></div>':'')+(wd2?'<div class="border border-gray-300 rounded-lg p-3"><div class="text-sm font-bold mb-1">明日の天気</div><p class="text-sm leading-relaxed">'+(function(t){if(!t)return'';var parts=t.split(/\u3000/g).filter(Boolean);if(!parts.length)return'';var lines=[],cur='';var timeRe=/^(朝|昼前|昼過ぎ|昼頃|昼|夕方|夜|明け方|未明|主に)/;for(var i=0;i<parts.length;i++){var s=parts[i];if(timeRe.test(s)&&cur){lines.push(cur);cur=s;}else if(cur){cur=cur+' '+s;}else{cur=s;}}if(cur)lines.push(cur);return lines.map(function(s,i){var cls=i===0?'font-semibold text-base':'text-gray-600 text-sm mt-0.5';return'<div class="'+cls+'">'+esc(s)+'</div>';}).join('');})(wd2)+'</p>'+(f.windTomorrow?'<p class="text-xs text-gray-500 mt-1">風: '+esc(f.windTomorrow)+'</p>':'')+'</div>':'')+(f.publishingOffice?'<p class="text-xs text-gray-400 text-center">'+esc(f.publishingOffice)+' | '+esc((f.reportDatetime||'').slice(0,16).replace('T',' '))+'</p>':'')+'</div>';document.getElementById('modal-body').innerHTML=h;}catch{document.getElementById('modal-body').innerHTML='<p class="text-sm text-gray-400 p-4">読み込めませんでした</p>';}}async function fetchUnreadCount(){try{const r=await api('/api/messages/unread-count');const badge=document.getElementById('msg-badge');if(badge){badge.textContent=r.count>0?(r.count>99?'99+':r.count):'';badge.classList.toggle('hidden',r.count===0);}updateHeaderUnread();}catch{}}
async function updateNotifBadge(){try{const r=await api('/api/auth/notifications/unread-count');const cnt=r.count||0;const badge=document.getElementById('notif-badge');if(badge){if(cnt>0){badge.textContent=cnt>99?'99+':cnt;badge.classList.remove('hidden')}else badge.classList.add('hidden')}updateHeaderUnread();}catch{}}
function markAllNotifRead(){const el=document.getElementById('notif-list');if(!el)return;const ids=(el.querySelectorAll('[onclick^=markNotifRead]')||[]).length;const r=document.querySelectorAll('#notif-list .cursor-pointer');r.forEach(n=>{n.classList.remove('cursor-pointer');n.removeAttribute('onclick');});const max=Array.from(document.querySelectorAll('#notif-list .card')).reduce((m,c)=>{const m2=parseInt(c.getAttribute('data-nid')||'0');return m2>m?m2:m;},0);if(max>getLastReadNotifId())setLastReadNotifId(max);updateNotifBadge();}

function loadAdminEarthquake(){var c=document.getElementById('admin-content');if(!c)return;c.innerHTML='<div class="card p-4 test-card"><h3 class="font-bold mb-3"><i class="fas fa-bolt mr-2 text-gray-500"></i>地震テスト（テスト用）</h3><p class="text-sm text-gray-600 mb-3">管理者・先生向けの表示テストです。本物の警報ではありません。画面上部にテスト表示が出ます。</p><div class="flex gap-2 flex-wrap"><button onclick="testEarthquake(\'eew\')" class="test-btn"><i class="fas fa-bolt mr-1"></i>テスト用：緊急地震速報</button><button onclick="testEarthquake(\'info\')" class="test-btn"><i class="fas fa-wave-square mr-1"></i>テスト用：地震情報</button></div></div>';}
function loadAdminTV(){console.log('loadAdminTV called');var c=document.getElementById('admin-content');console.log('admin-content:',c);if(!c)return;c.innerHTML='<div class="card p-4"><h3 class="font-bold mb-3"><i class="fas fa-tv mr-2"></i>TV表示モード</h3><p class="text-sm text-gray-500 mb-3">委員会・部活動の投稿を大きな文字で表示します。iPad等をテレビにミラーリングしてご利用ください。</p><button onclick="showTVDisplay()" class="bg-gray-900 text-white px-6 py-3 rounded-xl font-bold text-lg hover:bg-gray-800 transition"><i class="fas fa-expand mr-2"></i>フルスクリーンで表示</button></div>';}
function showTVDisplay(){var o=document.createElement('div');o.id='tv-display';o.style.cssText='position:fixed;inset:0;z-index:9999;background:#0f172a;color:white;display:flex;flex-direction:column;';o.innerHTML='<div style="display:flex;justify-content:space-between;align-items:center;padding:12px 24px;background:#1e293b;border-bottom:2px solid #334155;flex-shrink:0"><h1 style="font-size:28px;font-weight:bold"><i class="fas fa-tv mr-2"></i>部活動黒板 - TV表示</h1><div style="display:flex;gap:8px;align-items:center"><span id="tv-clock" style="font-size:24px;font-family:monospace;color:#94a3b8"></span><button onclick="exitTVDisplay()" style="background:#ef4444;color:white;border:none;padding:8px 16px;border-radius:8px;font-size:14px;cursor:pointer;font-weight:600"><i class="fas fa-times mr-1"></i>閉じる</button></div></div><div id="tv-eq-bar" class="hidden" style="padding:12px 20px;display:flex;align-items:center;gap:12px;flex-shrink:0;font-size:16px;font-weight:700"><i class="fas fa-exclamation-triangle" style="font-size:20px"></i><span id="tv-eq-text"></span></div><div id="tv-content" style="flex:1;display:flex;flex-direction:column;overflow:hidden;"></div>';document.body.appendChild(o);updateTVClock();window._tvClockTimer=setInterval(updateTVClock,1000);api('/api/earthquake/current' + schoolQuery()).then(function(r){var eq=r&&r.eq;if(eq&&eq.id)_showEqBar(eq);}).catch(function(){});loadTVPosts();window._tvRefreshTimer=setInterval(loadTVPosts,120000);}
function updateTVClock(){var el=document.getElementById('tv-clock');if(!el)return;var d=new Date();el.textContent=d.toLocaleDateString('ja-JP',{month:'long',day:'numeric',weekday:'short'})+' '+d.toLocaleTimeString('ja-JP',{hour:'2-digit',minute:'2-digit'});}
function exitTVDisplay(){if(window._tvRefreshTimer)clearInterval(window._tvRefreshTimer);if(window._tvClockTimer)clearInterval(window._tvClockTimer);var el=document.getElementById('tv-display');if(el)el.remove();}
function latestPerTarget(arr){var m={};arr.forEach(function(p){if(p.target&&!m[p.target])m[p.target]=p;});return Object.keys(m).sort().map(function(k){return m[k];});}
async function loadTVPosts(){var c=document.getElementById('tv-content');if(!c)return;try{var r=await Promise.all([api('/api/posts?category=committee'),api('/api/posts?category=club'),api('/api/disaster/current' + schoolQuery()),api('/api/weather/wn' + schoolQuery())]);var cp=r[0].posts||[],cbp=r[1].posts||[],di=r[2],om=r[3];var banner='';if(di&&di.title&&di.level>=2){var lvColor={2:'#eab308',3:'#f97316',4:'#ef4444',5:'#a855f7'}[di.level]||'#ef4444';var lvLabel={2:'注意',3:'警戒',4:'危険',5:'非常事態'}[di.level]||'';banner='<div style="grid-column:1/-1;background:'+lvColor+';color:white;padding:10px 20px;display:flex;align-items:center;gap:12px;flex-shrink:0;animation:pulse-tv 2s infinite"><i class="fas fa-exclamation-triangle" style="font-size:20px"></i><span style="font-size:20px;font-weight:700;background:rgba(0,0,0,0.3);padding:2px 10px;border-radius:4px">レベル'+di.level+lvLabel+'</span><span style="font-size:24px;font-weight:600;flex:1">'+esc(di.title)+'</span><i class="fas fa-broadcast-tower" style="font-size:16px;animation:blink-tv 1s infinite"></i></div>';}var weatherInfo='';if(om&&!om.error){var wc=om.weather_code,wh=om.weather_emoji||'',wdesc=om.weather_label||'',pr=om.precipitation;if(pr>0&&(!wc||parseInt(wc)<=3)){wh='🌦';wdesc='弱い雨';}var ta=om.temperature,rh=om.humidity;var tw=ta*Math.atan(0.151977*Math.sqrt(rh+8.313659))+Math.atan(ta+rh)-Math.atan(rh-1.676331)+0.00391838*Math.pow(rh,1.5)*Math.atan(0.023101*rh)-4.686035;var wbgt=0.7*tw+0.3*ta;var wl='注意',wa='',wc2='#27ae60';if(wbgt>=31){wl='危険';wa='運動は原則中止';wc2='#ef4444'}else if(wbgt>=28){wl='危険';wa='激しい運動は中止';wc2='#e67e22'}else if(wbgt>=25){wl='厳重警戒';wa='積極的に休息';wc2='#f39c12'}else if(wbgt>=21){wl='警戒';wa='こまめに休息';wc2='#eab308'}weatherInfo='<div style="grid-column:1/-1;background:#1e293b;padding:6px 20px;display:flex;align-items:center;gap:16px;font-size:20px;flex-shrink:0;border-bottom:1px solid #334155"><span style="color:#94a3b8">'+esc(wh)+' '+esc(wdesc)+'</span><span style="color:#94a3b8"><i class="fas fa-thermometer-half mr-1"></i>'+esc(ta)+'°C</span><span style="color:#94a3b8"><i class="fas fa-tint mr-1"></i>'+esc(rh)+'%</span><span style="color:'+wc2+';font-weight:700"><i class="fas fa-sun mr-1"></i>WBGT: '+(Math.round(wbgt*10)/10)+'°C ('+wl+')</span>'+(wa?'<span style="color:#fbbf24;font-size:18px">⚠'+wa+'</span>':'')+'</div>';}cp=latestPerTarget(cp);cbp=latestPerTarget(cbp);var totalPosts=cp.length+cbp.length;var baseFs=Math.max(18,Math.min(28,Math.floor(360/Math.max(1,totalPosts))));var renderCol=function(posts,title,color){if(!posts.length)return'<div style="flex:1;display:flex;align-items:center;justify-content:center"><p style="color:#64748b;font-size:'+baseFs+'px;text-align:center">'+title+'の投稿はありません</p></div>';var cols=Math.max(1,Math.min(5,Math.ceil(posts.length/2)));var h='<div style="display:flex;flex-direction:column;flex:1;overflow:hidden">';h+='<h2 style="font-size:'+(baseFs+1)+'px;font-weight:bold;padding:4px 6px;border-bottom:2px solid '+color+';color:'+color+';flex-shrink:0"><i class="fas '+(title.indexOf('委員会')>=0?'fa-users':'fa-running')+' mr-1"></i>'+title+'</h2>';h+='<div style="flex:1;display:grid;grid-template-columns:repeat('+cols+',1fr);gap:2px;padding:3px;align-content:start">';posts.forEach(function(p){h+='<div style="background:#1e293b;border-radius:4px;padding:3px 5px;border-left:2px solid '+color+';font-size:'+baseFs+'px">'+(p.target?'<div style="color:'+color+';font-weight:700;font-size:'+(baseFs-1)+'px">'+esc(p.target)+'</div>':'')+'<div style="color:#e2e8f0;word-break:break-all">'+esc(p.title||p.content||'')+'</div></div>';});h+='</div></div>';return h;};c.innerHTML=banner+weatherInfo+'<div style="display:grid;grid-template-columns:1fr 1fr;gap:0;flex:1;overflow:hidden">'+renderCol(cp,'委員会連絡','#a855f7')+renderCol(cbp,'部活動連絡','#ef4444')+'</div>';}catch{c.innerHTML='<div style="display:flex;align-items:center;justify-content:center;height:100%;font-size:18px;color:#64748b">読み込みに失敗しました</div>';}}

// === 送信ボタン連打防止（主要フォーム共通） ===
(function(){
  const names=['doLogin','doRegister','doInit','submitSetup','submitPost','submitAsk','submitAnswer','submitClassPost','submitConsult','replyConsult','submitSelfNotification','deleteSelfNotif','createThread','sendMessage','sendFileMessage','submitNewSurvey','createCaptChatGroup','claimLostItem','deletePost','togglePinThread','deleteThread','removeThreadMember','contactAdmin','contactAdminDirect','resetMySetup','submitSurveyAnswer','submitPasswordChange','submitProfileEdit','submitBroadcast','submitUserEdit','deleteMessage','submitBulkCreateStudent','submitBulkCreateTeacher','submitBulkDelete','submitPEItem','submitRental','saveDeadline'];
  names.forEach(function(name){
    const orig=window[name];
    if(typeof orig!=='function'||orig._guarded)return;
    let running=false;
    const wrapped=async function(){
      if(running)return;
      running=true;
      const btn=(_lastClickedBtn&&Date.now()-_lastClickAt<3000&&_lastClickedBtn.isConnected)?_lastClickedBtn:null;
      const origHtml=btn?btn.innerHTML:null;
      if(btn&&!btn.disabled){
        btn.disabled=true;btn.setAttribute('aria-busy','true');
        if(/投稿|送信|作成|ログイン|登録|回答|保存|完了|相談|質問|削除/.test(btn.textContent||''))btn.innerHTML='<i class="fas fa-spinner fa-spin mr-1"></i>送信中…';
      }
      try{return await orig.apply(this,arguments);}
      finally{
        running=false;
        if(btn&&btn.isConnected){btn.disabled=false;btn.removeAttribute('aria-busy');if(origHtml!==null&&btn.innerHTML.includes('送信中'))btn.innerHTML=origHtml;}
      }
    };
    wrapped._guarded=true;
    window[name]=wrapped;
  });
})();

// ---- 運営者との直接メッセージ（管理ボード内。管理者・副管理者のみ）----
function opmsgTime(dt){try{const d=new Date(String(dt).replace(' ','T')+'Z');if(!isNaN(d))return d.toLocaleString('ja-JP',{timeZone:'Asia/Tokyo',month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'});}catch{}return dt||'';}
async function loadAdminOperatorMessages(){
  const c=document.getElementById('admin-content');if(!c)return;
  c.innerHTML='<div class="skeleton h-32"></div>';
  try{
    const r=await api('/api/admin/operator-messages');
    const msgs=r.messages||[];
    const badge=document.getElementById('opmsg-badge');if(badge)badge.textContent='';
    const bubbles=msgs.length?msgs.map(m=>{
      const mine=m.sender_type==='school';
      return '<div style="display:flex;flex-direction:column;align-items:'+(mine?'flex-end':'flex-start')+';margin-bottom:10px">'
        +'<div style="font-size:11px;color:#94a3b8;margin-bottom:2px">'+esc(mine?(m.sender_name||'管理者'):'運営者')+' '+esc(opmsgTime(m.created_at))+(mine?(m.is_read_by_operator?' ・既読':' ・未読'):'')+'</div>'
        +'<div style="max-width:85%;padding:10px 14px;border-radius:16px;white-space:pre-wrap;word-break:break-word;font-size:14px;line-height:1.6;'+(mine?'background:#15803d;color:#fff;border-bottom-right-radius:4px':'background:#f1f5f9;color:#1e293b;border-bottom-left-radius:4px')+'">'+esc(m.body)+'</div></div>';
    }).join(''):'<div class="empty-state"><i class="fas fa-comments"></i><p>まだメッセージはありません。下から運営者に送れます。</p></div>';
    c.innerHTML='<div class="card p-4"><h3 class="font-bold mb-1"><i class="fas fa-comments mr-2 text-green-700"></i>運営者メッセージ</h3>'
      +'<p class="text-xs text-gray-500 mb-3">この学校の管理者・副管理者と運営者だけが見られます。他校・先生・生徒には見えません。困ったことや要望をそのまま送ってください。</p>'
      +'<div id="opmsg-list" style="max-height:55vh;overflow-y:auto;padding:4px 2px">'+bubbles+'</div>'
      +'<div style="display:flex;gap:8px;margin-top:12px;align-items:flex-end"><textarea id="opmsg-input" class="form-input" rows="2" maxlength="2000" placeholder="運営者へのメッセージ（2000文字まで）" style="flex:1;min-height:52px"></textarea>'
      +'<button id="opmsg-send" onclick="sendAdminOperatorMessage()" class="primary-btn" style="min-height:52px;padding:0 22px;white-space:nowrap"><i class="fas fa-paper-plane mr-1"></i>送信</button></div>'
      +'<div style="text-align:right;margin-top:6px"><button onclick="loadAdminOperatorMessages()" class="text-xs text-blue-600" style="min-height:44px;padding:0 8px"><i class="fas fa-sync-alt mr-1"></i>新しい返事を確認</button></div></div>';
    const list=document.getElementById('opmsg-list');if(list)list.scrollTop=list.scrollHeight;
    const input=document.getElementById('opmsg-input');
    if(input)input.addEventListener('keydown',e=>{if((e.ctrlKey||e.metaKey)&&e.key==='Enter')sendAdminOperatorMessage();});
  }catch(e){c.innerHTML='<div class="empty-state"><i class="fas fa-exclamation-circle"></i><p>読み込めませんでした</p></div>';}
}
async function sendAdminOperatorMessage(){
  const input=document.getElementById('opmsg-input');const btn=document.getElementById('opmsg-send');
  if(!input||(btn&&btn.disabled))return;
  const text=input.value.trim();
  if(!text){toast('メッセージを入力してください','error');return;}
  if(btn){btn.disabled=true;btn.innerHTML='<i class="fas fa-spinner fa-spin mr-1"></i>送信中';}
  try{
    await api('/api/admin/operator-messages',{method:'POST',body:{body:text}});
    toast('運営者に送りました','success');
    loadAdminOperatorMessages();
  }catch(e){
    toast(japaneseError(e,'送信できませんでした'),'error');
    if(btn){btn.disabled=false;btn.innerHTML='<i class="fas fa-paper-plane mr-1"></i>送信';}
  }
}

// ---- 意見箱（生徒・先生→運営管理者。見られるのは運営管理者と本人だけ）----
function openOpinionBox(){markNotifTypeRead('opinion_box');
  const c=document.getElementById('tab-content');if(!c)return;
  c.innerHTML='<div class="bg-white border-b px-4 py-3 flex items-center gap-3">'
    +'<button onclick="navigateTo(\'settings\')" class="admin-action-btn" aria-label="設定に戻る"><i class="fas fa-arrow-left"></i></button>'
    +'<h2 class="font-bold text-gray-800 flex items-center gap-2"><i class="fas fa-inbox text-green-700"></i>意見箱</h2></div>'
    +'<div class="p-4"><div class="card p-4"><p class="text-sm text-gray-600 mb-3">意見・要望・困ったことを運営管理者に送れます。見られるのは運営管理者とあなただけです。学校の先生・管理者には見えません。返事が来ると通知されます。</p>'
    +'<div id="opinion-list" style="max-height:55vh;overflow-y:auto;padding:4px 2px"><div class="skeleton h-24"></div></div>'
    +'<div style="display:flex;gap:8px;margin-top:12px;align-items:flex-end"><textarea id="opinion-input" class="form-input" rows="2" maxlength="2000" placeholder="運営管理者への意見（2000文字まで）" style="flex:1;min-height:52px"></textarea>'
    +'<button id="opinion-send" onclick="sendOpinionBox()" class="primary-btn" style="min-height:52px;padding:0 22px;white-space:nowrap"><i class="fas fa-paper-plane mr-1"></i>送信</button></div>'
    +'<div style="text-align:right;margin-top:6px"><button onclick="loadOpinionBox()" class="text-xs text-blue-600" style="min-height:44px;padding:0 8px"><i class="fas fa-sync-alt mr-1"></i>新しい返事を確認</button></div>'
    +'</div></div>';
  const input=document.getElementById('opinion-input');
  if(input)input.addEventListener('keydown',e=>{if((e.ctrlKey||e.metaKey)&&e.key==='Enter')sendOpinionBox();});
  loadOpinionBox();
}
async function loadOpinionBox(){
  const list=document.getElementById('opinion-list');if(!list)return;
  try{
    const r=await api('/api/admin/opinion-box');
    const msgs=r.messages||[];
    list.innerHTML=msgs.length?msgs.map(m=>{
      const mine=m.sender_type==='user';
      return '<div style="display:flex;flex-direction:column;align-items:'+(mine?'flex-end':'flex-start')+';margin-bottom:10px">'
        +'<div style="font-size:11px;color:#94a3b8;margin-bottom:2px">'+esc(mine?'あなた':'運営管理者')+' '+esc(opmsgTime(m.created_at))+(mine?(m.is_read_by_operator?' ・既読':' ・未読'):'')+'</div>'
        +'<div style="max-width:85%;padding:10px 14px;border-radius:16px;white-space:pre-wrap;word-break:break-word;font-size:14px;line-height:1.6;'+(mine?'background:#15803d;color:#fff;border-bottom-right-radius:4px':'background:#f1f5f9;color:#1e293b;border-bottom-left-radius:4px')+'">'+esc(m.body)+'</div></div>';
    }).join(''):'<div class="empty-state"><i class="fas fa-inbox"></i><p>まだ意見はありません。下から運営管理者に送れます。</p></div>';
    list.scrollTop=list.scrollHeight;
  }catch(e){list.innerHTML='<div class="empty-state"><i class="fas fa-exclamation-circle"></i><p>読み込めませんでした</p></div>';}
}
async function sendOpinionBox(){
  const input=document.getElementById('opinion-input');const btn=document.getElementById('opinion-send');
  if(!input||(btn&&btn.disabled))return;
  const text=input.value.trim();
  if(!text){toast('意見を入力してください','error');return;}
  if(btn){btn.disabled=true;btn.innerHTML='<i class="fas fa-spinner fa-spin mr-1"></i>送信中';}
  try{
    await api('/api/admin/opinion-box',{method:'POST',body:{body:text}});
    toast('運営管理者に送りました','success');
    input.value='';
    loadOpinionBox();
  }catch(e){
    toast(japaneseError(e,'送信できませんでした'),'error');
  }finally{
    if(btn&&btn.isConnected){btn.disabled=false;btn.innerHTML='<i class="fas fa-paper-plane mr-1"></i>送信';}
  }
}
