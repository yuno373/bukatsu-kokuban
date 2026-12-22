// 運営管理者用「管理システム」画面（生徒・先生画面とは別デザイン）
// 学校一覧・作成・編集・停止・学校管理者の初期アカウント発行だけを行う。
export const opsHtml = `<!DOCTYPE html>
<html lang="ja">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>部活動黒板 管理システム</title>
<style>
  *{box-sizing:border-box;margin:0;padding:0}
  body{font-family:-apple-system,"Hiragino Kaku Gothic ProN","Noto Sans JP",sans-serif;background:#eef1f6;color:#1e293b;font-size:15px}
  .layout{display:flex;min-height:100vh}
  .sidebar{width:232px;flex:none;background:#0f172a;color:#cbd5e1;display:flex;flex-direction:column;position:sticky;top:0;height:100vh}
  .brand{padding:22px 20px;border-bottom:1px solid #1e293b}
  .brand h1{font-size:19px;color:#fff;letter-spacing:.04em}
  .brand p{font-size:12px;color:#94a3b8;margin-top:4px}
  .nav{padding:14px 12px;flex:1}
  .nav a{display:flex;align-items:center;gap:10px;min-height:48px;padding:12px;border-radius:10px;color:#cbd5e1;text-decoration:none;font-weight:600;margin-bottom:4px}
  .nav a.active{background:#1d4ed8;color:#fff}
  .nav a:hover{background:#1e293b;color:#fff}
  .side-foot{padding:16px 20px;border-top:1px solid #1e293b;font-size:13px}
  .side-foot button{margin-top:10px;width:100%;min-height:44px;padding:11px;border:1px solid #334155;background:transparent;color:#e2e8f0;border-radius:9px;cursor:pointer;font-weight:600}
  .main{flex:1;padding:28px;max-width:1240px;margin:0 auto;width:100%}
  .page-head{display:flex;align-items:center;justify-content:space-between;gap:16px;margin-bottom:20px;flex-wrap:wrap}
  .page-head h2{font-size:24px}
  .page-head p{color:#64748b;margin-top:4px}
  .cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:14px;margin-bottom:20px}
  .card{background:#fff;border-radius:14px;padding:18px;box-shadow:0 1px 3px rgba(15,23,42,.08)}
  .card .label{font-size:13px;color:#64748b;font-weight:700}
  .card .value{font-size:32px;font-weight:800;margin-top:6px}
  .panel{background:#fff;border-radius:14px;box-shadow:0 1px 3px rgba(15,23,42,.08);overflow:hidden;margin-bottom:20px}
  .panel-head{padding:16px 20px;border-bottom:1px solid #e2e8f0;display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap}
  .panel-head h3{font-size:17px}
  table{width:100%;border-collapse:collapse}
  th,td{padding:13px 16px;text-align:left;border-bottom:1px solid #eef2f7;vertical-align:middle}
  th{font-size:12px;color:#64748b;letter-spacing:.06em;background:#f8fafc}
  .badge{display:inline-block;padding:3px 10px;border-radius:999px;font-size:12px;font-weight:700}
  .badge.active{background:#dcfce7;color:#166534}
  .badge.suspended{background:#fee2e2;color:#991b1b}
  .code{font-family:ui-monospace,monospace;background:#f1f5f9;padding:2px 8px;border-radius:6px;font-size:13px}
  .btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;border:none;border-radius:10px;padding:12px 18px;min-height:48px;font-weight:700;cursor:pointer;font-size:15px;text-decoration:none;touch-action:manipulation;transition:transform .08s ease,filter .12s ease}
  .btn:active{transform:scale(.97);filter:brightness(.94)}
  button:focus-visible,a:focus-visible,input:focus-visible,select:focus-visible,textarea:focus-visible{outline:3px solid rgba(29,78,216,.5);outline-offset:2px}
  html{-webkit-tap-highlight-color:transparent}
  .btn.primary{background:#1d4ed8;color:#fff}
  .btn.ghost{background:#fff;border:1px solid #cbd5e1;color:#334155}
  .btn.danger{background:#fff;border:1px solid #fca5a5;color:#b91c1c}
  .btn.small{padding:10px 14px;min-height:44px;font-size:14px;border-radius:9px}
  .row-actions{display:flex;gap:6px;flex-wrap:wrap}
  .muted{color:#64748b;font-size:13px}
  .login-wrap{min-height:100vh;display:flex;align-items:center;justify-content:center;padding:20px;background:linear-gradient(135deg,#0f172a,#1e3a5f)}
  .login-card{background:#fff;border-radius:18px;padding:34px;width:100%;max-width:420px;box-shadow:0 24px 60px rgba(0,0,0,.35)}
  .login-card h1{font-size:23px;margin-bottom:6px}
  .login-card p{color:#64748b;margin-bottom:20px;line-height:1.6}
  label{display:block;font-size:13px;font-weight:700;color:#475569;margin:14px 0 6px}
  input,textarea,select{width:100%;min-height:48px;padding:12px 13px;border:1px solid #cbd5e1;border-radius:10px;font-size:16px;font-family:inherit;background:#fff}
  textarea{min-height:84px;resize:vertical;line-height:1.6}
  .error{display:none;background:#fef2f2;border:1px solid #fecaca;color:#b91c1c;border-radius:10px;padding:11px 13px;margin-bottom:14px;font-size:14px}
  .notice{background:#eff6ff;border:1px solid #bfdbfe;color:#1e40af;border-radius:10px;padding:12px 14px;line-height:1.65;font-size:14px;margin-bottom:16px}
  .modal-bg{position:fixed;inset:0;background:rgba(15,23,42,.55);display:none;align-items:flex-start;justify-content:center;padding:24px;z-index:50;overflow-y:auto}
  .modal{background:#fff;border-radius:16px;width:100%;max-width:640px;padding:26px;margin:auto}
  .modal h3{font-size:19px;margin-bottom:4px}
  .grid2{display:grid;grid-template-columns:1fr 1fr;gap:0 14px}
  .modal-actions{display:flex;justify-content:flex-end;gap:10px;margin-top:22px}
  .toast{position:fixed;top:18px;right:18px;background:#0f172a;color:#fff;padding:13px 18px;border-radius:11px;font-weight:700;z-index:99;display:none;box-shadow:0 10px 30px rgba(0,0,0,.25)}
  .hidden{display:none!important}
  @media (max-width:820px){
    .layout{flex-direction:column}
    .sidebar{width:100%;height:auto;position:static}
    .nav{display:flex;gap:6px;padding:10px 12px}
    .nav a{flex:1;justify-content:center}
    .side-foot{display:flex;align-items:center;gap:12px}
    .side-foot button{width:auto;margin-top:0}
    .main{padding:18px 14px}
    .grid2{grid-template-columns:1fr}
    table,thead,tbody,tr,th,td{display:block}
    thead{display:none}
    tr{border-bottom:1px solid #e2e8f0;padding:10px 4px}
    td{border-bottom:none;padding:6px 14px}
  }
</style>
</head>
<body>
<div id="login-view" class="login-wrap hidden">
  <div class="login-card">
    <h1>部活動黒板 管理システム</h1>
    <p id="login-desc">運営管理者専用です。学校の作成と管理だけを行います。学校内の投稿や相談の内容はここでは見られません（意見箱に送られた意見だけ見られます）。</p>
    <div id="login-error" class="error"></div>
    <div id="setup-fields" class="hidden">
      <label>セットアップキー</label>
      <input id="setup-key" type="password" autocomplete="off" placeholder="環境変数 OPERATOR_SETUP_KEY の値">
      <label>表示名</label>
      <input id="setup-name" type="text" placeholder="例：運営管理者">
    </div>
    <label>ユーザー名</label>
    <input id="login-username" type="text" autocomplete="username" autocapitalize="none">
    <label>パスワード</label>
    <input id="login-password" type="password" autocomplete="current-password">
    <button id="login-btn" class="btn primary" style="width:100%;justify-content:center;margin-top:22px;padding:13px" onclick="doLogin()">ログイン</button>
  </div>
</div>

<div id="app-view" class="layout hidden">
  <aside class="sidebar">
    <div class="brand"><h1>部活動黒板 管理システム</h1><p>運営管理者コンソール</p></div>
    <nav class="nav">
      <a href="#" id="nav-schools" class="active" onclick="showSection('schools');return false">🏫 学校一覧</a>
      <a href="#" id="nav-diag" onclick="showSection('diag');return false">🩺 システム診断<span id="diag-badge" class="badge suspended hidden" style="margin-left:auto"></span></a>
      <a href="#" id="nav-audit" onclick="showSection('audit');return false">📋 操作履歴<span id="audit-badge" class="badge suspended hidden" style="margin-left:auto"></span></a>
      <a href="#" id="nav-usage" onclick="showSection('usage');return false">📊 使用量・遮断履歴<span id="blocks-badge" class="badge suspended hidden" style="margin-left:auto"></span></a>
      <a href="#" id="nav-messages" onclick="showSection('messages');return false">💬 メッセージ<span id="messages-badge" class="badge suspended hidden" style="margin-left:auto"></span></a>
      <a href="#" id="nav-opinion" onclick="showSection('opinion');return false">📮 意見箱<span id="opinion-badge" class="badge suspended hidden" style="margin-left:auto"></span></a>
      <a href="#" id="nav-bulletin" onclick="showSection('bulletin');return false">📢 掲示板</a>
    </nav>
    <div class="side-foot">
      <div id="operator-name">-</div>
      <button onclick="openPasswordChange()">パスワード変更</button>
      <button onclick="doLogout()">ログアウト</button>
    </div>
  </aside>
  <main class="main">
    <section id="section-schools">
      <div class="page-head">
        <div><h2>学校一覧</h2><p>学校を作ると、その学校の管理者が生徒・先生のアカウントを作ります。</p></div>
        <button class="btn primary" onclick="openCreate()">＋ 学校を作成</button>
      </div>
      <div class="cards">
        <div class="card"><div class="label">学校数</div><div class="value" id="stat-schools">-</div></div>
        <div class="card"><div class="label">利用中の学校</div><div class="value" id="stat-active">-</div></div>
        <div class="card"><div class="label">全校のユーザー</div><div class="value" id="stat-users">-</div></div>
        <div class="card"><div class="label">全校の投稿</div><div class="value" id="stat-posts">-</div></div>
      </div>
      <div class="notice">ここで見られるのは学校ごとの人数・投稿数などの概況だけです。投稿・相談・生徒同士のメッセージの内容は運営管理者にも表示されません（学校管理者との「メッセージ」、生徒・先生からの「意見箱」、運営管理者が出す「掲示板」のお知らせだけは連絡用に読み書きできます）。</div>
      <div class="panel">
        <div class="panel-head"><h3>登録学校</h3><span class="muted" id="schools-updated"></span></div>
        <table>
          <thead><tr><th>学校</th><th>状態</th><th>ユーザー</th><th>投稿</th><th>最終投稿</th><th>操作</th></tr></thead>
          <tbody id="schools-body"><tr><td colspan="6" class="muted">読み込み中…</td></tr></tbody>
        </table>
      </div>
    </section>
    <section id="section-diag" class="hidden">
      <div class="page-head">
        <div><h2>システム診断</h2><p>毎日朝6時に全学校を自動でチェックし、結果がここに自動報告されます。異常・警告のときはバッジとプッシュ通知でお知らせします。</p></div>
        <div style="display:flex;gap:8px;flex-wrap:wrap">
          <button class="btn ghost" onclick="enablePush()">🔔 異常通知を有効にする</button>
          <button class="btn primary" id="diag-run-btn" onclick="runDiag()">今すぐ診断</button>
        </div>
      </div>
      <div id="diag-summary" class="notice">読み込み中…</div>
      <div id="diag-body"></div>
      <div class="panel">
        <div class="panel-head"><h3>診断履歴</h3></div>
        <table>
          <thead><tr><th>日付</th><th>実行</th><th>結果</th><th>時刻</th></tr></thead>
          <tbody id="diag-history"><tr><td colspan="4" class="muted">読み込み中…</td></tr></tbody>
        </table>
      </div>
    </section>
    <section id="section-usage" class="hidden">
      <div class="page-head">
        <div><h2>使用量・遮断履歴</h2><p>データベース（D1）とファイル保存（R2）の使用量と、他校アクセスの遮断履歴です。開いた時と更新ボタンを押した時だけ取得します。</p></div>
        <button class="btn primary" id="usage-refresh-btn" onclick="loadUsage()">🔄 使用量を更新</button>
      </div>
      <div id="usage-body"><div class="notice">読み込み中…</div></div>
      <div class="panel">
        <div class="panel-head"><h3>🚫 他校アクセス遮断履歴</h3><span class="muted" id="blocks-summary"></span></div>
        <table>
          <thead><tr><th>日時</th><th>学校・実行者</th><th>内容</th><th>措置</th></tr></thead>
          <tbody id="blocks-body"><tr><td colspan="4" class="muted">読み込み中…</td></tr></tbody>
        </table>
      </div>
    </section>
    <section id="section-messages" class="hidden">
      <div class="page-head"><div><h2>メッセージ</h2><p>各学校の管理者・副管理者と直接やり取りできます。学校ごとに分かれていて、他校には見えません。</p></div>
      <button class="btn primary" onclick="loadOpsThreads()">🔄 更新</button></div>
      <div class="panel"><div class="panel-head"><h3>学校ごとのスレッド</h3><span class="muted" id="threads-summary"></span></div>
      <div id="threads-body"><p class="muted" style="padding:14px">読み込み中…</p></div></div>
      <div class="panel hidden" id="thread-panel">
        <div class="panel-head"><h3 id="thread-title">-</h3><span class="muted">この学校の管理者・副管理者だけが見られます</span></div>
        <div id="thread-messages" style="max-height:55vh;overflow-y:auto;padding:14px"></div>
        <div style="display:flex;gap:8px;padding:0 14px 14px;align-items:flex-end">
          <textarea id="thread-input" rows="2" maxlength="2000" placeholder="この学校の管理者へのメッセージ（2000文字まで）" style="flex:1;min-height:52px;padding:10px;border:1px solid #cbd5e1;border-radius:10px;font-size:16px"></textarea>
          <button class="btn primary" id="thread-send" onclick="sendOpsMessage()" style="min-height:52px;padding:0 22px">送信</button>
        </div>
      </div>
    </section>
    <section id="section-opinion" class="hidden">
      <div class="page-head"><div><h2>意見箱</h2><p>生徒・先生から運営管理者への意見です。学校ごとに分かれていて、学校の管理者・先生には見えません。返信は投稿した本人にだけ届きます。</p></div>
      <button class="btn primary" onclick="loadOpinionThreads()">🔄 更新</button></div>
      <div class="panel"><div class="panel-head"><h3>学校ごとの意見</h3><span class="muted" id="opinion-summary"></span></div>
      <div id="opinion-threads-body"><p class="muted" style="padding:14px">読み込み中…</p></div></div>
      <div class="panel hidden" id="opinion-panel">
        <div class="panel-head"><h3 id="opinion-title">-</h3><span class="muted">運営管理者と本人だけが見られます</span></div>
        <div id="opinion-messages" style="max-height:55vh;overflow-y:auto;padding:14px"></div>
        <div style="display:flex;gap:8px;padding:0 14px 14px;align-items:flex-end">
          <textarea id="opinion-input" rows="2" maxlength="2000" placeholder="投稿した本人への返信（2000文字まで）" style="flex:1;min-height:52px;padding:10px;border:1px solid #cbd5e1;border-radius:10px;font-size:16px"></textarea>
          <button class="btn primary" id="opinion-send" onclick="sendOpinionReply()" style="min-height:52px;padding:0 22px">返信</button>
        </div>
      </div>
    </section>
    <section id="section-bulletin" class="hidden">
      <div class="page-head"><div><h2>掲示板</h2><p>掲示板は運営管理者だけが投稿できます。学校の生徒・先生・管理者は見るだけです。「システムを修正します」などのお知らせをここから出してください。投稿すると対象の全員に通知されます。</p></div>
      <button class="btn primary" onclick="loadBulletin()">🔄 更新</button></div>
      <div class="panel"><div class="panel-head"><h3>新しいお知らせ</h3></div>
        <div style="padding:14px;display:flex;flex-direction:column;gap:10px">
          <label style="font-size:13px;font-weight:600">宛先
            <select id="bulletin-school" style="display:block;width:100%;min-height:48px;margin-top:4px;padding:8px;border:1px solid #cbd5e1;border-radius:10px;font-size:16px"><option value="">全校</option></select></label>
          <label style="font-size:13px;font-weight:600">タイトル（任意）
            <input id="bulletin-title" maxlength="200" placeholder="例: システム修正のお知らせ" style="display:block;width:100%;min-height:48px;margin-top:4px;padding:8px;border:1px solid #cbd5e1;border-radius:10px;font-size:16px;box-sizing:border-box"></label>
          <label style="font-size:13px;font-weight:600">内容
            <textarea id="bulletin-content" rows="4" maxlength="5000" placeholder="例: 今夜21時ごろシステムを修正します。その間つながりにくくなることがあります。" style="display:block;width:100%;margin-top:4px;padding:10px;border:1px solid #cbd5e1;border-radius:10px;font-size:16px;box-sizing:border-box"></textarea></label>
          <div style="display:flex;gap:16px;flex-wrap:wrap;align-items:center">
            <label style="font-size:14px"><input type="checkbox" id="bulletin-important" style="width:20px;height:20px;vertical-align:-4px"> 重要として上に固定</label>
            <label style="font-size:13px;font-weight:600">表示期限
              <select id="bulletin-expires" style="min-height:44px;padding:6px;border:1px solid #cbd5e1;border-radius:10px;font-size:15px">
                <option value="0">期限なし</option><option value="7">7日</option><option value="30" selected>30日</option><option value="60">60日</option>
              </select></label>
            <button class="btn primary" id="bulletin-send" onclick="sendBulletin()" style="min-height:52px;padding:0 26px;margin-left:auto">掲示板に出す</button>
          </div>
        </div>
      </div>
      <div class="panel"><div class="panel-head"><h3>出しているお知らせ</h3><span class="muted" id="bulletin-summary"></span></div>
      <div id="bulletin-list"><p class="muted" style="padding:14px">読み込み中…</p></div></div>
    </section>
    <section id="section-audit" class="hidden">
      <div class="page-head"><div><h2>操作履歴</h2><p>学校の作成・停止・管理者発行と、各校の先生パスワード変更（学校名・当事者・日時だけ）の記録です。投稿・相談の内容は表示されません。</p></div></div>
      <div id="pw-change-notice" class="notice hidden"></div>
      <div class="panel">
        <table>
          <thead><tr><th>日時</th><th>操作</th><th>内容</th><th>実行者</th></tr></thead>
          <tbody id="audit-body"><tr><td colspan="4" class="muted">読み込み中…</td></tr></tbody>
        </table>
      </div>
    </section>
  </main>
</div>

<div id="modal-bg" class="modal-bg">
  <div class="modal">
    <h3 id="modal-title"></h3>
    <p class="muted" id="modal-desc"></p>
    <div id="modal-error" class="error" style="margin-top:14px"></div>
    <div id="modal-body"></div>
    <div class="modal-actions">
      <button class="btn ghost" onclick="closeModal()">キャンセル</button>
      <button class="btn primary" id="modal-submit" onclick="submitModal()">保存</button>
    </div>
  </div>
</div>
<div id="toast" class="toast"></div>

<script>
var schools=[], modalMode=null, modalSchoolId=null, setupRequired=false;
function esc(s){return String(s==null?'':s).replace(/[&<>"']/g,function(c){return{'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c];});}
function toast(msg){var t=document.getElementById('toast');t.textContent=msg;t.style.display='block';setTimeout(function(){t.style.display='none';},3200);}
async function api(path,opts){
  opts=opts||{};
  var res=await fetch(path,{method:opts.method||'GET',headers:{'Content-Type':'application/json'},body:opts.body?JSON.stringify(opts.body):undefined});
  var data=await res.json().catch(function(){return{};});
  if(!res.ok)throw new Error(data.error||'エラーが発生しました');
  return data;
}
function fmtDate(v){if(!v)return'-';var d=new Date(String(v).replace(' ','T')+'Z');if(isNaN(d))return v;return d.toLocaleString('ja-JP',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'});}
async function init(){
  try{
    var me=await api('/api/ops/me');
    setupRequired=!!me.setup_required;
    if(me.operator){showApp(me.operator);}
    else{
      document.getElementById('login-view').classList.remove('hidden');
      if(setupRequired){
        document.getElementById('setup-fields').classList.remove('hidden');
        document.getElementById('login-desc').textContent='初回設定です。運営管理者アカウントを作成してください。パスワードは10文字以上です。';
        document.getElementById('login-btn').textContent='運営管理者を作成';
      }
    }
  }catch(e){document.getElementById('login-view').classList.remove('hidden');}
}
async function doLogin(){
  var err=document.getElementById('login-error');err.style.display='none';
  var username=document.getElementById('login-username').value.trim();
  var password=document.getElementById('login-password').value;
  try{
    if(setupRequired){
      await api('/api/ops/setup',{method:'POST',body:{username:username,password:password,name:document.getElementById('setup-name').value.trim(),setup_key:document.getElementById('setup-key').value}});
      setupRequired=false;toast('運営管理者を作成しました');
    }
    var r=await api('/api/ops/login',{method:'POST',body:{username:username,password:password}});
    showApp(r.operator);
  }catch(e){err.textContent=e.message;err.style.display='block';}
}
function showApp(operator){
  document.getElementById('login-view').classList.add('hidden');
  document.getElementById('app-view').classList.remove('hidden');
  document.getElementById('operator-name').textContent=(operator.name||operator.username)+' さん';
  loadSchools();loadAuditBadge();loadDiagBadge();loadMessagesBadge();loadOpinionBadge();
}
async function doLogout(){await api('/api/ops/logout',{method:'POST'}).catch(function(){});location.reload();}
function showSection(name){
  document.getElementById('section-schools').classList.toggle('hidden',name!=='schools');
  document.getElementById('section-diag').classList.toggle('hidden',name!=='diag');
  document.getElementById('section-audit').classList.toggle('hidden',name!=='audit');
  document.getElementById('section-usage').classList.toggle('hidden',name!=='usage');
  document.getElementById('section-messages').classList.toggle('hidden',name!=='messages');
  document.getElementById('section-opinion').classList.toggle('hidden',name!=='opinion');
  document.getElementById('section-bulletin').classList.toggle('hidden',name!=='bulletin');
  document.getElementById('nav-schools').classList.toggle('active',name==='schools');
  document.getElementById('nav-diag').classList.toggle('active',name==='diag');
  document.getElementById('nav-audit').classList.toggle('active',name==='audit');
  document.getElementById('nav-usage').classList.toggle('active',name==='usage');
  document.getElementById('nav-messages').classList.toggle('active',name==='messages');
  document.getElementById('nav-opinion').classList.toggle('active',name==='opinion');
  document.getElementById('nav-bulletin').classList.toggle('active',name==='bulletin');
  if(name==='messages')loadOpsThreads();
  if(name==='opinion')loadOpinionThreads();
  if(name==='bulletin')loadBulletin();
  if(name==='audit')loadAudit();
  if(name==='diag')loadDiag();
  if(name==='usage'){loadUsage();loadBlocks();}
}
var diagLabels={ok:'正常',warn:'警告',error:'異常'};
var diagIcons={ok:'✅',warn:'⚠️',error:'🚨'};
function diagBadge(st){return '<span class="badge '+(st==='ok'?'active':'suspended')+'">'+(diagIcons[st]||'')+' '+(diagLabels[st]||st)+'</span>';}
function diagChecksHtml(checks){
  return '<table><tbody>'+(checks||[]).map(function(ch){
    return '<tr><td style="white-space:nowrap">'+diagBadge(ch.status)+'</td><td><strong>'+esc(ch.name)+'</strong><br><span class="muted">'+esc(ch.message)+'</span></td></tr>';
  }).join('')+'</tbody></table>';
}
async function loadDiagBadge(){try{var r=await api('/api/ops/diagnostics');var n=r.alert_count||0;var b=document.getElementById('diag-badge');b.textContent=n;b.classList.toggle('hidden',!n);}catch(e){}}
async function loadDiag(){
  var r=await api('/api/ops/diagnostics');
  var n=r.alert_count||0;var b=document.getElementById('diag-badge');b.textContent=n;b.classList.toggle('hidden',!n);
  var sum=document.getElementById('diag-summary');
  var body=document.getElementById('diag-body');
  if(!r.latest||!r.latest.report){
    sum.textContent='まだ診断結果がありません。朝6時の自動診断を待つか、「今すぐ診断」を押してください。';
    body.innerHTML='';
  }else{
    var rep=r.latest.report;
    sum.innerHTML='直近の診断：<strong>'+esc(rep.run_date)+'</strong>（'+(rep.trigger==='auto'?'自動・朝6時':'手動')+'）'+diagBadge(rep.status)
      +' 全'+rep.summary.schools+'校中 正常'+rep.summary.ok+'・警告'+rep.summary.warn+'・異常'+rep.summary.error;
    // 警告・異常の学校だけ開いて見せ、正常な学校は「正常 ○校」にまとめる
    var schools=rep.schools||[];
    var alertSchools=schools.filter(function(s){return s.status!=='ok';});
    var okSchools=schools.filter(function(s){return s.status==='ok';});
    var globalBad=(rep.global_checks||[]).filter(function(ch){return ch.status!=='ok';});
    var html='';
    if(globalBad.length){
      html+='<div class="panel"><div class="panel-head"><h3>全体</h3>'+diagBadge(rep.status)+'</div>'
        +diagChecksHtml(globalBad)
        +'<details><summary style="padding:12px 14px;cursor:pointer;min-height:48px">全体の全項目を見る</summary>'+diagChecksHtml(rep.global_checks)+'</details></div>';
    }else{
      html+='<div class="panel"><details><summary style="padding:14px;cursor:pointer;min-height:52px;font-weight:700">全体 '+diagBadge('ok')+' <span class="muted" style="font-weight:400">開くと詳細が見られます</span></summary>'
        +diagChecksHtml(rep.global_checks)+'</details></div>';
    }
    if(alertSchools.length){
      html+=alertSchools.map(function(s){
        var bad=(s.checks||[]).filter(function(ch){return ch.status!=='ok';});
        return '<div class="panel"><div class="panel-head"><h3>'+esc(s.name)+' <span class="code">/s/'+esc(s.code)+'</span></h3>'+diagBadge(s.status)+'</div>'
          +diagChecksHtml(bad)
          +'<details><summary style="padding:12px 14px;cursor:pointer;min-height:48px">この学校の全項目を見る</summary>'+diagChecksHtml(s.checks)+'</details></div>';
      }).join('');
    }else{
      html+='<div class="panel"><div class="panel-head"><h3>学校ごとの診断</h3>'+diagBadge('ok')+'</div><p class="muted" style="padding:14px">警告・異常の学校はありません。</p></div>';
    }
    if(okSchools.length){
      html+='<div class="panel"><details><summary style="padding:14px;cursor:pointer;min-height:52px;font-weight:700">✅ 正常 '+okSchools.length+'校 <span class="muted" style="font-weight:400">開くと学校名と詳細が見られます</span></summary>'
        +okSchools.map(function(s){
          return '<details style="border-top:1px solid #e2e8f0"><summary style="padding:12px 14px;cursor:pointer;min-height:48px"><strong>'+esc(s.name)+'</strong> <span class="code">/s/'+esc(s.code)+'</span> '+diagBadge(s.status)+'</summary>'
            +diagChecksHtml(s.checks)+'</details>';
        }).join('')
        +'</details></div>';
    }
    body.innerHTML=html;
  }
  var hist=document.getElementById('diag-history');
  hist.innerHTML=(r.history||[]).length?(r.history.map(function(h){
    return '<tr><td>'+esc(h.run_date)+'</td><td>'+(h.trigger_type==='auto'?'自動':'手動')+'</td><td>'+diagBadge(h.status)+'</td><td>'+fmtDate(h.created_at)+'</td></tr>';
  }).join('')):'<tr><td colspan="4" class="muted">記録がありません。</td></tr>';
}
async function runDiag(){
  var btn=document.getElementById('diag-run-btn');if(btn.disabled)return;
  btn.disabled=true;btn.textContent='診断中…';
  try{await api('/api/ops/diagnostics/run',{method:'POST',body:{}});toast('診断が完了しました');await loadDiag();}
  catch(e){alert(e.message);}
  btn.disabled=false;btn.textContent='今すぐ診断';
}
async function enablePush(){
  try{
    if(!('serviceWorker' in navigator)||!('PushManager' in window)){alert('このブラウザはプッシュ通知に対応していません');return;}
    var perm=await Notification.requestPermission();
    if(perm!=='granted'){alert('通知が許可されませんでした');return;}
    var reg=await navigator.serviceWorker.register('/sw.js');
    var keyRes=await fetch('/api/notifications/vapid-key').then(function(r){return r.json();});
    if(!keyRes.publicKey){alert('通知キーが未設定です');return;}
    var raw=atob(keyRes.publicKey.replace(/-/g,'+').replace(/_/g,'/'));
    var arr=new Uint8Array(raw.length);for(var i=0;i<raw.length;i++)arr[i]=raw.charCodeAt(i);
    var sub=await reg.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:arr});
    await api('/api/ops/push-subscribe',{method:'POST',body:{subscription:sub.toJSON()}});
    toast('異常・警告の通知を有効にしました');
  }catch(e){alert('通知の有効化に失敗しました: '+e.message);}
}

function fmtBytes(n){
  if(n==null)return'取得できません';
  if(n<1024)return n+' B';
  if(n<1048576)return (Math.round(n/102.4)/10)+' KB';
  if(n<1073741824)return (Math.round(n/104857.6)/10)+' MB';
  return (Math.round(n/107374182.4)/10)+' GB';
}
function fmtNum(n){return n==null?'取得できません':Number(n).toLocaleString('ja-JP');}
function usageBar(label,valueText,percent,limitText){
  var bar='';
  if(percent!=null){
    var w=Math.min(100,percent);
    var color=percent>=90?'#dc2626':percent>=70?'#d97706':'#1d4ed8';
    bar='<div style="background:#e2e8f0;border-radius:999px;height:12px;margin-top:8px;overflow:hidden">'
      +'<div style="background:'+color+';height:100%;width:'+w+'%"></div></div>'
      +'<div class="muted" style="margin-top:4px">無料枠 '+esc(limitText)+' の '+percent+'%</div>';
  }else{
    bar='<div class="muted" style="margin-top:4px">無料枠 '+esc(limitText)+'</div>';
  }
  return '<div class="card"><div class="label">'+esc(label)+'</div>'
    +'<div class="value" style="font-size:24px">'+esc(valueText)+'</div>'+bar+'</div>';
}
async function loadUsage(){
  var btn=document.getElementById('usage-refresh-btn');
  var body=document.getElementById('usage-body');
  if(btn.disabled)return;
  btn.disabled=true;btn.textContent='取得中…';
  try{
    var u=await api('/api/ops/usage');
    var d=u.d1||{},r=u.r2||{};
    var html='<p class="muted" style="margin-bottom:12px">取得時刻：'+new Date(u.fetched_at).toLocaleString('ja-JP')+'</p>';
    html+='<h3 style="margin:6px 0 12px">🗄 データベース（D1）</h3><div class="cards">'
      +usageBar('DBサイズ',fmtBytes(d.size_bytes),d.size_percent,fmtBytes(d.size_limit_bytes))
      +usageBar('今日の行読み取り（UTC・朝9時リセット）',
          d.account_rows_read_today!=null?fmtNum(d.account_rows_read_today)+' 行（全DB）':(d.rows_read_today!=null?fmtNum(d.rows_read_today)+' 行':'取得できません'),
          d.rows_read_percent,fmtNum(d.rows_read_limit)+' 行/日')
      +usageBar('今日の行書き込み（UTC・朝9時リセット）',
          d.account_rows_written_today!=null?fmtNum(d.account_rows_written_today)+' 行（全DB）':(d.rows_written_today!=null?fmtNum(d.rows_written_today)+' 行':'取得できません'),
          d.rows_written_percent,fmtNum(d.rows_written_limit)+' 行/日')
      +'</div>';
    var d1extra=[];
    if(d.num_tables!=null)d1extra.push('テーブル数 '+d.num_tables);
    if(d.rows_read_today!=null&&d.account_rows_read_today!=null)d1extra.push('このDBの読み取り '+fmtNum(d.rows_read_today)+' 行 / 書き込み '+fmtNum(d.rows_written_today)+' 行');
    if(d.read_queries_today!=null)d1extra.push('今日のクエリ数 読み取り '+fmtNum(d.read_queries_today)+' / 書き込み '+fmtNum(d.write_queries_today));
    if(d1extra.length)html+='<p class="muted" style="margin-bottom:12px">'+esc(d1extra.join('　'))+'</p>';
    (d.notes||[]).forEach(function(n){html+='<div class="notice">⚠️ '+esc(n)+'</div>';});
    if(d.table_counts&&d.table_counts.length){
      html+='<div class="panel"><div class="panel-head"><h3>テーブル行数（実測）</h3></div><table><tbody>'
        +d.table_counts.map(function(t){return '<tr><td>'+esc(t.table)+'</td><td>'+fmtNum(t.rows)+' 行</td></tr>';}).join('')
        +'</tbody></table></div>';
    }
    html+='<h3 style="margin:18px 0 12px">📁 ファイル保存（R2）</h3><div class="cards">'
      +usageBar('保存容量',fmtBytes(r.total_bytes),r.percent,fmtBytes(r.limit_bytes))
      +'<div class="card"><div class="label">ファイル数</div><div class="value" style="font-size:24px">'
      +(r.object_count==null?'取得できません':fmtNum(r.object_count)+' 件')+'</div>'
      +'<div class="muted" style="margin-top:4px">バケット '+esc(r.bucket||'')+(r.truncated?'（10,000件まで集計）':'')+'</div></div>'
      +'</div>';
    (r.notes||[]).forEach(function(n){html+='<div class="notice">⚠️ '+esc(n)+'</div>';});
    if(r.by_school&&r.by_school.length){
      html+='<div class="panel"><div class="panel-head"><h3>学校別内訳</h3></div>'
        +'<table><thead><tr><th>学校</th><th>添付ファイル</th><th>バックアップ</th><th>合計</th></tr></thead><tbody>'
        +r.by_school.map(function(s){
          return '<tr><td><strong>'+esc(s.name)+'</strong> <span class="code">/s/'+esc(s.code)+'</span></td>'
            +'<td>'+fmtBytes(s.file_bytes)+'（'+fmtNum(s.file_count)+'件）</td>'
            +'<td>'+fmtBytes(s.backup_bytes)+'（'+fmtNum(s.backup_count)+'件）</td>'
            +'<td><strong>'+fmtBytes(s.total_bytes)+'</strong></td></tr>';
        }).join('')
        +(r.unrecorded_count?'<tr><td>記録外（旧ファイル等）</td><td colspan="2">'+fmtNum(r.unrecorded_count)+'件</td><td>'+fmtBytes(r.unrecorded_bytes)+'</td></tr>':'')
        +'</tbody></table></div>';
    }
    body.innerHTML=html;
  }catch(e){
    body.innerHTML='<div class="notice">使用量を取得できませんでした：'+esc(e.message)+'</div>';
  }
  btn.disabled=false;btn.textContent='🔄 使用量を更新';
}
var blockKindLabels={url:'他校URL',post:'投稿',thread:'スレッド',consultation:'相談',question:'質問',survey:'アンケート',checklist_item:'備品',rental:'貸出し',user:'ユーザー',profile_change:'変更申請',backup:'バックアップ',notification:'通知',file:'ファイル',thread_member:'メンバー指定',question_target:'質問先指定',consultation_teacher:'相談先指定',direct_notification:'通知先指定',rental_borrower:'借用者指定'};
var blockActionLabels={blocked:'遮断',revoked:'遮断＋セッション失効',locked:'遮断＋アカウントロック'};
async function loadBlocks(){
  try{
    var r=await api('/api/ops/cross-school-blocks');
    var badge=document.getElementById('blocks-badge');
    badge.textContent=r.count_24h||0;
    badge.classList.toggle('hidden',!r.count_24h);
    document.getElementById('blocks-summary').textContent='直近24時間 '+fmtNum(r.count_24h||0)+'件';
    var body=document.getElementById('blocks-body');
    if(!r.blocks||!r.blocks.length){
      body.innerHTML='<tr><td colspan="4" class="muted">遮断履歴はありません。他校のデータへのアクセス試行があると、ここに記録されます。</td></tr>';
      return;
    }
    body.innerHTML=r.blocks.map(function(b){
      var hl=b.action_taken!=='blocked'?' style="background:#fef2f2"':'';
      return '<tr'+hl+'><td>'+fmtDate(b.created_at)+'</td>'
        +'<td><strong>'+esc(b.school_name||'')+'</strong><br><strong>'+esc(b.actor_name||'-')+'</strong>'
        +((b.actor_login_id||b.actor_username)?'<br><span class="muted">ID：'+esc(b.actor_login_id||b.actor_username)+'</span>':'')
        +((b.actor_grade&&b.actor_class_num)?'<br><span class="muted">'+esc(b.actor_grade)+'年'+esc(b.actor_class_num)+'組</span>':'')
        +'</td>'
        +'<td><span class="badge suspended">'+esc(blockKindLabels[b.kind]||b.kind)+'</span> '+esc(b.detail||'')
        +(b.target_school_name?'<br><span class="muted">対象校：'+esc(b.target_school_name)+'</span>':'')
        +(b.ip?'<br><span class="muted">IP：'+esc(b.ip)+'</span>':'')+'</td>'
        +'<td>'+esc(blockActionLabels[b.action_taken]||b.action_taken)+'</td></tr>';
    }).join('');
  }catch(e){
    document.getElementById('blocks-body').innerHTML='<tr><td colspan="4" class="muted">遮断履歴を取得できませんでした。</td></tr>';
  }
}

var currentThreadSchoolId=null;
async function loadMessagesBadge(){
  try{var r=await api('/api/ops/messages');var b=document.getElementById('messages-badge');
    b.textContent=r.unread_total||0;b.classList.toggle('hidden',!r.unread_total);}catch(e){}
}
async function loadOpsThreads(){
  var body=document.getElementById('threads-body');
  try{
    var r=await api('/api/ops/messages');
    var b=document.getElementById('messages-badge');
    b.textContent=r.unread_total||0;b.classList.toggle('hidden',!r.unread_total);
    document.getElementById('threads-summary').textContent=r.unread_total?('未読 '+r.unread_total+'件'):'未読なし';
    if(!r.threads||!r.threads.length){body.innerHTML='<p class="muted" style="padding:14px">学校がありません。</p>';return;}
    body.innerHTML=r.threads.map(function(t){
      return '<button onclick="openOpsThread('+t.school_id+')" style="display:block;width:100%;text-align:left;background:'+(currentThreadSchoolId===t.school_id?'#eff6ff':'#fff')+';border:0;border-bottom:1px solid #e2e8f0;padding:14px;cursor:pointer;min-height:56px">'
        +'<strong>'+esc(t.name)+'</strong> <span class="muted">/s/'+esc(t.code)+'</span>'
        +(t.unread?' <span class="badge suspended">未読 '+t.unread+'</span>':'')
        +(t.status!=='active'?' <span class="badge suspended">停止中</span>':'')
        +'<br><span class="muted">'+(t.total?esc((t.last_sender_type==='operator'?'運営者':(t.last_sender_name||'管理者'))+': '+t.last_body)+'（'+fmtDate(t.last_at)+'）':'まだメッセージはありません')+'</span></button>';
    }).join('');
  }catch(e){body.innerHTML='<p class="muted" style="padding:14px">取得できませんでした：'+esc(e.message)+'</p>';}
}
async function openOpsThread(schoolId){
  currentThreadSchoolId=schoolId;
  var panel=document.getElementById('thread-panel');panel.classList.remove('hidden');
  var box=document.getElementById('thread-messages');box.innerHTML='<p class="muted">読み込み中…</p>';
  try{
    var r=await api('/api/ops/schools/'+schoolId+'/messages');
    document.getElementById('thread-title').textContent=r.school.name+' の管理者とのメッセージ';
    var msgs=r.messages||[];
    box.innerHTML=msgs.length?msgs.map(function(m){
      var mine=m.sender_type==='operator';
      return '<div style="display:flex;flex-direction:column;align-items:'+(mine?'flex-end':'flex-start')+';margin-bottom:10px">'
        +'<div style="font-size:11px;color:#94a3b8;margin-bottom:2px">'+esc(mine?'運営者':(m.sender_name||'管理者'))+' '+fmtDate(m.created_at)+(mine?(m.is_read_by_school?' ・既読':' ・未読'):'')+'</div>'
        +'<div style="max-width:85%;padding:10px 14px;border-radius:16px;white-space:pre-wrap;word-break:break-word;font-size:14px;line-height:1.6;'+(mine?'background:#1d4ed8;color:#fff;border-bottom-right-radius:4px':'background:#f1f5f9;color:#1e293b;border-bottom-left-radius:4px')+'">'+esc(m.body)+'</div></div>';
    }).join(''):'<p class="muted">まだメッセージはありません。下からこの学校の管理者に送れます。</p>';
    box.scrollTop=box.scrollHeight;
    loadOpsThreads();
  }catch(e){box.innerHTML='<p class="muted">取得できませんでした：'+esc(e.message)+'</p>';}
}
async function sendOpsMessage(){
  if(!currentThreadSchoolId){toast('学校を選んでください');return;}
  var input=document.getElementById('thread-input');var btn=document.getElementById('thread-send');
  var text=input.value.trim();if(!text){toast('メッセージを入力してください');return;}
  if(btn.disabled)return;btn.disabled=true;btn.textContent='送信中';
  try{
    await api('/api/ops/schools/'+currentThreadSchoolId+'/messages',{method:'POST',body:{body:text}});
    input.value='';toast('送りました');
    await openOpsThread(currentThreadSchoolId);
  }catch(e){toast(e.message);}
  btn.disabled=false;btn.textContent='送信';
}
var currentOpinionSchoolId=null,currentOpinionUserId=null;
async function loadOpinionBadge(){
  try{var r=await api('/api/ops/opinion-box');var b=document.getElementById('opinion-badge');
    b.textContent=r.unread_total||0;b.classList.toggle('hidden',!r.unread_total);}catch(e){}
}
async function loadOpinionThreads(){
  var body=document.getElementById('opinion-threads-body');
  try{
    var r=await api('/api/ops/opinion-box');
    var b=document.getElementById('opinion-badge');
    b.textContent=r.unread_total||0;b.classList.toggle('hidden',!r.unread_total);
    document.getElementById('opinion-summary').textContent=r.unread_total?('未読 '+r.unread_total+'件'):'未読なし';
    var threads=r.threads||[];
    if(!threads.length){body.innerHTML='<p class="muted" style="padding:14px">まだ意見はありません。</p>';return;}
    var html='',lastSchool=null;
    threads.forEach(function(t){
      if(t.school_id!==lastSchool){
        lastSchool=t.school_id;
        html+='<div style="padding:10px 14px;background:#f8fafc;border-bottom:1px solid #e2e8f0"><strong>'+esc(t.school_name)+'</strong> <span class="muted">/s/'+esc(t.school_code)+'</span>'
          +(t.school_status!=='active'?' <span class="badge suspended">停止中</span>':'')+'</div>';
      }
      var meta=[t.grade?t.grade+'年'+(t.class_num||'')+'組':'',t.login_id?('ID：'+t.login_id):''].filter(Boolean).join(' ');
      html+='<button onclick="openOpinionThread('+t.school_id+','+t.user_id+')" style="display:block;width:100%;text-align:left;background:'
        +((currentOpinionSchoolId===t.school_id&&currentOpinionUserId===t.user_id)?'#eff6ff':'#fff')
        +';border:0;border-bottom:1px solid #e2e8f0;padding:14px;cursor:pointer;min-height:56px">'
        +'<strong>'+esc(t.user_name)+'</strong>'
        +(meta?' <span class="muted">'+esc(meta)+'</span>':'')
        +(t.unread?' <span class="badge suspended">未読 '+t.unread+'</span>':'')
        +'<br><span class="muted">'+esc((t.last_sender_type==='operator'?'運営管理者':t.user_name)+': '+t.last_body)+'（'+fmtDate(t.last_at)+'）</span></button>';
    });
    body.innerHTML=html;
  }catch(e){body.innerHTML='<p class="muted" style="padding:14px">取得できませんでした：'+esc(e.message)+'</p>';}
}
async function openOpinionThread(schoolId,userId){
  currentOpinionSchoolId=schoolId;currentOpinionUserId=userId;
  var panel=document.getElementById('opinion-panel');panel.classList.remove('hidden');
  var box=document.getElementById('opinion-messages');box.innerHTML='<p class="muted">読み込み中…</p>';
  try{
    var r=await api('/api/ops/schools/'+schoolId+'/opinion-box/'+userId);
    document.getElementById('opinion-title').textContent=r.school.name+'・'+(r.user.name||'利用者')+' さんの意見';
    var msgs=r.messages||[];
    box.innerHTML=msgs.length?msgs.map(function(m){
      var mine=m.sender_type==='operator';
      return '<div style="display:flex;flex-direction:column;align-items:'+(mine?'flex-end':'flex-start')+';margin-bottom:10px">'
        +'<div style="font-size:11px;color:#94a3b8;margin-bottom:2px">'+esc(mine?'運営管理者':(m.sender_name||r.user.name||'利用者'))+' '+fmtDate(m.created_at)+(mine?(m.is_read_by_user?' ・既読':' ・未読'):'')+'</div>'
        +'<div style="max-width:85%;padding:10px 14px;border-radius:16px;white-space:pre-wrap;word-break:break-word;font-size:14px;line-height:1.6;'+(mine?'background:#1d4ed8;color:#fff;border-bottom-right-radius:4px':'background:#f1f5f9;color:#1e293b;border-bottom-left-radius:4px')+'">'+esc(m.body)+'</div></div>';
    }).join(''):'<p class="muted">まだ意見はありません。</p>';
    box.scrollTop=box.scrollHeight;
    loadOpinionThreads();
  }catch(e){box.innerHTML='<p class="muted">取得できませんでした：'+esc(e.message)+'</p>';}
}
async function sendOpinionReply(){
  if(!currentOpinionSchoolId||!currentOpinionUserId){toast('意見を選んでください');return;}
  var input=document.getElementById('opinion-input');var btn=document.getElementById('opinion-send');
  var text=input.value.trim();if(!text){toast('返信を入力してください');return;}
  if(btn.disabled)return;btn.disabled=true;btn.textContent='送信中';
  try{
    await api('/api/ops/schools/'+currentOpinionSchoolId+'/opinion-box/'+currentOpinionUserId,{method:'POST',body:{body:text}});
    input.value='';toast('返信しました');
    await openOpinionThread(currentOpinionSchoolId,currentOpinionUserId);
  }catch(e){toast(e.message);}
  btn.disabled=false;btn.textContent='返信';
}
async function loadBulletin(){
  var list=document.getElementById('bulletin-list');
  try{
    var r=await api('/api/ops/bulletin');
    var sel=document.getElementById('bulletin-school');
    var cur=sel.value;
    sel.innerHTML='<option value="">全校</option>'+(r.schools||[]).map(function(sc){
      return '<option value="'+sc.id+'">'+esc(sc.name)+'だけ（/s/'+esc(sc.code)+'）'+(sc.status!=='active'?'・停止中':'')+'</option>';
    }).join('');
    sel.value=cur;
    var notices=r.notices||[];
    document.getElementById('bulletin-summary').textContent=notices.length+'件';
    if(!notices.length){list.innerHTML='<p class="muted" style="padding:14px">まだお知らせはありません。</p>';return;}
    list.innerHTML=notices.map(function(n){
      var expired=n.expires_at&&new Date(String(n.expires_at).replace(' ','T'))<new Date();
      return '<div style="padding:14px;border-bottom:1px solid #e2e8f0">'
        +'<div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap"><strong>'+esc(n.title||'お知らせ')+'</strong>'
        +(n.is_important?' <span class="badge suspended">重要</span>':'')
        +' <span class="muted">'+esc(n.school_id?(n.school_name+'だけ'):'全校')+' ・ '+fmtDate(n.created_at)
        +(n.expires_at?(' ・ 期限 '+fmtDate(n.expires_at)+(expired?'（終了）':'')):'')+'</span>'
        +'<button class="btn" onclick="deleteBulletin('+n.id+')" style="margin-left:auto;min-height:44px">削除</button></div>'
        +'<p style="white-space:pre-wrap;word-break:break-word;margin:8px 0 0;font-size:14px;line-height:1.6">'+esc(n.content)+'</p></div>';
    }).join('');
  }catch(e){list.innerHTML='<p class="muted" style="padding:14px">取得できませんでした：'+esc(e.message)+'</p>';}
}
async function sendBulletin(){
  var btn=document.getElementById('bulletin-send');
  var content=document.getElementById('bulletin-content').value.trim();
  if(!content){toast('内容を入力してください');return;}
  if(btn.disabled)return;btn.disabled=true;btn.textContent='送信中';
  try{
    await api('/api/ops/bulletin',{method:'POST',body:{
      school_id:document.getElementById('bulletin-school').value||null,
      title:document.getElementById('bulletin-title').value.trim(),
      content:content,
      is_important:document.getElementById('bulletin-important').checked,
      expires_days:Number(document.getElementById('bulletin-expires').value||0)
    }});
    document.getElementById('bulletin-title').value='';
    document.getElementById('bulletin-content').value='';
    document.getElementById('bulletin-important').checked=false;
    toast('掲示板に出しました');
    loadBulletin();
  }catch(e){toast(e.message);}
  btn.disabled=false;btn.textContent='掲示板に出す';
}
async function deleteBulletin(id){
  if(!confirm('このお知らせを掲示板から消しますか？'))return;
  try{await api('/api/ops/bulletin/'+id,{method:'DELETE'});toast('削除しました');loadBulletin();}
  catch(e){toast(e.message);}
}
async function loadSchools(){
  var r;
  try{
    r=await api('/api/ops/schools');
  }catch(e){
    document.getElementById('schools-body').innerHTML='<tr><td colspan="6" class="muted">学校一覧を取得できませんでした。少し待ってから再読み込みしてください。</td></tr>';
    document.getElementById('schools-updated').textContent='取得エラー';
    return;
  }
  schools=r.schools||[];
  document.getElementById('stat-schools').textContent=schools.length;
  document.getElementById('stat-active').textContent=schools.filter(function(s){return s.status==='active';}).length;
  document.getElementById('stat-users').textContent=schools.reduce(function(a,s){return a+s.user_count;},0);
  document.getElementById('stat-posts').textContent=schools.reduce(function(a,s){return a+s.post_count;},0);
  document.getElementById('schools-updated').textContent=r.stats_error
    ?'人数・投稿数の集計を取得できませんでした（学校一覧のみ表示）'
    :'更新 '+new Date().toLocaleTimeString('ja-JP');
  var body=document.getElementById('schools-body');
  if(!schools.length){body.innerHTML='<tr><td colspan="6" class="muted">学校がありません。「学校を作成」から追加してください。</td></tr>';return;}
  body.innerHTML=schools.map(function(s){
    var suspended=s.status!=='active';
    var delInfo='';
    if(s.status==='deleting'){delInfo='<br><span class="muted" style="color:#b91c1c;font-weight:700">データ削除中…</span>';}
    else if(suspended&&s.delete_scheduled_at){
      var days=Math.ceil((new Date(s.delete_scheduled_at)-Date.now())/86400000);
      var urgent=days<=3?' style="color:#b91c1c;font-weight:700"':'';
      delInfo='<br><span class="muted"'+urgent+'>データ削除予定：'+fmtDate(s.delete_scheduled_at)+'（あと'+Math.max(days,0)+'日）<br>再開すれば取り消されます</span>';
    }
    return '<tr>'
      +'<td><strong>'+esc(s.name)+'</strong><br><span class="code">/s/'+esc(s.code)+'</span> '
      +'<a href="/s/'+esc(s.code)+'" target="_blank" rel="noopener">開く</a></td>'
      +'<td><span class="badge '+(suspended?'suspended':'active')+'">'+(s.status==='deleting'?'削除中':suspended?'停止中':'利用中')+'</span>'+delInfo+'</td>'
      +'<td>'+s.user_count+'人<br><span class="muted">生徒'+s.student_count+' / 先生等'+s.staff_count+'</span></td>'
      +'<td>'+s.post_count+'件</td>'
      +'<td>'+fmtDate(s.last_post_at)+'</td>'
      +'<td><div class="row-actions">'
      +'<button class="btn ghost small" onclick="openEdit('+s.id+')">編集</button>'
      +'<button class="btn ghost small" onclick="openAdminIssue('+s.id+')">管理者発行</button>'
      +'<button class="btn ghost small" onclick="openBackups('+s.id+')">バックアップ</button>'
      +(suspended
        ?'<button class="btn primary small" onclick="setStatus('+s.id+',\\'active\\')">再開</button>'
          +(s.status==='suspended'?'<button class="btn danger small" onclick="deleteSchool('+s.id+')">データを削除</button>':'')
        :'<button class="btn danger small" onclick="setStatus('+s.id+',\\'suspended\\')">停止</button>')
      +'</div></td></tr>';
  }).join('');
}
function fmtSize(n){if(!n)return'0B';if(n<1024)return n+'B';if(n<1048576)return Math.round(n/102.4)/10+'KB';return Math.round(n/104857.6)/10+'MB';}
async function downloadFile(path){
  var res=await fetch(path);
  if(!res.ok){var d=await res.json().catch(function(){return{};});throw new Error(d.error||'ダウンロードに失敗しました');}
  var blob=await res.blob();
  var m=(res.headers.get('content-disposition')||'').match(/filename="([^"]+)"/);
  var a=document.createElement('a');a.href=URL.createObjectURL(blob);
  a.download=m?m[1]:'backup.json';document.body.appendChild(a);a.click();a.remove();
  setTimeout(function(){URL.revokeObjectURL(a.href);},5000);
}
var backupSchoolId=null;
async function openBackups(id){
  var s=schools.find(function(x){return x.id===id;});if(!s)return;
  backupSchoolId=id;modalMode='backup';modalSchoolId=id;
  openModal('バックアップ：'+s.name,
    '利用者の名前・クラス・所属・ロールとパスワード（ハッシュ）を含む学校データのバックアップです。毎朝6時に自動保存され、直近7世代を保持します。中身はこの画面では表示されず、ファイル取得・復元は操作履歴に記録されます。',
    '<div style="display:flex;gap:8px;flex-wrap:wrap;margin:14px 0">'
    +'<button class="btn primary small" onclick="opsDownloadExport(\\'json\\')">今の状態をダウンロード（JSON）</button>'
    +'<button class="btn ghost small" onclick="opsDownloadExport(\\'csv\\')">利用者一覧CSV</button>'
    +'<button class="btn ghost small" onclick="opsCreateBackup()">今すぐ保存</button></div>'
    +'<label>バックアップファイルから復元</label>'
    +'<div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">'
    +'<input id="ops-restore-file" type="file" accept=".json,application/json" style="flex:1;min-width:200px">'
    +'<button class="btn danger small" onclick="opsRestoreFromFile()">復元する</button></div>'
    +'<p class="muted" style="margin-top:6px">復元すると今のデータはバックアップ時点の内容に置き換わります。</p>'
    +'<h4 style="margin:18px 0 8px">保存済みバックアップ</h4><div id="ops-backup-list" class="muted">読み込み中…</div>',
    '閉じる');
  loadOpsBackups();
}
async function loadOpsBackups(){
  var el=document.getElementById('ops-backup-list');if(!el)return;
  try{
    var r=await api('/api/ops/schools/'+backupSchoolId+'/backups');
    var list=r.backups||[];
    if(!list.length){el.textContent='保存済みバックアップはまだありません。明日の朝6時に自動で作成されます。';return;}
    el.innerHTML='<table><tbody>'+list.map(function(b){
      return '<tr><td><strong>'+fmtDate(b.created_at)+'</strong> '
        +(b.trigger_type==='auto'?'自動（朝6時）':'手動')
        +'<br><span class="muted">ユーザー'+((b.counts||{}).users||0)+'人 / 投稿'+((b.counts||{}).posts||0)+'件 / '+fmtSize(b.size_bytes)
        +(b.created_by?' / '+esc(b.created_by):'')+'</span></td>'
        +'<td><div class="row-actions">'
        +'<button class="btn ghost small" onclick="opsDownloadStored('+b.id+')">取得</button>'
        +'<button class="btn danger small" onclick="opsRestoreStored('+b.id+')">復元</button>'
        +'<button class="btn danger small" onclick="opsDeleteStored('+b.id+')">削除</button>'
        +'</div></td></tr>';
    }).join('')+'</tbody></table>';
  }catch(e){el.textContent='読み込めませんでした: '+e.message;}
}
async function opsDownloadExport(format){
  try{await downloadFile('/api/ops/schools/'+backupSchoolId+'/backup/export?format='+format);toast('ダウンロードしました');}
  catch(e){alert(e.message);}
}
async function opsDownloadStored(bid){
  try{await downloadFile('/api/ops/schools/'+backupSchoolId+'/backups/'+bid+'/download');toast('ダウンロードしました');}
  catch(e){alert(e.message);}
}
async function opsCreateBackup(){
  try{await api('/api/ops/schools/'+backupSchoolId+'/backups',{method:'POST',body:{}});toast('バックアップを保存しました');loadOpsBackups();}
  catch(e){alert(e.message);}
}
function askOpsRestoreCode(){
  var s=schools.find(function(x){return x.id===backupSchoolId;});if(!s)return null;
  if(!confirm('「'+s.name+'」を復元しますか？\\n今のデータはバックアップ時点の内容に置き換わり、元に戻せません。他の学校のデータには影響しません。'))return null;
  var code=prompt('確認のため、学校コード「'+s.code+'」を入力してください');
  return code===null?null:code.trim();
}
async function opsRestoreStored(bid){
  var code=askOpsRestoreCode();if(code===null)return;
  try{
    var r=await api('/api/ops/schools/'+backupSchoolId+'/backups/'+bid+'/restore',{method:'POST',body:{confirm_code:code}});
    toast('復元しました（ユーザー'+((r.restored||{}).counts?.users||0)+'人）');loadSchools();loadOpsBackups();
  }catch(e){alert(e.message);}
}
async function opsDeleteStored(bid){
  if(!confirm('この保存済みバックアップを削除しますか？'))return;
  try{await api('/api/ops/schools/'+backupSchoolId+'/backups/'+bid,{method:'DELETE'});toast('削除しました');loadOpsBackups();}
  catch(e){alert(e.message);}
}
async function opsRestoreFromFile(){
  var input=document.getElementById('ops-restore-file');
  var file=input&&input.files&&input.files[0];
  if(!file){alert('バックアップファイルを選んでください');return;}
  var backup;
  try{backup=JSON.parse(await file.text());}catch(e){alert('ファイルの形式が正しくありません');return;}
  var code=askOpsRestoreCode();if(code===null)return;
  try{
    var r=await api('/api/ops/schools/'+backupSchoolId+'/backup/restore',{method:'POST',body:{confirm_code:code,backup:backup}});
    toast('復元しました（ユーザー'+((r.restored||{}).counts?.users||0)+'人）');loadSchools();loadOpsBackups();
  }catch(e){alert(e.message);}
}
async function loadAuditBadge(){try{var r=await api('/api/ops/audit');var n=r.teacher_password_change_24h||0;var b=document.getElementById('audit-badge');b.textContent=n;b.classList.toggle('hidden',!n);}catch(e){}}
async function loadAudit(){
  var r=await api('/api/ops/audit');
  var labels={operator_setup:'運営管理者作成',school_create:'学校作成',school_update:'学校編集',school_suspend:'学校停止',school_activate:'学校再開',school_delete:'学校データ削除',school_auto_delete:'学校データ自動削除',school_admin_issue:'管理者発行',school_admin_reissue:'管理者再発行',teacher_password_change:'先生パスワード変更',operator_login_locked:'運営ログインロック',diagnostic_ok:'システム診断（正常）',diagnostic_alert:'システム診断（警告・異常）',diagnostic_manual_run:'システム診断（手動）',backup_create:'バックアップ作成',backup_export:'バックアップ取得',backup_restore:'バックアップ復元',backup_delete:'バックアップ削除',backup_auto:'自動バックアップ',backup_auto_alert:'自動バックアップ（失敗あり）',cross_school_blocked:'他校アクセス遮断',opinion_box_reply:'意見箱へ返信',bulletin_post:'掲示板へお知らせ',bulletin_delete:'掲示板のお知らせ削除',operator_message_send:'学校管理者へメッセージ送信'};
  var pw24=r.teacher_password_change_24h||0;
  var badge=document.getElementById('audit-badge');
  badge.textContent=pw24;badge.classList.toggle('hidden',!pw24);
  var notice=document.getElementById('pw-change-notice');
  if(pw24){notice.textContent='システム連絡：直近24時間に先生のパスワード変更が'+pw24+'件ありました。下の履歴で学校名・誰が誰のパスワードを変更したか確認できます。';notice.classList.remove('hidden');}
  else notice.classList.add('hidden');
  var body=document.getElementById('audit-body');
  if(!r.logs.length){body.innerHTML='<tr><td colspan="4" class="muted">記録がありません。</td></tr>';return;}
  body.innerHTML=r.logs.map(function(l){
    var hl=l.action==='teacher_password_change'?' style="background:#fff7ed"':'';return '<tr'+hl+'><td>'+fmtDate(l.created_at)+'</td><td>'+esc(labels[l.action]||l.action)+'</td><td>'+esc(l.detail||'')+'</td><td>'+esc(l.operator_name||'-')+'</td></tr>';
  }).join('');
}
async function setStatus(id,status){
  var s=schools.find(function(x){return x.id===id;});
  var msg=status==='suspended'
    ?'「'+s.name+'」を停止しますか？\\n生徒・先生はログインできなくなります。\\n停止から15日後に、この学校のデータ（ユーザー・投稿・メッセージ・相談・ファイル）が自動で削除されます。15日以内に再開すれば削除は取り消されます。'
    :'「'+s.name+'」を再開しますか？\\nデータ削除の予定は取り消されます。';
  if(!confirm(msg))return;
  try{await api('/api/ops/schools/'+id+'/status',{method:'POST',body:{status:status}});toast(status==='suspended'?'停止しました':'再開しました');loadSchools();}
  catch(e){alert(e.message);}
}
async function deleteSchool(id){
  var s=schools.find(function(x){return x.id===id;});if(!s)return;
  if(!confirm('「'+s.name+'」のデータを今すぐ削除しますか？\\nユーザー・投稿・メッセージ・相談・ファイルがすべて消え、元に戻せません。他の学校のデータには影響しません。'))return;
  var code=prompt('確認のため、学校コード「'+s.code+'」を入力してください');
  if(code===null)return;
  try{
    var r=await api('/api/ops/schools/'+id+'/delete',{method:'POST',body:{confirm_code:code.trim()}});
    toast('削除しました（ユーザー'+r.deleted.users+'人・投稿'+r.deleted.posts+'件・ファイル'+r.deleted.files+'件）');
    loadSchools();
  }catch(e){alert(e.message);}
}
function field(id,label,value,attrs){
  return '<label>'+label+'</label><input id="'+id+'" value="'+esc(value==null?'':value)+'" '+(attrs||'')+'>';
}
function openModal(title,desc,html,submitLabel){
  document.getElementById('modal-title').textContent=title;
  document.getElementById('modal-desc').textContent=desc;
  document.getElementById('modal-body').innerHTML=html;
  document.getElementById('modal-submit').textContent=submitLabel;
  document.getElementById('modal-error').style.display='none';
  document.getElementById('modal-bg').style.display='flex';
}
function closeModal(){document.getElementById('modal-bg').style.display='none';modalMode=null;}
function schoolFormHtml(s){
  s=s||{};
  return '<div class="grid2"><div>'+field('f-name','学校名',s.name,'placeholder="例：青空中学校"')+'</div>'
    +'<div>'+field('f-code','学校コード（URL）',s.code,(s.id?'disabled':'placeholder="例：aozora" autocapitalize="none"'))+'</div></div>'
    +(s.id?'<p class="muted" style="margin-top:6px">学校コードは変更できません。入口URLは /s/'+esc(s.code)+' です。</p>':'<p class="muted" style="margin-top:6px">入口URLは /s/学校コード になります。半角英数字とハイフン。</p>')
    +'<label>部活動（1行に1つ）</label><textarea id="f-clubs">'+esc((s.clubs||[]).join('\\n'))+'</textarea>'
    +'<label>委員会（1行に1つ）</label><textarea id="f-committees">'+esc((s.committees||[]).join('\\n'))+'</textarea>'
    +'<div class="grid2"><div>'+field('f-lat','緯度（天気用・任意）',s.latitude,'inputmode="decimal" placeholder="35.8397"')+'</div>'
    +'<div>'+field('f-lon','経度（天気用・任意）',s.longitude,'inputmode="decimal" placeholder="139.3912"')+'</div></div>';
}
function openCreate(){
  modalMode='create';modalSchoolId=null;
  openModal('学校を作成','学校と、その学校の最初の管理者アカウントを発行します。生徒・先生のアカウントは学校側で作ります。',
    schoolFormHtml(null)
    +'<label>学校管理者のログインID</label><input id="f-admin-id" placeholder="例：admin" autocapitalize="none">'
    +'<label>学校管理者の初期パスワード（8文字以上）</label><input id="f-admin-pw" type="text" autocomplete="off" placeholder="学校へ伝える初期パスワード">'
    +'<p class="muted" style="margin-top:6px">初期パスワードは学校の管理者に伝えてください。初回ログイン時に変更を促します。</p>',
    '学校を作成');
}
function openEdit(id){
  var s=schools.find(function(x){return x.id===id;});if(!s)return;
  modalMode='edit';modalSchoolId=id;
  openModal('学校を編集',s.name+' の設定を変更します。',schoolFormHtml(s),'保存');
}
function openAdminIssue(id){
  var s=schools.find(function(x){return x.id===id;});if(!s)return;
  modalMode='admin';modalSchoolId=id;
  openModal('学校管理者アカウント発行',s.name+' の管理者アカウントを発行します。同じログインIDが既にある場合はパスワード再発行になります。',
    field('f-admin-id','ログインID','','placeholder="例：admin" autocapitalize="none"')
    +'<label>初期パスワード（8文字以上）</label><input id="f-admin-pw" type="text" autocomplete="off">',
    '発行する');
}
function openPasswordChange(){
  modalMode='password';modalSchoolId=null;
  openModal('運営パスワード変更','変更すると、他の端末の運営ログインは全部切れます。',
    '<label>今のパスワード</label><input id="f-pw-current" type="password" autocomplete="current-password">'
    +'<label>新しいパスワード（10文字以上）</label><input id="f-pw-new" type="password" autocomplete="new-password">',
    '変更する');
}
async function submitModal(){
  if(modalMode==='backup'){closeModal();return;}
  var err=document.getElementById('modal-error');err.style.display='none';
  try{
    if(modalMode==='create'||modalMode==='edit'){
      var body={
        name:document.getElementById('f-name').value.trim(),
        clubs:document.getElementById('f-clubs').value,
        committees:document.getElementById('f-committees').value,
        latitude:document.getElementById('f-lat').value.trim(),
        longitude:document.getElementById('f-lon').value.trim(),
      };
      if(modalMode==='create'){
        body.code=document.getElementById('f-code').value.trim().toLowerCase();
        body.admin_username=document.getElementById('f-admin-id').value.trim();
        body.admin_password=document.getElementById('f-admin-pw').value;
        var r=await api('/api/ops/schools',{method:'POST',body:body});
        toast('学校を作成しました（'+r.url_path+'）');
      }else{
        await api('/api/ops/schools/'+modalSchoolId,{method:'PUT',body:body});
        toast('保存しました');
      }
    }else if(modalMode==='password'){
      await api('/api/ops/password',{method:'POST',body:{
        current_password:document.getElementById('f-pw-current').value,
        new_password:document.getElementById('f-pw-new').value,
      }});
      toast('パスワードを変更しました');
    }else if(modalMode==='admin'){
      var r2=await api('/api/ops/schools/'+modalSchoolId+'/admin',{method:'POST',body:{
        username:document.getElementById('f-admin-id').value.trim(),
        password:document.getElementById('f-admin-pw').value,
      }});
      toast(r2.reissued?'管理者パスワードを再発行しました':'管理者アカウントを発行しました');
    }
    closeModal();loadSchools();
  }catch(e){err.textContent=e.message;err.style.display='block';}
}
document.getElementById('login-password').addEventListener('keydown',function(e){if(e.key==='Enter')doLogin();});
init();
</script>
<script>
// 本体スクリプトが万一エラーになっても真っ白にしないための保険。
// ログイン画面もアプリ画面も出ていなければ、ログイン画面を表示する。
setTimeout(function(){
  var login=document.getElementById('login-view');
  var app=document.getElementById('app-view');
  if(login&&app&&login.classList.contains('hidden')&&app.classList.contains('hidden')){
    login.classList.remove('hidden');
  }
},3000);
</script>
</body>
</html>`
