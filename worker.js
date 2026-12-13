/**
 * rxrs 状态监控 — Cloudflare Worker
 * - Cron 定时任务持续探测所有目标
 * - KV 存储历史心跳，前端展示 Uptime Kuma 风格状态页
 * - 自带 GitHub / Baidu / Bing 网络可达性检测
 */

const GROUPS = [
  {
    name: '主站',
    monitors: [
      { id: 'classic', name: '主站经典版', url: 'https://rxrs.top', sendUrl: true },
      { id: 'spa', name: '主站spa版', url: 'https://rxrs.top/spa', sendUrl: true },
      { id: 'help', name: '主站副域名', url: 'https://rxrs.help', displayUrl: 'https://rxrs.help', sendUrl: true },
      { id: 'cn', name: '主站副域名', url: 'https://xn--frxl65d011e.cn', displayUrl: 'https://热血燃烧.cn', sendUrl: true }
    ]
  },
  {
    name: '网络可达性',
    monitors: [
      { id: 'github', name: 'GitHub', url: 'https://github.com', sendUrl: false, mode: 'reach' },
      { id: 'baidu', name: 'Baidu', url: 'https://www.baidu.com', sendUrl: false, mode: 'reach' },
      { id: 'bing', name: 'Bing', url: 'https://www.bing.com', sendUrl: false, mode: 'reach' }
    ]
  }
];

const ALL_MONITORS = GROUPS.reduce(function (acc, g) { return acc.concat(g.monitors); }, []);
const KV_KEY = 'status:state';
const HISTORY_LIMIT = 288;   // 5 分钟一次，保留约 24 小时
const TIMEOUT_MS = 8000;
const MIN_REFRESH_GAP = 60000;

function json(data, status) {
  return new Response(JSON.stringify(data), {
    status: status || 200,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store'
    }
  });
}

async function checkOne(m) {
  const started = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(function () { controller.abort(); }, TIMEOUT_MS);
  try {
    const resp = await fetch(m.url, {
      method: 'GET',
      redirect: 'follow',
      signal: controller.signal,
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; RxrsStatusMonitor/1.0)' },
      cf: { cacheTtl: 0, cacheEverything: false }
    });
    const code = resp.status;
    const up = m.mode === 'reach' ? code > 0 : (code >= 200 && code < 400);
    return { up: up ? 1 : 0, ms: Date.now() - started, code: code };
  } catch (err) {
    return { up: 0, ms: Date.now() - started, code: 0, err: String((err && err.message) || err) };
  } finally {
    clearTimeout(timer);
  }
}

async function runChecks() {
  const pairs = await Promise.all(ALL_MONITORS.map(async function (m) {
    return [m.id, await checkOne(m)];
  }));
  const r = {};
  pairs.forEach(function (p) { r[p[0]] = p[1]; });
  return { ts: Date.now(), r: r };
}

async function readState(env) {
  try {
    const raw = await env.STATUS_KV.get(KV_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && Array.isArray(parsed.history)) return parsed;
    }
  } catch (err) { /* 首次运行或 KV 未配置 */ }
  return { updatedAt: 0, history: [] };
}

function appendSnapshot(state, snap) {
  state.history.push(snap);
  if (state.history.length > HISTORY_LIMIT) {
    state.history = state.history.slice(state.history.length - HISTORY_LIMIT);
  }
  state.updatedAt = snap.ts;
  return state;
}

async function writeState(env, state) {
  await env.STATUS_KV.put(KV_KEY, JSON.stringify(state));
}

function publicData(state) {
  return {
    title: 'rxrs 状态监控',
    description: '持续监控 rxrs.top 系列站点与出口网络可达性',
    updatedAt: state.updatedAt,
    groups: GROUPS,
    history: state.history
  };
}

const PAGE_HTML = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover">
<meta name="theme-color" content="#fbfbfc">
<title>rxrs 状态监控</title>
<style>
:root{
  color-scheme:light;
  --bg:#fbfbfc;--card:#fff;--text:#566573;--heading:#141414;--muted:#85929e;
  --border:rgba(0,0,0,.1);--ok:#27ae60;--down:#e74c3c;--warn:#f39c12;
  --empty:#d7dbdd;--shadow:rgba(0,0,0,.05) 0 1px 6px 0;
}
html.dark{
  color-scheme:dark;
  --bg:#141414;--card:#1e1e1e;--text:#909497;--heading:#f1f1f1;--muted:#626567;
  --border:rgba(255,255,255,.07);--empty:#424949;--shadow:rgba(0,0,0,.3) 0 1px 6px 0;
}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--text);font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,'PingFang SC','Microsoft YaHei',sans-serif;line-height:1.5;-webkit-font-smoothing:antialiased}
.container{max-width:864px;margin:0 auto;padding:32px 20px 48px}
.header{text-align:center;margin-bottom:28px;position:relative}
.logo{width:48px;height:48px;margin:0 auto 10px;display:block}
.brand{margin:0;font-size:26px;font-weight:600;color:var(--heading)}
.desc{margin:6px 0 0;font-size:13px;color:var(--muted)}
.controls{position:absolute;top:0;right:0;display:flex;gap:8px}
.btn{cursor:pointer;border:1px solid var(--border);background:transparent;color:var(--text);border-radius:6px;padding:5px 10px;font-size:12px;line-height:1.4;transition:background .15s}
.btn:hover{background:rgba(127,140,141,.12)}
.overall{display:flex;align-items:center;gap:12px;border-radius:8px;padding:18px 20px;margin-bottom:28px;font-size:20px;font-weight:600;color:var(--heading)}
.overall.ok{border:1px solid rgba(39,174,96,.25);background:rgba(39,174,96,.08)}
.overall.warn{border:1px solid rgba(243,156,18,.25);background:rgba(243,156,18,.08)}
.overall.down{border:1px solid rgba(231,76,60,.25);background:rgba(231,76,60,.08)}
.overall svg{width:26px;height:26px;flex:none}
.overall.ok svg{color:var(--ok)}.overall.warn svg{color:var(--warn)}.overall.down svg{color:var(--down)}
.overall .hint{font-size:12px;font-weight:400;opacity:.75;margin-top:2px}
.group{margin-bottom:30px}
.group-title{margin:0 0 12px;font-size:19px;font-weight:600;color:var(--heading)}
.grid{display:grid;grid-template-columns:minmax(0,1fr);gap:14px}
@media(min-width:532px){.grid{grid-template-columns:repeat(2,minmax(0,1fr))}}
.item{border:1px solid var(--border);border-radius:8px;background:var(--card);box-shadow:var(--shadow);padding:14px 16px}
.item:hover{background:var(--card)}
.info{display:flex;align-items:center;margin-bottom:2px}
.name{overflow:hidden;color:var(--heading);font-weight:600;font-size:14px;text-overflow:ellipsis;white-space:nowrap;text-decoration:none}
a.name:hover{color:var(--ok)}
.upptime{margin-left:auto;font-size:14px;font-weight:600;color:var(--text);white-space:nowrap}
.url{font-size:11px;color:var(--muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;margin-bottom:10px}
.beats{display:flex;gap:1px;margin-bottom:8px}
.beat{flex:1;height:22px;background:var(--empty);min-width:2px}
.beat.up{background:var(--ok)}
.beat.down{background:var(--down)}
.beat.empty{background:var(--empty)}
.beats:hover .beat:hover{opacity:.65}
.meta{display:flex;justify-content:space-between;font-size:11px;color:var(--muted)}
.dot{display:inline-block;width:8px;height:8px;border-radius:50%;margin-right:5px;vertical-align:1px}
.dot.up{background:var(--ok)}.dot.down{background:var(--down)}.dot.empty{background:var(--muted)}
.footer{margin-top:34px;padding-top:18px;border-top:1px solid var(--border);font-size:12px;color:var(--muted);display:flex;justify-content:space-between;flex-wrap:wrap;gap:8px}
.loading{padding:40px;text-align:center;color:var(--muted)}
.toast{position:fixed;bottom:20px;left:50%;transform:translateX(-50%);background:rgba(20,20,20,.9);color:#fff;padding:8px 16px;border-radius:6px;font-size:12px;opacity:0;pointer-events:none;transition:opacity .2s;z-index:99}
.toast.show{opacity:1}
</style>
</head>
<body>
<div class="container">
  <div class="header">
    <div class="controls">
      <button class="btn" id="themeBtn" type="button">主题</button>
      <button class="btn" id="refreshBtn" type="button">立即检测</button>
    </div>
    <svg class="logo" viewBox="0 0 48 48" aria-hidden="true">
      <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#ff9a44"/><stop offset="1" stop-color="#fc6076"/></linearGradient></defs>
      <rect x="2" y="2" width="44" height="44" rx="12" fill="url(#g)"/>
      <text x="24" y="32" text-anchor="middle" font-family="Arial,sans-serif" font-size="24" font-weight="bold" fill="#fff">R</text>
    </svg>
    <h1 class="brand">rxrs 状态监控</h1>
    <p class="desc">持续监控 rxrs.top 系列站点与出口网络可达性</p>
  </div>
  <div id="overall" class="overall ok"><span>正在加载状态…</span></div>
  <div id="groups"></div>
  <div class="footer">
    <span id="updated">最近检测：—</span>
    <span>Powered by Cloudflare Workers · 每 5 分钟自动检测</span>
  </div>
</div>
<div class="toast" id="toast"></div>
<script>
(function(){
  var data=null, timer=null;
  function esc(s){return String(s==null?'':s).replace(/[&<>"']/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c];});}
  function timeAgo(ts){
    if(!ts) return '尚未检测';
    var d=Math.floor((Date.now()-ts)/1000);
    if(d<5) return '刚刚';
    if(d<60) return d+' 秒前';
    if(d<3600) return Math.floor(d/60)+' 分钟前';
    if(d<86400) return Math.floor(d/3600)+' 小时前';
    return Math.floor(d/86400)+' 天前';
  }
  function fmtTime(ts){
    if(!ts) return '无数据';
    var d=new Date(ts);
    return d.toLocaleString('zh-CN',{month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'});
  }
  function toast(msg){
    var t=document.getElementById('toast');t.textContent=msg;t.classList.add('show');
    clearTimeout(timer);timer=setTimeout(function(){t.classList.remove('show');},2200);
  }
  function getPct(history,id){
    var up=0,total=0;
    for(var i=0;i<history.length;i++){
      var r=history[i].r&&history[i].r[id];
      if(r){total++;if(r.up)up++;}
    }
    if(!total) return {text:'—',num:0};
    var n=up/total*100;
    return {text:(n>=99.995?'100%':n.toFixed(2)+'%'),num:n};
  }
  function getBeats(history,id){
    var arr=[];
    for(var i=0;i<history.length;i++){
      var snap=history[i],r=snap.r&&snap.r[id];
      arr.push({cls:r?(r.up?'up':'down'):'empty',ts:snap.ts,ms:r?r.ms:null});
    }
    arr=arr.slice(-90);
    while(arr.length<90) arr.unshift({cls:'empty',ts:null,ms:null});
    return arr;
  }
  function icon(kind){
    if(kind==='ok') return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><polyline points="22 4 12 14.01 9 11.01"/></svg>';
    if(kind==='down') return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="15" y1="9" x2="9" y2="15"/><line x1="9" y1="9" x2="15" y2="15"/></svg>';
    return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>';
  }
  function render(d){
    data=d;
    var history=d.history||[], groups=d.groups||[], latest=history.length?history[history.length-1].r:{};
    // 总体状态只由业务站点决定；"网络可达性"是诊断项，不参与结论
    var core=[], diag=[];
    groups.forEach(function(g){g.monitors.forEach(function(m){(m.mode==='reach'?diag:core).push(m);});});
    var coreUp=0, diagUp=0;
    core.forEach(function(m){if(latest[m.id]&&latest[m.id].up)coreUp++;});
    diag.forEach(function(m){if(latest[m.id]&&latest[m.id].up)diagUp++;});
    var kind, label, hint='';
    if(!history.length){
      kind='warn'; label='等待首次检测…'; hint='首个检测周期（最多 5 分钟）结束后自动更新';
    } else if(coreUp===core.length){
      kind='ok'; label='所有系统运行正常';
    } else if(coreUp>0){
      kind='warn'; label='部分服务出现异常'; hint=coreUp+' / '+core.length+' 个主站服务正常';
    } else {
      kind='down'; label='所有服务不可用';
      if(diag.length&&diagUp===diag.length) hint='出口网络检测正常，问题可能出在目标站点';
      else if(diag.length&&diagUp===0) hint='出口网络检测也不可用，请检查监控节点网络';
      else hint='请检查目标站点与监控节点网络';
    }
    var ov=document.getElementById('overall');
    ov.className='overall '+kind;
    ov.innerHTML=icon(kind)+'<div><div>'+label+'</div>'+(hint?'<div class="hint">'+hint+'</div>':'')+'</div>';
    var html='';
    groups.forEach(function(g){
      html+='<section class="group"><h2 class="group-title">'+esc(g.name)+'</h2><div class="grid">';
      g.monitors.forEach(function(m){
        var p=getPct(history,m.id), beats=getBeats(history,m.id);
        var cur=latest[m.id], cls=cur?(cur.up?'up':'down'):'empty';
        var statusText=cur?(cur.up?'正常':'故障'):'无数据';
        var ms=cur&&cur.ms!=null?cur.ms+' ms':'—';
        var nameHtml=m.sendUrl?'<a class="name" href="'+esc(m.url)+'" target="_blank" rel="noopener noreferrer">'+esc(m.name)+'</a>':'<span class="name">'+esc(m.name)+'</span>';
        var barHtml='';
        beats.forEach(function(b){
          var tip=fmtTime(b.ts)+' · '+(b.cls==='up'?'正常':(b.cls==='down'?'故障':'无数据'))+(b.ms!=null?' · '+b.ms+'ms':'');
          barHtml+='<span class="beat '+b.cls+'" title="'+esc(tip)+'"></span>';
        });
        html+='<div class="item">'+
          '<div class="info">'+nameHtml+'<span class="upptime">'+p.text+'</span></div>'+
          '<div class="url">'+esc(m.displayUrl||m.url)+'</div>'+
          '<div class="beats">'+barHtml+'</div>'+
          '<div class="meta"><span><i class="dot '+cls+'"></i>'+statusText+' · '+ms+'</span><span>近 90 次检测</span></div>'+
          '</div>';
      });
      html+='</div></section>';
    });
    document.getElementById('groups').innerHTML=html;
    document.getElementById('updated').textContent='最近检测：'+timeAgo(d.updatedAt);
  }
  async function load(){
    try{
      var res=await fetch('/api/status?t='+Date.now(),{cache:'no-store'});
      if(!res.ok) throw new Error('HTTP '+res.status);
      render(await res.json());
    }catch(e){
      document.getElementById('overall').className='overall warn';
      document.getElementById('overall').innerHTML='<span>状态数据加载失败，请稍后重试</span>';
    }
  }
  async function refresh(){
    toast('正在重新检测…');
    var btn=document.getElementById('refreshBtn');btn.disabled=true;
    try{
      var res=await fetch('/api/refresh?t='+Date.now(),{cache:'no-store'});
      var out=await res.json();
      if(out.state) render(out.state);
      toast(out.throttled?'检测太频繁，请稍后再试':'检测完成');
    }catch(e){toast('检测失败，请稍后重试');}
    btn.disabled=false;
  }
  function applyTheme(dark){
    document.documentElement.classList.toggle('dark',dark);
    document.querySelector('meta[name=theme-color]').setAttribute('content',dark?'#141414':'#fbfbfc');
  }
  var saved=localStorage.getItem('rxrs-theme');
  applyTheme(saved?saved==='dark':window.matchMedia('(prefers-color-scheme: dark)').matches);
  document.getElementById('themeBtn').addEventListener('click',function(){
    var dark=!document.documentElement.classList.contains('dark');
    applyTheme(dark);localStorage.setItem('rxrs-theme',dark?'dark':'light');
  });
  document.getElementById('refreshBtn').addEventListener('click',refresh);
  load();
  setInterval(load,60000);
})();
</script>
</body>
</html>`;

export default {
  async scheduled(event, env, ctx) {
    try {
      const state = await readState(env);
      const snap = await runChecks();
      await writeState(env, appendSnapshot(state, snap));
    } catch (err) {
      console.error('scheduled check failed:', err);
    }
  },

  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === '/' || url.pathname === '/index.html' || url.pathname === '/status') {
      return new Response(PAGE_HTML, {
        headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' }
      });
    }

    if (url.pathname === '/api/status') {
      const state = await readState(env);
      return json(publicData(state));
    }

    if (url.pathname === '/api/refresh') {
      const state = await readState(env);
      if (Date.now() - state.updatedAt < MIN_REFRESH_GAP) {
        return json({ ok: true, throttled: true, state: publicData(state) });
      }
      const snap = await runChecks();
      const next = appendSnapshot(state, snap);
      try { await writeState(env, next); } catch (e) { /* 仍返回本次结果 */ }
      return json({ ok: true, throttled: false, state: publicData(next) });
    }

    if (url.pathname === '/api/health') {
      return json({ ok: true, time: Date.now() });
    }

    return new Response('Not Found', { status: 404 });
  }
};
