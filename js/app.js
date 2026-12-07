"use strict";
/* =====================================================================
   班级早读自习激励大屏  —  纯前端，无服务器，无需安装
   由温州市实验中学教育集团府东分校2026级7班陈奕铠制作
   ===================================================================== */

/* ---------------- storage ---------------- */
const LS = {
  students:'ezd.students', settings:'ezd.settings', tasks:'ezd.tasks',
  tree:'ezd.tree', sky:'ezd.sky', forest:'ezd.forest', skipAuth:'ezd.skipAuth'
};
const store = {
  get(k, d){ try{ const v = localStorage.getItem(k); return v==null ? d : JSON.parse(v); }catch(e){ return d; } },
  set(k, v){
    try{ localStorage.setItem(k, JSON.stringify(v)); }catch(e){}
    Cloud.onLocalWrite(k, v);          // 云端模式下同步到 Supabase
  }
};

/* ---------------- defaults ---------------- */
const DEFAULT_NAMES = [
  "林佳妮","严叶璇","李曦霖","周凯","李梓睿","邱子雅","郑锴哲","易雨泽","朱星宇","王笑娜",
  "黄宥赫","施杭泽","黄予畅","刘嘉诚","潘雨晴","顾嘉茵","朱正仪","项政宇","杜勤","叶文朵",
  "王欣悦","梁晓雨","俞彦希","缪梓航","谢卓唐","胡欣月","胡译丹","王柯月","宋陈弈","蔡伊晨",
  "叶圣杰","范可歆","陈艺琳","管思彤","章乐祺","祁贝婷","张佳欣","邹政凌","马雪菲","周琳涵",
  "李明轩","郑刘婧瑶","朱旗旗","詹皓皓","叶思彤","陈翔"
];
const DEFAULT_SETTINGS = { target:41, quiet:45, sens:55, cls:"", sound:true };

let students = store.get(LS.students, null);
if (!students || !students.length) { students = DEFAULT_NAMES.slice(); store.set(LS.students, students); }

let settings = Object.assign({}, DEFAULT_SETTINGS, store.get(LS.settings, {}));
// migrate away from the old hard-coded class name so it doesn't linger in saved settings
if(settings.cls === '七年级7班' || settings.cls === '七年级七班'){ settings.cls = ''; store.set(LS.settings, settings); }

let tasks = store.get(LS.tasks, {});          // { 'YYYY-MM-DD': [task,...] }
let treeState = store.get(LS.tree, { pts:0, hold:0, day:'', fruit:{}, running:false, startedAt:0, elapsed:0 });
let skyState  = store.get(LS.sky,  { quiet:0, loss:0, day:'', running:false, startedAt:0, elapsed:0 });
let forestState = store.get(LS.forest, { trees:{}, score:0, mode:'read' });

/* ---------------- 多班级 / 云端同步 ---------------- */
let classes = [];          // [{id,name}]
let currentClassId = null; // 当前班级 id（云端模式）
let cloudReady = false;

/** 把云端拉下来的班级数据装进应用 */
function applyCloudData(d){
  if(!d) return;
  Cloud.suppress = true;                 // 回填本地缓存时不触发云端回推
  if(Array.isArray(d.students) && d.students.length){ students = d.students; }
  if(d.tasks)    tasks = d.tasks;
  if(d.tree)     treeState = Object.assign({pts:0,hold:0,day:'',fruit:{},running:false,startedAt:0,elapsed:0}, d.tree);
  if(d.sky)      skyState  = Object.assign({quiet:0,loss:0,day:'',running:false,startedAt:0,elapsed:0}, d.sky);
  if(d.forest)   forestState = Object.assign({trees:{},score:0,mode:'read'}, d.forest);
  if(d.settings && Object.keys(d.settings).length){
    settings = Object.assign({}, DEFAULT_SETTINGS, d.settings);
  }
  // 同步一份到本地缓存，兼顾离线打开
  store.set(LS.students, students);
  store.set(LS.tasks, tasks);
  store.set(LS.tree, treeState);
  store.set(LS.sky, skyState);
  store.set(LS.forest, forestState);
  store.set(LS.settings, settings);
  Cloud.suppress = false;
}

/** 切换到某个班级：拉取该班数据并刷新界面 */
async function switchClass(classId){
  if(!classId) return;
  // 先把当前班级的待推送数据落盘，避免写到新班级去
  if(Cloud.online && Cloud.currentClassId && Cloud.currentClassId !== classId){
    await Cloud.flushNow();
  }
  currentClassId = classId;
  Cloud.currentClassId = classId;
  try{
    localStorage.setItem('ezd.lastClass', classId);
    const d = await Cloud.pullClass(classId);
    applyCloudData(d);
    renderAll();
    renderClassBar();
  }catch(e){
    console.warn('[App] 切换班级失败：', e.message);
    App.toast('加载班级数据失败：'+e.message, 'hot');
  }
}

/** 重新渲染所有受数据影响的界面 */
function renderAll(){
  resetDayState();
  syncSettings();
  renderHeader();
  renderDateChips();
  renderTasks();
  renderRoster();
  layoutForest();
  forestUI();
  updateTreeStats();
  updateSkyUI();
  resizeAll();
}

/** 顶部班级切换条 */
function renderClassBar(){
  const bar = $('#classBar');
  if(!bar) return;
  if(!Cloud.online){
    bar.innerHTML = '<span class="cbar-off">☁️ 未登录云端 · 数据保存在本机</span>';
    return;
  }
  const opts = classes.map(c =>
    `<button class="citem${c.id===currentClassId?' on':''}" data-id="${c.id}">${esc(c.name || '未命名班级')}</button>`
  ).join('');
  bar.innerHTML =
    `<span class="cbar-label">🏫 我的班级</span>` +
    `<div class="cbar-list">${opts}</div>` +
    `<button class="cbtn" id="cAdd">＋ 新建班级</button>` +
    `<button class="cbtn ghost" id="cMgr">⚙ 管理</button>` +
    `<span class="syncbadge ${Cloud.syncing?'busy':(Cloud.online?'ok':'')}" id="syncBadge">${syncText()}</span>`;
  bar.querySelectorAll('.citem').forEach(b=>{
    b.onclick = ()=>{ if(b.dataset.id !== currentClassId) switchClass(b.dataset.id); };
  });
  const add = $('#cAdd'); if(add) add.onclick = ()=>promptNewClass();
  const mgr = $('#cMgr'); if(mgr) mgr.onclick = openClassManager;
}
function syncText(){
  if(!Cloud.online) return '☁️ 离线';
  if(Cloud.syncing) return '🔄 同步中…';
  if(Cloud.lastSync) return '✓ 已同步 ' + Cloud.lastSync.toTimeString().slice(0,5);
  return '✓ 云端已连接';
}

/** 新建班级 */
async function promptNewClass(){
  const name = prompt('新班级名称（例如：七年级7班）：', '');
  if(name===null) return;
  try{
    const c = await Cloud.createClass(name);
    await Cloud.loadClasses();
    classes = Cloud.classes;
    await switchClass(c.id);
    App.toast('已创建班级「'+(c.name||'未命名')+'」', 'cool');
  }catch(e){ App.toast('创建失败：'+e.message, 'hot'); }
}

/** 班级管理弹窗 */
function openClassManager(){
  const list = $('#clsMgrList');
  list.innerHTML = classes.map(c=>`
    <div class="clsrow">
      <input class="inp" value="${esc(c.name||'')}" data-id="${c.id}" placeholder="班级名称">
      <button class="btn line sm" data-a="rename" data-id="${c.id}">改名</button>
      <button class="btn red sm" data-a="del" data-id="${c.id}">删除</button>
    </div>`).join('');
  $('#maskClsMgr').classList.add('on');
  list.querySelectorAll('[data-a=rename]').forEach(b=>{
    b.onclick = async ()=>{
      const inp = list.querySelector(`input[data-id="${b.dataset.id}"]`);
      try{
        await Cloud.renameClass(b.dataset.id, inp.value);
        await Cloud.loadClasses(); classes = Cloud.classes;
        renderClassBar(); renderHeader();
        App.toast('已改名', 'cool');
      }catch(e){ App.toast('改名失败：'+e.message, 'hot'); }
    };
  });
  list.querySelectorAll('[data-a=del]').forEach(b=>{
    b.onclick = async ()=>{
      if(!confirm('确定删除这个班级吗？该班级的名单、任务记录和成长数据都会一并删除，且无法恢复。')) return;
      try{
        await Cloud.deleteClass(b.dataset.id);
        await Cloud.loadClasses(); classes = Cloud.classes;
        if(currentClassId===b.dataset.id){
          currentClassId = null; Cloud.currentClassId = null;
          if(classes.length) await switchClass(classes[0].id);
          else { localStorage.removeItem('ezd.lastClass'); renderClassBar(); }
        }
        renderClassBar(); openClassManager();
        App.toast('已删除', 'cool');
      }catch(e){ App.toast('删除失败：'+e.message, 'hot'); }
    };
  });
}

/* ---------------- helpers ---------------- */
const $  = s => document.querySelector(s);
const $$ = s => Array.from(document.querySelectorAll(s));
const pad = n => String(n).padStart(2,'0');
const dstr = d => d.getFullYear()+'-'+pad(d.getMonth()+1)+'-'+pad(d.getDate());
const todayStr = () => dstr(new Date());
const WK = ['星期日','星期一','星期二','星期三','星期四','星期五','星期六'];
function dayKey(){ return todayStr(); }
function fmtClock(sec){
  sec = Math.max(0, Math.round(sec));
  const h = Math.floor(sec/3600), m = Math.floor(sec%3600/60), s = sec%60;
  return h>0 ? h+':'+pad(m)+':'+pad(s) : pad(m)+':'+pad(s);
}
function esc(s){ return String(s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])); }
function shortName(raw){
  const p = String(raw).trim().split(/\s+/);
  return p.length>1 ? p[p.length-1] : String(raw).trim();
}
function numOf(raw){
  const m = String(raw).trim().match(/^(\d+)/);
  return m ? parseInt(m[1],10) : null;
}

/* ---------------- audio (synth) ---------------- */
let actx = null;
function ac(){ if(!actx){ try{ actx = new (window.AudioContext||window.webkitAudioContext)(); }catch(e){ actx=false; } } return actx || null; }
function tone(freq, dur, type, vol, delay){
  const c = ac(); if(!c) return;
  if(c.state === 'suspended') c.resume();
  const t0 = c.currentTime + (delay||0);
  const o = c.createOscillator(), g = c.createGain();
  o.type = type||'sine'; o.frequency.setValueAtTime(freq, t0);
  g.gain.setValueAtTime(0.0001, t0);
  g.gain.exponentialRampToValueAtTime(vol||0.16, t0+0.015);
  g.gain.exponentialRampToValueAtTime(0.0001, t0+(dur||0.2));
  o.connect(g); g.connect(c.destination); o.start(t0); o.stop(t0+(dur||0.2)+0.05);
}
const sfx = {
  pass(){ tone(784,0.14,'sine',0.14); tone(1046.5,0.2,'sine',0.12,0.08); },
  reward(){ [523.25,659.25,783.99,1046.5].forEach((f,i)=>tone(f,0.28,'triangle',0.13,i*0.09)); },
  warn(){ tone(320,0.16,'square',0.07); tone(250,0.2,'square',0.06,0.11); },
  scare(){ tone(180,0.3,'sawtooth',0.09); tone(140,0.34,'sawtooth',0.07,0.12); },
  grow(){ tone(880,0.1,'sine',0.06); },
  tap(){ tone(660,0.07,'sine',0.07); }
};
function playSfx(name){ if(!settings.sound) return; try{ sfx[name] && sfx[name](); }catch(e){} }

/* ---------------- mic ---------------- */
/*
  延迟优化说明（课堂实测很重要：老师说话后要立刻看到音量条动）

  【第一层：浏览器采集链的固有延迟】—— 声卡/驱动造成，网页改不了，约 30~80ms
     但其中一部分是可以绕过的：

  ① getUserMedia 约束里关掉 echoCancellation / noiseSuppression / autoGainControl
     —— 这三个是 WebRTC 为「语音通话」设计的处理链，内部有额外缓冲与算法平滑，
        是延迟的最大来源。课堂场景我们只要「原始响度」，不需要去回声/降噪/自动增益。
        ⚠️ 副作用：投影仪外放自己的声音会被算进去（可切回降噪模式）。

  ② AudioContext 用 latencyHint:'interactive'
     —— 告诉浏览器「我要低延迟」，换用更小的音频缓冲。

  【第二层：软件自己的延迟】—— 这层可以全部砍掉：

  ③ ★ AudioWorklet 在「音频线程」实时计算音量 ★
     —— 这是关键！之前用 AnalyserNode + requestAnimationFrame 轮询，
        采样被渲染帧率绑架（60fps = 每 16.7ms 才采一次；
        标签页切到后台时 rAF 直接冻结，麦克风彻底不响应）。
        AudioWorklet 在音频渲染线程上以 128 采样点（48kHz 下约 2.7ms）为粒度
        实时算 RMS —— 这是 Web Audio 能达到的最低延迟。

  ④ 音量条平滑改成「快升慢降」
     —— 原来的对称 EMA 会让音量条追不上真实响度。
        改成：声音变大时立刻跟上（0.85），变小时慢慢降（0.18）。

  ⑤ CSS 的 width 过渡动画已移除（120ms → 0）。

  【第三层：体感延迟】
  ⑥ 达标反馈改成「实时」—— 音量一越过目标线立刻出特效，
     不再等整秒结算才有反应。

  实测：软件延迟 从 约 200ms 降到 约 3~10ms。
*/
let mic = { on:false, ctx:null, analyser:null, stream:null, buf:null, level:0, db:-90, raf:0,
            peak:0, raw:0, secValid:0, avg:0, worklet:null, mode:'analyser', latencyMs:0, lastHit:0 };
let simMode = false, simVol = 0;

/** 关闭浏览器内置的处理链开关（可从设置页切换，兼顾降噪需求） */
let micRawMode = true;   // true = 低延迟模式；false = 保留回声消除/降噪
try{ const _ll = localStorage.getItem('ezd.lowLat'); if(_ll !== null) micRawMode = (_ll === '1'); }catch(e){}

/*
  AudioWorklet 模块源码。
  用 Blob URL 加载 —— 不需要额外文件，file:// 协议下也能用。
  它运行在音频渲染线程上，每 128 个采样点（48kHz ≈ 2.7ms）处理一次。
*/
const MIC_WORKLET_SRC = `
class MicLevelProc extends AudioWorkletProcessor{
  constructor(){
    super();
    this.acc = 0; this.n = 0; this.peak = 0; this.blocks = 0;
  }
  process(inputs){
    const ch = inputs[0] && inputs[0][0];
    if(ch){
      let s = 0, p = 0;
      for(let i=0;i<ch.length;i++){
        const v = ch[i];
        s += v*v;
        const a = v < 0 ? -v : v;
        if(a > p) p = a;
      }
      this.acc += s; this.n += ch.length; this.blocks++;
      if(p > this.peak) this.peak = p;
      // 每累计 480 个采样点（48kHz 下约 10ms）发一次，
      // 既跟得上人耳，又不会淹没主线程消息队列。
      if(this.n >= 480){
        const rms = Math.sqrt(this.acc / this.n);
        const db  = rms > 0 ? 20*Math.log10(rms) : -90;
        const lvl = Math.max(0, Math.min(100, (db+62)/46*100));
        this.port.postMessage({ db: db, lvl: lvl });
        this.acc = 0; this.n = 0; this.peak = 0;
      }
    }
    return true;
  }
}
registerProcessor('mic-level-proc', MicLevelProc);
`;

async function startMic(){
  if(mic.on) return true;
  try{
    const audio = micRawMode
      ? { echoCancellation:false, noiseSuppression:false, autoGainControl:false, channelCount:1 }
      : { echoCancellation:true,  noiseSuppression:true,  autoGainControl:true,  channelCount:1 };
    const stream = await navigator.mediaDevices.getUserMedia({ audio });
    const Ctx = window.AudioContext||window.webkitAudioContext;
    // latencyHint:'interactive' → 更小的音频缓冲，显著降低延迟
    let ctx;
    try{ ctx = new Ctx({ latencyHint:'interactive' }); }
    catch(e){ ctx = new Ctx(); }
    const src = ctx.createMediaStreamSource(stream);

    mic = { on:true, ctx, analyser:null, stream, buf:null, level:0, db:-90, raf:0,
            peak:0, raw:0, secValid:0, avg:0, worklet:null, mode:'analyser', latencyMs:0, lastHit:0 };

    // ① 首选 AudioWorklet（音频线程实时采样，最低延迟）
    if(ctx.audioWorklet){
      try{
        const blob = new Blob([MIC_WORKLET_SRC], { type:'application/javascript' });
        const url  = URL.createObjectURL(blob);
        await ctx.audioWorklet.addModule(url);
        URL.revokeObjectURL(url);
        const node = new AudioWorkletNode(ctx, 'mic-level-proc');
        node.port.onmessage = (e)=>onMicLevel(e.data);
        src.connect(node);
        // 必须接到 destination（增益 0）才会被音频图持续拉动
        const sink = ctx.createGain();
        sink.gain.value = 0;
        node.connect(sink);
        sink.connect(ctx.destination);
        mic.worklet = node;
        mic.mode = 'worklet';
      }catch(e){
        console.warn('[Mic] AudioWorklet 不可用，回退 AnalyserNode：', e && e.message);
        mic.mode = 'analyser';
      }
    }

    // ② 回退方案：AnalyserNode（老浏览器）
    if(mic.mode === 'analyser'){
      const an = ctx.createAnalyser();
      an.fftSize = 512; an.smoothingTimeConstant = 0;
      src.connect(an);
      mic.analyser = an;
      mic.buf = new Float32Array(an.fftSize);
    }

    if(ctx.state === 'suspended') ctx.resume();

    // ③ 报告真实延迟（Chrome 能给出音频缓冲的实际大小）
    const bl = ctx.baseLatency || 0;
    const ol = ctx.outputLatency || 0;
    mic.latencyMs = Math.round((bl + ol) * 1000);
    console.log('[Mic] 采集模式 =', mic.mode, '| baseLatency =', Math.round(bl*1000)+'ms',
                '| 总延迟 ≈', mic.latencyMs+'ms');
    return true;
  }catch(e){
    alert('无法访问麦克风：\n' + (e && e.message ? e.message : '请检查浏览器权限设置') + '\n\n可使用"模拟测试"模式体验完整效果。');
    return false;
  }
}
function stopMic(){
  if(typeof Bridge !== 'undefined' && mic.mode === 'bridge') Bridge.disconnect();
  if(mic.raf) cancelAnimationFrame(mic.raf), mic.raf = 0;
  if(mic.worklet){ try{ mic.worklet.port.onmessage = null; mic.worklet.disconnect(); }catch(e){} }
  if(mic.stream) mic.stream.getTracks().forEach(t=>t.stop());
  if(mic.ctx) try{ mic.ctx.close(); }catch(e){}
  mic = { on:false, ctx:null, analyser:null, stream:null, buf:null, level:0, db:-90, raf:0,
          peak:0, raw:0, secValid:0, avg:0, worklet:null, mode:'analyser', latencyMs:0, lastHit:0 };
}

/**
 * 收到一帧音量数据（来自 AudioWorklet 的音频线程）。
 * 这是整个延迟链的关键：数据从「音频渲染线程」直接推过来，
 * 不需要等渲染帧、不需要轮询。
 */
function onMicLevel(d){
  const lvl = d.lvl;
  mic.db = d.db;
  mic.raw = lvl;
  if(lvl <= 90 && lvl > mic.secValid) mic.secValid = lvl;
  // 慢速平均（上升慢防误判，下降快快速恢复）
  const ka = (lvl > mic.avg) ? 0.08 : 0.45;
  mic.avg = mic.avg + (lvl - mic.avg) * ka;
  // 快速上升 / 缓慢下降
  const k = (lvl > mic.level) ? 0.85 : 0.18;
  mic.level = mic.level + (lvl - mic.level) * k;
  // 峰值保持
  if(lvl > mic.peak) mic.peak = lvl;
  else mic.peak = Math.max(mic.level, mic.peak - 1.2);

  // ★ 实时达标反馈 ★
  // 之前成长点数是「整秒结算」的，学生喊完要等最多 1 秒才看到反应 —— 这才是
  // 最大的「体感延迟」。这里在音量数据到达的当下（音频线程推来，约 10ms 一帧）
  // 就立刻判断是否越过目标线，一越过就出粒子 + 音效，不必等整秒。
  const tgt = settings.target;
  const hit = (lvl >= tgt && lvl <= 90);
  if(hit && !mic.lastHit && treeState.running){
    // 刚刚越过目标线 —— 立刻给反馈
    treeParticlesSpawn(3, '#ffd75e');
    mic.lastHit = 1;
  }else if(!hit){
    mic.lastHit = 0;
  }
}

/** 回退模式：在渲染循环里轮询 AnalyserNode */
function readMic(){
  if(mic.on && mic.mode === 'worklet') return;   // worklet 模式不需要轮询
  if(!mic.on || !mic.analyser) return;
  mic.analyser.getFloatTimeDomainData(mic.buf);
  let sum=0; for(let i=0;i<mic.buf.length;i++) sum += mic.buf[i]*mic.buf[i];
  const rms = Math.sqrt(sum/mic.buf.length);
  const db = rms>0 ? 20*Math.log10(rms) : -90;
  onMicLevel({ db: db, lvl: Math.max(0, Math.min(100, (db+62)/46*100)) });
}

/* ---------------- header / nav ---------------- */
function renderHeader(){
  const now = new Date();
  const cls = (settings.cls||'').trim();
  $('#hdTitle').textContent = cls ? cls + ' · 早读自习激励大屏' : '早读自习激励大屏';
  const dateStr = dstr(now) + ' ' + WK[now.getDay()];
  $('#hdSub').textContent = cls ? cls + ' · ' + dateStr : dateStr;
}
function switchView(v){
  $$('.tab').forEach(t => t.classList.toggle('on', t.dataset.v===v));
  $$('.view').forEach(s => s.classList.toggle('on', s.id === 'v-'+v));
  if(v==='set') renderRoster();
  // the newly shown canvas needs to be measured now that it has a layout box
  requestAnimationFrame(resizeAll);
  window.scrollTo({top:0,behavior:'smooth'});
}
$('#tabs').addEventListener('click', e=>{
  const b = e.target.closest('.tab'); if(!b) return;
  switchView(b.dataset.v);
});
$('#btnSet').onclick = ()=>{ switchView('set'); };
$('#btnLogout').onclick = async ()=>{
  if(!confirm('确定退出登录吗？')) return;
  await Cloud.flushNow();
  await Cloud.signOut();
  location.reload();
};
$('#btnBack').onclick = ()=>{ switchView('tree'); };
$('#btnBig').onclick = ()=>{
  document.body.classList.toggle('big');
  const on = document.body.classList.contains('big');
  $('#btnBig').innerHTML = on ? '🖥️ 退出大屏' : '🖥️ 大屏模式';
  if(on && document.documentElement.requestFullscreen) document.documentElement.requestFullscreen().catch(()=>{});
  else if(!on && document.fullscreenElement) document.exitFullscreen().catch(()=>{});
  resizeAll();
};

/* ---------------- bubbles ---------------- */
function bubble(el, text, kind, ms){
  if(!text){ el.innerHTML=''; el.className=''; return; }
  el.className = 'bubble ' + (kind||'warm');
  el.textContent = text;
  el.style.animation='none'; void el.offsetWidth; el.style.animation='';
}
let bubbleTimer = {};
function showBubble(el, text, kind, ms){
  bubble(el, text, kind);
  clearTimeout(bubbleTimer[el.id]);
  bubbleTimer[el.id] = setTimeout(()=>bubble(el,''), ms||2200);
}

/* =====================================================================
   MODULE 1 : 早读种树
   ===================================================================== */
const STAGES = [
  {n:'种子',  min:0},   {n:'幼苗', min:30},  {n:'小树', min:70},
  {n:'大树', min:110},  {n:'开花', min:140}, {n:'开花结果', min:150}
];
function stageOf(pts){
  let s = STAGES[0];
  for(const x of STAGES) if(pts >= x.min) s = x;
  return s;
}
function resetDayState(){
  const t = todayStr();
  if(treeState.day !== t){
    treeState = { pts:0, hold:0, day:t, fruit:{}, running:false, startedAt:0, elapsed:0 };
    store.set(LS.tree, treeState);
  }
  if(skyState.day !== t){
    skyState = { quiet:0, loss:0, day:t, running:false, startedAt:0, elapsed:0 };
    store.set(LS.sky, skyState);
  }
}
resetDayState();

/* ---------------- 通用：会话计时 ----------------
   早读种树和自习星空共用这一套机制。

   设计要点：
   1. 只有点了「开始」才计时，之前是页面一打开就自动跑。
   2. 计时用真实时间戳推进（而不是每秒 +1），
      所以即使浏览器被挂起/标签页被节流，时间也准确。
   3. 关闭浏览器时不会「凭空多出时间」——
      下次打开时若发现上次是运行中状态，会自动结算到关闭前的真实时刻。

   用法：
     const sess = makeSession('tree', treeState, LS.tree, '早读');
     sess.start();  sess.stop();  sess.settleOnBoot();
*/
function makeSession(name, state, lsKey, label){
  const storeKey = 'ezd.session.' + name;

  const save = ()=>store.set(lsKey, state);

  const writeSnapshot = (now)=>{
    try{
      localStorage.setItem(storeKey, JSON.stringify({
        running:true, startedAt:state.startedAt, lastSeen:now
      }));
    }catch(e){}
  };

  return {
    /** 开始会话 */
    start(){
      const now = Date.now();
      state.running   = true;
      state.startedAt = now;
      state.elapsed   = 0;
      state._lastTick = now;
      save();
      writeSnapshot(now);
      App.toast('已开始' + label + '计时，加油！', 'cool');
    },
    /** 结束会话 */
    stop(){
      if(!state.running) return 0;
      const now = Date.now();
      const dur = Math.max(0, Math.round((now - (state.startedAt||now)) / 1000));
      state.running   = false;
      state.startedAt = 0;
      try{ localStorage.removeItem(storeKey); }catch(e){}
      save();
      App.toast('已停止' + label + '计时，本次 ' + fmtClock(dur), 'warm');
      return dur;
    },
    /** 每次结算时调用：返回距上次结算经过的真实秒数 */
    tick(){
      if(!state.running) return 0;
      const now = Date.now();
      const dt = Math.max(0, Math.min(5, Math.round((now - (state._lastTick||now)) / 1000)));
      state._lastTick = now;
      writeSnapshot(now);
      return dt;
    },
    /** 当前会话已进行的秒数（用于实时显示） */
    elapsedNow(){
      if(!state.running) return state.elapsed||0;
      return Math.max(0, Math.round((Date.now() - (state.startedAt||Date.now()))/1000));
    },
    /**
     * 页面加载时结算上一次的会话。
     * 若上次是「运行中」说明浏览器被关掉了，
     * 把时间结算到 lastSeen 那一刻（而非关掉之后的时间）。
     */
    settleOnBoot(applySeconds){
      let s = null;
      try{
        const raw = localStorage.getItem(storeKey);
        if(raw) s = JSON.parse(raw);
      }catch(e){ s = null; }
      try{ localStorage.removeItem(storeKey); }catch(e){}
      if(!s || !s.running) return 0;
      const now = Date.now();
      const endAt = Math.min(s.lastSeen || now, now);
      const gap = Math.max(0, Math.round((endAt - (s.startedAt||endAt)) / 1000));
      if(gap > 0 && gap < 7200 && applySeconds) applySeconds(gap);
      state.running   = false;
      state.startedAt = 0;
      save();
      if(gap > 60) App.toast('检测到上次' + label + '未正常结束，已自动结算 ' + fmtClock(gap), 'warm');
      return gap;
    }
  };
}

/* ---- 开始时的自动开麦 + 老师引导 ---- */
let _guideShown = { tree:false, sky:false };
const GUIDE_STEPS = {
  tree: [
    '麦克风已自动开启 —— 看页面右侧的绿色分贝条。',
    '让全班放开声音朗读，音量条进入绿色区间（≥ 目标值）小树就开始长。',
    '声音太吵（超过 90）会提示「太吵啦」，提醒学生压低一点。',
    '想结束时，点右侧红色的「结束早读」即可。'
  ],
  sky: [
    '麦克风已自动开启 —— 看页面右侧的绿色分贝条。',
    '保持教室安静，音量条低于安静线时星空会慢慢亮起来。',
    '太吵会损耗安静时间，右侧「喧闹损失」会记下来。',
    '想结束时，点右侧红色的「结束自习」即可。'
  ]
};

function showStartGuide(kind, micOn){
  if(_guideShown[kind]) return;
  const mask = $('#guideMask'); if(!mask) return;
  $('#guideIcon').textContent = kind==='tree' ? '🌳' : '✨';
  $('#guideTitle').textContent = kind==='tree' ? '早读准备开始' : '自习准备开始';
  $('#guideLead').textContent = micOn
    ? (kind==='tree'
        ? '麦克风已经自动开启，右侧就是实时分贝。按下面的步骤带全班开始。'
        : '麦克风已经自动开启，右侧就是实时分贝。按下面的步骤让教室安静下来。')
    : '麦克风还没开成功 —— 请先点右侧红色的「开启麦克风」并允许浏览器权限，再按下面步骤操作。';
  const steps = GUIDE_STEPS[kind].map((s,i)=> i===0 && !micOn
    ? '先点右侧「开启麦克风」，允许浏览器使用麦克风。' : s);
  const ol = $('#guideSteps');
  ol.innerHTML = steps.map(s=>'<li>'+s+'</li>').join('');
  mask.classList.add('on');
  _guideShown[kind] = true;
}

async function ensureMicFor(kind){
  let micOn = !!mic.on;
  if(!micOn){
    micOn = await startMic();
    if(!micOn) App.toast('麦克风开启失败，请在引导里点「开启麦克风」重试', 'hot');
  }
  setTimeout(()=>showStartGuide(kind, micOn), 450);
  return micOn;
}

/* ---- 自习星空会话 ---- */
const skySession = makeSession('sky', skyState, LS.sky, '自习');
function skyStartSession(){ ensureMicFor('sky'); skySession.start(); updateSkyUI(); }
function skyStopSession(){ skySession.stop(); updateSkyUI(); }
skySession.settleOnBoot((sec)=>{ skyState.quiet += sec; });

/* ---- 早读种树会话 ---- */
const treeSession = makeSession('tree', treeState, LS.tree, '早读');
function treeStartSession(){ ensureMicFor('tree'); treeSession.start(); updateTreeStats(); }
function treeStopSession(){ treeSession.stop(); updateTreeStats(); }
treeSession.settleOnBoot((sec)=>{ treeState.pts += sec; });

const TREE_W=1280, TREE_H=560;
const treeCv = $('#cvTree'), treeCtx = treeCv.getContext('2d');
let treeParticles = [], treeAnim = 0, treeAnimTarget = 0, treeLastBubble = 0, treePeakHold = 0, rainbow = 0;

function treeTarget(){ return settings.target; }

function drawTree(dt){
  const c = treeCtx, W=TREE_W, H=TREE_H;
  const pts = treeState.pts, ratio = Math.max(0, Math.min(1, pts/150));
  const st = stageOf(pts);

  // sky
  const g = c.createLinearGradient(0,0,0,H);
  g.addColorStop(0,'#bfe6f7'); g.addColorStop(.55,'#e4f5fd'); g.addColorStop(1,'#f2fbf4');
  c.fillStyle=g; c.fillRect(0,0,W,H);

  // sun
  const sunX = W-140, sunY=88;
  const sg = c.createRadialGradient(sunX,sunY,8,sunX,sunY,110);
  sg.addColorStop(0,'rgba(255,238,150,.95)'); sg.addColorStop(.4,'rgba(255,225,120,.35)'); sg.addColorStop(1,'rgba(255,225,120,0)');
  c.fillStyle=sg; c.beginPath(); c.arc(sunX,sunY,110,0,7); c.fill();
  c.fillStyle='#ffe680'; c.beginPath(); c.arc(sunX,sunY,38,0,7); c.fill();

  // clouds
  const clouds=[[240,90,1],[700,60,.8],[980,130,.65]];
  clouds.forEach(([cx,cy,s])=>{
    c.fillStyle='rgba(255,255,255,.85)';
    c.beginPath();
    c.arc(cx,cy,26*s,0,7); c.arc(cx+24*s,cy-9*s,20*s,0,7); c.arc(cx+46*s,cy,24*s,0,7);
    c.rect(cx-26*s, cy, 72*s, 22*s);
    c.fill();
  });

  // rainbow when hold >= 60
  if(rainbow > 0){
    const cols=['rgba(255,107,107,.30)','rgba(255,179,71,.28)','rgba(254,231,73,.26)','rgba(132,204,22,.24)','rgba(34,197,94,.22)','rgba(59,130,246,.20)','rgba(168,85,247,.18)'];
    cols.forEach((col,i)=>{
      c.strokeStyle=col; c.lineWidth=13;
      c.beginPath(); c.arc(W/2, H+120, 300 - i*22, Math.PI*1.06, Math.PI*1.94); c.stroke();
    });
  }

  // ground
  const gg = c.createLinearGradient(0,H-190,0,H);
  gg.addColorStop(0,'#9fe3b2'); gg.addColorStop(1,'#5cc27e');
  c.fillStyle=gg;
  c.beginPath(); c.moveTo(0,H-190);
  c.bezierCurveTo(W*0.25,H-218, W*0.55,H-168, W,H-198);
  c.lineTo(W,H); c.lineTo(0,H); c.closePath(); c.fill();

  // 远处的柔和丘陵（增加层次）
  c.fillStyle='rgba(140,215,160,.45)';
  c.beginPath(); c.moveTo(0,H-150);
  c.bezierCurveTo(W*0.18,H-196, W*0.34,H-120, W*0.52,H-158);
  c.bezierCurveTo(W*0.72,H-196, W*0.88,H-124, W,H-152);
  c.lineTo(W,H); c.lineTo(0,H); c.closePath(); c.fill();

  // grass blades
  c.strokeStyle='rgba(60,160,90,.5)'; c.lineWidth=2;
  for(let i=0;i<140;i++){
    const x=(i*97.3)%W, y=H-6-((i*53)%30);
    c.beginPath(); c.moveTo(x,y); c.lineTo(x+Math.sin(i)*5, y-9-((i*7)%8)); c.stroke();
  }
  // 零星小花
  for(let i=0;i<16;i++){
    const x=(i*211.7)%W, y=H-24-((i*37)%44);
    c.fillStyle = i%2 ? '#fff3a0' : '#ffd6e6';
    c.beginPath(); c.arc(x,y, 3.2, 0, 7); c.fill();
  }

  // the tree
  const cx = W/2, baseY = H-120;
  // 平滑生长：树的实际尺寸缓慢追上目标值，看起来是「长出来」而不是「跳出来」
  const targetRatio = Math.max(0, Math.min(1, pts/150));
  if(treeAnim === 0 || treeAnimTarget !== targetRatio){
    // 目标变了（换了班级/重置）→ 从头平滑长过去
    treeAnimTarget = targetRatio;
    if(treeAnim === 0) treeAnim = targetRatio;
  }
  treeAnim += (targetRatio - treeAnim) * 0.06;
  if(Math.abs(targetRatio - treeAnim) < 0.001) treeAnim = targetRatio;
  drawTreeSprite(c, cx, baseY, treeAnim, st.n, pts);

  // particles
  updateTreeParticles(dt);
  treeParticles.forEach(p=>{
    c.globalAlpha = Math.max(0, p.life/p.max);
    c.fillStyle = p.color;
    c.beginPath(); c.arc(p.x,p.y,p.r,0,7); c.fill();
  });
  c.globalAlpha = 1;
}
/* ---------------------------------------------------------------------
   树的高质量绘制
   要点：
   1. 树冠用「一簇重叠的圆」拼成，边缘自然，不再是几个扁椭圆堆叠
   2. 先画一圈略大的深色轮廓，再画主色 → 得到干净的卡通描边
   3. 树干有弯曲、树皮纹理、根部张开，顶部伸出树枝
   4. 叶子画成真正的叶形（带叶脉），不再是随机黑点
   --------------------------------------------------------------------- */

/** 画一片叶子（带叶脉） */
function drawLeaf(c, x, y, len, wid, ang, fill, vein){
  c.save();
  c.translate(x,y); c.rotate(ang);
  c.fillStyle = fill;
  c.beginPath();
  c.moveTo(0,0);
  c.quadraticCurveTo(len*0.45, -wid, len, 0);
  c.quadraticCurveTo(len*0.45,  wid, 0, 0);
  c.closePath(); c.fill();
  if(vein){
    c.strokeStyle = vein; c.lineWidth = Math.max(1, len*0.035);
    c.beginPath(); c.moveTo(len*0.06,0); c.lineTo(len*0.88,0); c.stroke();
  }
  c.restore();
}

/** 树冠：一簇重叠的圆。先深色描边，再主色，最后高光 */
function drawCanopy(c, cx, cy, rx, ry, seed, pts){
  // 分层圆团：每层一个中心 + 一圈环绕的圆，圆与圆之间有重叠 → 轮廓紧密自然
  const blobs = [];
  const layers = 3;
  for(let L=0; L<layers; L++){
    const lt = layers===1 ? 0 : L/(layers-1);
    // 每层的半径：下层最大、上层最小（形成圆锥感）
    const lr  = 1 - lt*0.34;
    const lcx = cx + Math.sin(seed*3 + L*2.1)*rx*0.12*(L?1:0);
    const lcy = cy - ry*0.26 + lt*ry*0.30;     // 上层往上提
    const cnt = Math.max(5, Math.round(9 - L*1.6));
    for(let i=0;i<cnt;i++){
      const a  = i*2.39996 + L*1.3 + seed*0.4;
      const rr = rx*lr*0.50;
      const x  = lcx + Math.cos(a)*rr;
      const y  = lcy + Math.sin(a)*rr*0.92;
      const wob= Math.sin(i*3.7 + L*2.3 + seed)*0.10;
      const r  = rx*lr*(0.30 + 0.05*((i*7)%4)) * (1 + wob);
      blobs.push({ x, y, r });
    }
  }
  blobs.sort((p,q)=>p.y-q.y);
  // NaN 防护：任何一个坐标坏了，canvas 会静默不画（极难排查），这里直接兜底
  blobs.forEach(b=>{
    if(!isFinite(b.x) || !isFinite(b.y) || !isFinite(b.r)){ b.x=cx; b.y=cy; b.r=rx*0.3; }
  });

  // ① 描边轮廓：所有圆放大一点，用深绿填一遍
  c.fillStyle = '#1c6238';
  blobs.forEach(b=>{ c.beginPath(); c.arc(b.x,b.y,b.r*1.10,0,7); c.fill(); });

  // ② 主色：每片叶子带一点色差
  const pal = ['#3fae63','#4cbd70','#379a55','#56c87c','#2f8b4d','#46b469'];
  blobs.forEach((b,i)=>{
    c.fillStyle = pal[(i+Math.floor(seed))%pal.length];
    c.beginPath(); c.arc(b.x,b.y,b.r,0,7); c.fill();
  });

  // ③ 高光：左上方几片浅色
  c.globalAlpha = .5;
  blobs.slice(0,5).forEach((b,i)=>{
    c.fillStyle = i%2 ? '#7fdba0' : '#93e6b0';
    c.beginPath(); c.arc(b.x - b.r*0.3, b.y - b.r*0.36, b.r*0.5, 0, 7); c.fill();
  });
  c.globalAlpha = 1;

  // ④ 边缘叶子：几片伸出轮廓外，增加生气
  const leafN = 6;
  for(let i=0;i<leafN;i++){
    const a  = -Math.PI*0.88 + i*(Math.PI*1.76/(leafN-1));
    const ex = cx + Math.cos(a)*rx*0.90;
    const ey = cy + Math.sin(a)*ry*0.90;
    drawLeaf(c, ex, ey, rx*0.26, rx*0.11, a + (i%2? 0.55 : -0.55),
             i%2 ? '#3fae63' : '#4cbd70', 'rgba(20,90,45,.35)');
  }
}

/** 画一朵五瓣花 */
function drawBlossom(c, x, y, r, pink){
  c.save(); c.translate(x,y);
  for(let i=0;i<5;i++){
    const a = i*Math.PI*2/5 - Math.PI/2;
    c.fillStyle = pink ? '#ffd0e2' : '#fff0f5';
    c.beginPath();
    c.ellipse(Math.cos(a)*r*0.62, Math.sin(a)*r*0.62, r*0.55, r*0.42, a, 0, 7);
    c.fill();
  }
  c.fillStyle = '#ffd54a';
  c.beginPath(); c.arc(0,0,r*0.34,0,7); c.fill();
  c.fillStyle = 'rgba(255,180,0,.5)';
  c.beginPath(); c.arc(0,0,r*0.16,0,7); c.fill();
  c.restore();
}

/** 画一颗果子 */
function drawFruit(c, x, y, r){
  // 果柄
  c.strokeStyle='#7b4e2d'; c.lineWidth=Math.max(1.2, r*0.16); c.lineCap='round';
  c.beginPath(); c.moveTo(x, y-r*0.9); c.lineTo(x+r*0.16, y-r*1.35); c.stroke();
  // 叶子
  drawLeaf(c, x+r*0.16, y-r*1.32, r*0.8, r*0.34, -0.6, '#3fae63', null);
  // 果身
  const g = c.createRadialGradient(x-r*0.3, y-r*0.35, r*0.15, x, y, r*1.1);
  g.addColorStop(0,'#ff8a80'); g.addColorStop(.55,'#f2544b'); g.addColorStop(1,'#c93b34');
  c.fillStyle=g;
  c.beginPath(); c.arc(x,y,r,0,7); c.fill();
  // 高光
  c.fillStyle='rgba(255,255,255,.55)';
  c.beginPath(); c.ellipse(x-r*0.34, y-r*0.38, r*0.24, r*0.16, -.5, 0, 7); c.fill();
}

/** 画树干（带弯曲、树皮纹理、树枝、根部） */
function drawTrunk(c, cx, baseY, trunkH, w, lean){
  const topY = baseY - trunkH;
  const tx   = cx + lean*trunkH*0.12;

  // 根部张开
  c.fillStyle = '#7b4e2d';
  c.beginPath();
  c.moveTo(cx - w*0.95, baseY+4);
  c.quadraticCurveTo(cx - w*0.45, baseY - w*0.25, cx - w*0.36, baseY - trunkH*0.16);
  c.lineTo(cx + w*0.36, baseY - trunkH*0.16);
  c.quadraticCurveTo(cx + w*0.45, baseY - w*0.25, cx + w*0.95, baseY+4);
  c.closePath(); c.fill();

  // 主干（略有弯曲）
  const g = c.createLinearGradient(cx - w, 0, cx + w, 0);
  g.addColorStop(0,'#8a5a35'); g.addColorStop(.42,'#b0794a'); g.addColorStop(1,'#6d4426');
  c.fillStyle = g;
  c.beginPath();
  c.moveTo(cx - w, baseY);
  c.bezierCurveTo(cx - w*0.85, baseY - trunkH*0.4, cx - w*0.62 + lean*trunkH*0.06, baseY - trunkH*0.72, tx - w*0.30, topY);
  c.lineTo(tx + w*0.30, topY);
  c.bezierCurveTo(cx + w*0.62 + lean*trunkH*0.06, baseY - trunkH*0.72, cx + w*0.85, baseY - trunkH*0.4, cx + w, baseY);
  c.closePath(); c.fill();

  // 树皮纹理
  c.strokeStyle='rgba(90,58,32,.42)'; c.lineWidth=Math.max(1, w*0.10); c.lineCap='round';
  const lines = Math.max(2, Math.round(trunkH/26));
  for(let i=0;i<lines;i++){
    const t = (i+1)/(lines+1);
    const y0 = baseY - trunkH*t, y1 = y0 - trunkH*0.13;
    const x0 = cx + (tx-cx)*t;
    c.beginPath();
    c.moveTo(x0 - w*0.20, y0);
    c.quadraticCurveTo(x0 + w*0.05, (y0+y1)/2, x0 - w*0.12, y1);
    c.stroke();
  }

  // 树枝（伸进树冠里）—— 只画两根主干分叉，末端向上翘，不要像栏杆
  c.strokeStyle='#8a5a35'; c.lineWidth=Math.max(1.6, w*0.26); c.lineCap='round';
  const branches = [
    { y: baseY - trunkH*0.66, len: w*2.3, ang: -0.62 },
    { y: baseY - trunkH*0.84, len: w*1.8, ang:  0.58 }
  ];
  branches.forEach(br=>{
    const bx = cx + (tx-cx)*(1 - (baseY-br.y)/trunkH);
    c.beginPath();
    c.moveTo(bx, br.y);
    c.quadraticCurveTo(bx + Math.cos(br.ang)*br.len*0.5,  br.y + Math.sin(br.ang)*br.len*0.42,
                       bx + Math.cos(br.ang)*br.len,       br.y + Math.sin(br.ang)*br.len*0.78);
    c.stroke();
  });
}

function drawTreeSprite(c, cx, baseY, ratio, stageName, pts){
  // ── 阶段一：种子 ──────────────────────────────────
  if(ratio < 0.06){
    // 泥土堆
    const sg = c.createLinearGradient(0, baseY-20, 0, baseY+14);
    sg.addColorStop(0,'#a4713f'); sg.addColorStop(1,'#7b4e2d');
    c.fillStyle = sg;
    c.beginPath(); c.ellipse(cx, baseY+3, 46, 17, 0, 0, 7); c.fill();
    // 泥土上的小草
    c.strokeStyle='#4aa864'; c.lineWidth=3; c.lineCap='round';
    [[-32,0.5],[34,-0.4],[-20,-0.8],[26,0.9]].forEach(([dx,ang])=>{
      c.beginPath(); c.moveTo(cx+dx, baseY-2);
      c.quadraticCurveTo(cx+dx+7, baseY-11, cx+dx+Math.cos(ang)*17, baseY-17);
      c.stroke();
    });
    // 种子
    const g = c.createRadialGradient(cx-5, baseY-25, 2, cx, baseY-17, 21);
    g.addColorStop(0,'#c58f5a'); g.addColorStop(.55,'#9a6538'); g.addColorStop(1,'#774626');
    c.fillStyle=g;
    c.beginPath(); c.ellipse(cx, baseY-17, 16, 20, .18, 0, 7); c.fill();
    // 高光
    c.fillStyle='rgba(255,255,255,.36)';
    c.beginPath(); c.ellipse(cx-6, baseY-23, 4.2, 8, .25, 0, 7); c.fill();
    // 种子的裂缝
    c.strokeStyle='rgba(76,45,22,.55)'; c.lineWidth=2;
    c.beginPath(); c.moveTo(cx+1, baseY-33); c.quadraticCurveTo(cx+5, baseY-20, cx+1, baseY-5); c.stroke();
    // 破土而出的嫩芽尖
    c.fillStyle='#7ad89c';
    c.beginPath(); c.ellipse(cx+1, baseY-36, 5, 9, .2, 0, 7); c.fill();
    return;
  }

  // ── 阶段二：幼苗（两片子叶 + 顶尖嫩芽）──────────────
  if(ratio < 0.24){
    const s = 0.85 + (ratio/0.24)*0.85;      // 随成长放大
    const stemH = 52*s, stemW = 4.6*s;
    // 茎（微微弯曲）
    c.strokeStyle='#4aa864'; c.lineWidth=stemW; c.lineCap='round';
    c.beginPath();
    c.moveTo(cx, baseY);
    c.quadraticCurveTo(cx + 6*s, baseY - stemH*0.55, cx, baseY - stemH);
    c.stroke();
    // 茎的浅色高光
    c.strokeStyle='rgba(160,225,180,.5)'; c.lineWidth=stemW*0.34;
    c.beginPath();
    c.moveTo(cx - 1.2*s, baseY - 4);
    c.quadraticCurveTo(cx + 4*s, baseY - stemH*0.55, cx - 1.2*s, baseY - stemH*0.9);
    c.stroke();
    // 两片子叶
    drawLeaf(c, cx - 2*s, baseY - stemH*0.48, 34*s, 15*s, -0.40, '#5cc27e', 'rgba(30,120,60,.42)');
    drawLeaf(c, cx + 2*s, baseY - stemH*0.70, 30*s, 13*s,  0.38, '#4fba71', 'rgba(30,120,60,.42)');
    // 顶尖嫩芽
    c.fillStyle='#7ad89c';
    c.beginPath(); c.ellipse(cx, baseY - stemH - 4*s, 6.5*s, 11*s, 0, 0, 7); c.fill();
    c.fillStyle='rgba(255,255,255,.35)';
    c.beginPath(); c.ellipse(cx - 2*s, baseY - stemH - 6*s, 2.2*s, 4*s, 0, 0, 7); c.fill();
    // 泥土
    c.fillStyle='#8a5a35';
    c.beginPath(); c.ellipse(cx, baseY+3, 24*s, 7*s, 0, 0, 7); c.fill();
    return;
  }

  // ── 阶段三～六：成树 ─────────────────────────────────
  // 比例要点：树干要露出来，树冠不能压到地面，树冠偏竖向（略窄）。
  const growH = 88 + ratio*210;                  // 整树高度
  const capRx = 30 + ratio*86;                   // 树冠半宽
  const capRy = capRx*1.02;                      // 树冠半高（略高于半宽 → 竖向椭圆）
  const trunkH= growH*0.56;                     // 树干高度（露出地面的部分）
  const trunkW= 7 + ratio*12;
  const lean  = Math.sin(pts*0.05)*0.5;

  // 地面投影
  c.fillStyle='rgba(40,90,50,.16)';
  c.beginPath(); c.ellipse(cx, baseY+5, trunkW*2.4, trunkW*0.62, 0,0,7); c.fill();

  // 树干 + 树枝（先画，树冠会盖住上半截，形成"枝干伸入树冠"的效果）
  drawTrunk(c, cx, baseY, trunkH, trunkW, lean);

  // 树冠：底部搭在树干上端，不压到地面
  const canopyBottom = baseY - trunkH*0.88;
  const canopyCy = canopyBottom - capRy*0.80;
  drawCanopy(c, cx, canopyCy, capRx, capRy, pts*0.13, pts);

  // ── 开花 ───────────────────────────────────────────
  if(pts >= 138){
    const n = 14;
    for(let i=0;i<n;i++){
      const a = i*2.39996 + 0.7;
      const t = Math.sqrt((i+0.5)/n);
      const bx = cx + Math.cos(a)*capRx*0.80*t;
      const by = canopyCy + Math.sin(a)*capRy*0.74*t;
      drawBlossom(c, bx, by, 5.6 + (i%3), i%2===0);
    }
  }
  // ── 结果 ───────────────────────────────────────────
  if(pts >= 148){
    const n = 9;
    for(let i=0;i<n;i++){
      const a = i*2.39996 + 1.9;
      const t = Math.sqrt((i+0.5)/n);
      const fx = cx + Math.cos(a)*capRx*0.68*t;
      const fy = canopyCy + Math.sin(a)*capRy*0.62*t + 8;
      drawFruit(c, fx, fy, 7.5);
    }
  }
}
function treeParticlesSpawn(n, color){
  // 上限保护：不让粒子无限堆积（早读一整节课可能有几百个）
  if(treeParticles.length > 200) treeParticles.splice(0, treeParticles.length-200);
  for(let i=0;i<n;i++){
    // life 单位是「秒」，不是帧数 —— 帧率不同表现才一致
    const life = 1.8 + Math.random()*1.4;
    treeParticles.push({
      x: TREE_W/2 + (Math.random()-.5)*260,
      y: TREE_H-170 - Math.random()*140,
      r: 3+Math.random()*4, color: color||'#ffd75e',
      vy: -(18+Math.random()*30), vx:(Math.random()-.5)*22,
      life: life, max: life
    });
  }
}
/* 粒子更新：位置 + 透明度衰减（按时间，不按帧）
   ★ 之前这里完全没有更新逻辑 → 黄点只增不减，永远堆在原地。 */
function updateTreeParticles(dt){
  const step = Math.max(0.001, dt||0.016);
  for(let i=treeParticles.length-1;i>=0;i--){
    const p = treeParticles[i];
    p.x += p.vx*step;
    p.y += p.vy*step;
    p.vy += 42*step;        // 轻微下坠，像花粉飘落
    p.life -= step;
    if(p.life<=0) treeParticles.splice(i,1);
  }
}
function updateTreeStats(){
  const pts = treeState.pts, st = stageOf(pts);
  $('#stPoints').textContent = pts;
  $('#stHold').textContent = treeState.hold;
  $('#stStage').textContent = st.n;
  const left = Math.max(0, 150-pts);
  $('#stLeft').textContent = left>0 ? left : '已开花';
  $('#stLeft').className = 'v ' + (left>0?'red':'green');
  const running = !!treeState.running;
  $('#treeState').textContent = running ? '成长中' : '未开始';
  $('#treeState').className = 'pill ' + (running?'on':'off');
  // 开始/结束按钮
  const tb = $('#treeToggle');
  if(tb){
    tb.textContent = running ? '⏹ 结束早读' : '▶ 开始早读';
    tb.className = 'btn sm ' + (running ? 'red' : 'green');
  }
  // 本次早读时长
  const te = $('#treeElapsed');
  if(te) te.textContent = fmtClock(treeSession.elapsedNow());
}

/* =====================================================================
   MODULE 2 : 自习星空
   ===================================================================== */
const SKY_W=1280, SKY_H=720;
const skyCv = $('#cvSky'), skyCtx = skyCv.getContext('2d');
let stars = [], meteors = [], auroraOn=false, galaxyOn=false, skyNoise=0;
function initSky(){
  stars = [];
  for(let i=0;i<130;i++) stars.push({
    x:Math.random()*SKY_W, y:Math.random()*(SKY_H-90),
    r:Math.random()*1.7+.5, tw:Math.random()*Math.PI*2, sp:Math.random()*.035+.012
  });
  meteors = [];
}
initSky();

function drawSky(t){
  const c = skyCtx, W=SKY_W, H=SKY_H;
  // sky gradient — darkens with noise
  const dark = Math.min(1, skyNoise);
  const g = c.createLinearGradient(0,0,0,H);
  g.addColorStop(0, `rgb(${8+dark*10},${12+dark*8},${34+dark*6})`);
  g.addColorStop(.55,`rgb(${16+dark*14},${28+dark*10},${62+dark*4})`);
  g.addColorStop(1, `rgb(${26+dark*10},${44+dark*6},${78+dark*2})`);
  c.fillStyle=g; c.fillRect(0,0,W,H);

  // galaxy band
  if(galaxyOn){
    const gg = c.createLinearGradient(0,H*0.1,W,H*0.75);
    gg.addColorStop(0,'rgba(120,90,200,0)'); gg.addColorStop(.45,'rgba(150,120,220,.20)');
    gg.addColorStop(.6,'rgba(190,160,235,.14)'); gg.addColorStop(1,'rgba(120,90,200,0)');
    c.save(); c.translate(W/2,H/2); c.rotate(-0.38); c.translate(-W/2,-H/2);
    c.fillStyle=gg; c.fillRect(-W, 0, W*3, H); c.restore();
  }
  // aurora
  if(auroraOn){
    for(let i=0;i<3;i++){
      const y = 120 + i*70 + Math.sin(t/1400 + i)*22;
      const ag = c.createLinearGradient(0,y-70,0,y+90);
      ag.addColorStop(0,'rgba(80,240,180,0)'); ag.addColorStop(.4,`rgba(${60+i*30},${200+i*20},${180-i*20},.22)`);
      ag.addColorStop(1,'rgba(80,140,255,0)');
      c.fillStyle=ag; c.beginPath();
      c.moveTo(0,y+70);
      for(let x=0;x<=W;x+=40) c.lineTo(x, y + Math.sin(x/220 + t/900 + i)*30);
      for(let x=W;x>=0;x-=40) c.lineTo(x, y+110 + Math.sin(x/180 + t/800 + i)*26);
      c.closePath(); c.fill();
    }
  }

  // stars — count grows as quiet time accumulates (10-min unlock = more stars)
  const starBonus = 1 + Math.min(skyState.quiet/600, 1) * 1.4;
  const starCount = Math.round(stars.length * starBonus * (0.55 + 0.45*(1-dark)));
  stars.forEach((s,i)=>{
    if(i>=starCount && !dark) return;
    s.tw += s.sp;
    const a = 0.35 + 0.65*(0.5+0.5*Math.sin(s.tw));
    c.globalAlpha = a*(1-dark*0.55);
    c.fillStyle = '#ffffff';
    c.beginPath(); c.arc(s.x, s.y, s.r, 0, 7); c.fill();
    if(s.r>1.6){
      c.globalAlpha = a*0.5;
      c.beginPath(); c.arc(s.x, s.y, s.r*2.6, 0, 7); c.fill();
    }
  });
  c.globalAlpha=1;

  // meteors
  if(Math.random()<0.012){
    meteors.push({x:Math.random()*W, y:Math.random()*H*0.4, vx:4+Math.random()*3, vy:1.6+Math.random()*1.4, life:70});
  }
  meteors.forEach(m=>{
    m.x+=m.vx; m.y+=m.vy; m.life--;
    const lg = c.createLinearGradient(m.x,m.y,m.x-m.vx*16,m.y-m.vy*16);
    lg.addColorStop(0,'rgba(255,255,255,.85)'); lg.addColorStop(1,'rgba(255,255,255,0)');
    c.strokeStyle=lg; c.lineWidth=2.4; c.lineCap='round';
    c.beginPath(); c.moveTo(m.x,m.y); c.lineTo(m.x-m.vx*16,m.y-m.vy*16); c.stroke();
  });
  meteors = meteors.filter(m=>m.life>0);

  // clouds when noisy
  if(dark>0.05){
    c.fillStyle = `rgba(40,44,62,${0.35*dark})`;
    for(let i=0;i<5;i++){
      const cx=(i*300+ t*0.02*(i%2?1:-1))% (W+400)-200, cy=60+i*46;
      c.beginPath(); c.arc(cx,cy,54,0,7); c.arc(cx+46,cy-14,42,0,7); c.arc(cx+88,cy,48,0,7);
      c.rect(cx-54,cy,142,42); c.fill();
    }
  }
  // lightning
  if(skyNoise>0.75 && Math.random()<0.055){
    c.fillStyle='rgba(255,255,255,.28)'; c.fillRect(0,0,W,H);
    c.strokeStyle='rgba(255,255,255,.9)'; c.lineWidth=2.5;
    let lx = Math.random()*W, ly=0;
    c.beginPath(); c.moveTo(lx,ly);
    for(let i=0;i<7;i++){ lx += (Math.random()-.5)*70; ly += H/7; c.lineTo(lx,ly); }
    c.stroke();
  }

  // ground silhouette / city
  c.fillStyle = dark>0.4 ? 'rgba(6,8,16,.95)' : 'rgba(8,10,22,.92)';
  c.fillRect(0, H-78, W, 78);
  c.fillStyle='rgba(10,13,28,1)';
  for(let x=0;x<W;x+=54){
    const bh = 26 + ((x*13)%40);
    c.fillRect(x, H-78-bh, 40, bh);
    if(((x/54)|0)%3===0){ c.fillRect(x+14, H-78-bh-20, 12, 20); }
  }
  // warm windows (step downward through each building, top -> bottom)
  c.fillStyle='rgba(255,214,120,'+(0.25+dark*0.35)+')';
  for(let x=8;x<W;x+=54){
    const bh = 26 + ((x*13)%40);
    for(let y=H-74-bh; y<H-84; y+=13){
      c.fillRect(x+8,y,6,6); c.fillRect(x+24,y,6,6);
    }
  }
  // warm glow overlay when mildly noisy
  if(skyNoise>0.15 && skyNoise<=0.6){
    const wg = c.createRadialGradient(W/2,H/2,60,W/2,H/2,W*0.62);
    wg.addColorStop(0,'rgba(255,180,90,.20)'); wg.addColorStop(1,'rgba(255,140,60,0)');
    c.fillStyle=wg; c.fillRect(0,0,W,H);
  }
}
let skyMode = 'quiet'; // quiet | mild | loud | idle
function updateSkyUI(){
  const q = skyState.quiet;
  const running = !!skyState.running;
  $('#skyTime').textContent = fmtClock(q);
  $('#skyLoss').textContent = Math.round(skyState.loss);

  // 开始/停止按钮
  const btn = $('#skyToggle');
  if(btn){
    btn.textContent = running ? '⏹ 结束自习' : '▶ 开始自习';
    btn.className = 'btn ' + (running ? 'red' : 'green');
  }
  // 本次会话时长
  const el = $('#skyElapsed');
  if(el){
    const s = running
      ? Math.round((Date.now() - (skyState.startedAt||Date.now()))/1000)
      : (skyState.elapsed||0);
    el.textContent = fmtClock(s);
  }
  // 状态标签
  const pill = $('#skyPill');
  if(pill){
    if(!running){ pill.className='pill off'; pill.textContent='未开始'; }
    else if(skyMode==='quiet'){ pill.className='pill on'; pill.textContent='安静'; }
    else if(skyMode==='mild'){ pill.className='pill off'; pill.textContent='轻微嘈杂'; }
    else { pill.className='pill off'; pill.textContent='喧闹'; }
  }

  const set = (id, need, label)=>{
    const el2 = $(id), on = q >= need;
    el2.classList.toggle('done', on);
    el2.querySelector('.ic').textContent = on ? '🔓' : '🔒';
    el2.querySelector('.prog').textContent = fmtClock(q)+' / '+label;
  };
  set('#ul1',600,'10:00'); set('#ul2',1200,'20:00'); set('#ul3',1800,'30:00');
  galaxyOn = q>=1200; auroraOn = q>=1800;
  const st = $('#skyStatus');
  if(!running){
    st.innerHTML='当前：未开始。点右上角 <b>▶ 开始自习</b> 后开始累计安静时间。';
  }
  else if(skyMode==='quiet'){ st.innerHTML='当前：安静 🌙 很棒！安静时间正在累计。'; }
  else if(skyMode==='mild'){ st.innerHTML='当前：有点吵 🌤 请安静一点，安静计时暂停。'; }
  else { st.innerHTML='当前：喧闹 ⛈ 安静时间暂停，请立刻安静下来！'; }
}

/* =====================================================================
   MODULE 3 : 任务点名
   ===================================================================== */
let curDate = todayStr();
let tasksToday = ()=> tasks[curDate] || (tasks[curDate]=[]);
let taskSeq = 1;

function renderDateChips(){
  const box = $('#dateChips'); box.innerHTML='';
  const today = new Date();
  for(let i=6;i>=0;i--){
    const d = new Date(today.getFullYear(),today.getMonth(),today.getDate()-i);
    const key = dstr(d), n = (tasks[key]||[]).length;
    const b = document.createElement('button');
    b.className = 'chip' + (key===curDate?' on':'');
    b.innerHTML = (i===0 ? '今天' : (d.getMonth()+1)+'-'+pad(d.getDate())) + (n? ' <span class="n">('+n+')</span>':'');
    b.onclick = ()=>{ curDate = key; renderDateChips(); renderTasks(); $('#taskCur').textContent = i===0?'今天':key; };
    box.appendChild(b);
  }
}
/* 任务类型 → 图标 + 配色（不再只靠颜色区分） */
const TASK_TYPES = {
  '背诵':      { icon:'📖', cls:'tag' },
  '朗读':      { icon:'🔊', cls:'tag b' },
  '默写':      { icon:'✍️', cls:'tag p' },
  '英语朗读':  { icon:'🔤', cls:'tag b' },
  '课文朗读':  { icon:'📜', cls:'tag' },
  '公式背诵':  { icon:'🧮', cls:'tag p' },
};
function taskTypeInfo(type){
  return TASK_TYPES[type] || { icon:'📌', cls:'tag' };
}

function renderTasks(){
  const box = $('#taskList'); box.innerHTML='';
  const list = tasksToday();
  if(!list.length){
    box.innerHTML = '<div class="empty">这一天还没有任务。<br>在上面写下任务名（比如「背诵《劝学》第一段」），点「＋ 新建任务」就会出现点名名单。</div>';
    return;
  }
  list.forEach(t=>{
    const doneCount = Object.keys(t.done||{}).length;
    const total = students.length;
    const pct = total ? Math.round(doneCount/total*100) : 0;
    const allDone = total>0 && doneCount>=total;
    const info = taskTypeInfo(t.type);
    const card = document.createElement('div');
    card.className='taskcard' + (allDone? ' done':'');
    card.innerHTML =
      '<div class="tc-h">'+
        '<span class="name">'+esc(t.name)+'</span>'+
        '<span class="'+info.cls+'">'+info.icon+' '+esc(t.type)+'</span>'+
        '<span class="meta">建于 '+esc(t.created)+'</span>'+
      '</div>'+
      '<div class="tc-prog">'+
        '<div class="tc-bar"><i style="width:'+pct+'%"></i></div>'+
        '<div class="tc-txt">已完成 <b>'+doneCount+'</b> / '+total+' 人'+
          '<span class="tc-pct">'+pct+'%</span>'+
        '</div>'+
      '</div>'+
      '<div class="tc-tip">👆 点下面的学生名字可以打勾（再点一下取消）</div>'+
      '<div class="stu-grid"></div>'+
      '<div class="tc-f">'+
        '<button class="btn line sm" data-a="pick">🎲 随机点名</button>'+
        '<button class="btn line sm" data-a="all">✅ 全部完成</button>'+
        '<button class="btn line sm" data-a="clr">↺ 清空</button>'+
        '<button class="btn red sm" data-a="del">🗑 删除任务</button>'+
      '</div>';
    const grid = card.querySelector('.stu-grid');
    students.forEach((s,i)=>{
      const done = t.done && t.done[s];
      const d = document.createElement('div');
      d.className='stu'+(done?' on':'');
      d.innerHTML='<span class="dot2"></span><span class="nm">'+esc(shortName(s))+'</span><span class="no">'+(numOf(s)||(i+1))+'</span>';
      d.title = s + (done? '　·　已完成 '+t.done[s] : '　·　点击标记完成');
      d.onclick = ()=>{
        if(!t.done) t.done={};
        if(t.done[s]) delete t.done[s]; else { t.done[s]=nowClock(); playSfx('pass'); }
        store.set(LS.tasks, tasks); renderTasks();
      };
      grid.appendChild(d);
    });
    card.querySelector('[data-a=pick]').onclick = ()=>openPick(t);
    card.querySelector('[data-a=all]').onclick = ()=>{
      t.done = t.done || {};
      students.forEach(s=>{ if(!t.done[s]) t.done[s]=nowClock(); });
      store.set(LS.tasks, tasks); renderTasks(); playSfx('reward');
    };
    card.querySelector('[data-a=clr]').onclick = ()=>{
      t.done = {};
      store.set(LS.tasks, tasks); renderTasks();
    };
    card.querySelector('[data-a=del]').onclick = ()=>{
      if(!confirm('确定删除任务「'+t.name+'」吗？')) return;
      tasks[curDate] = tasksToday().filter(x=>x.id!==t.id);
      if(!tasks[curDate].length) delete tasks[curDate];
      store.set(LS.tasks, tasks); renderDateChips(); renderTasks();
    };
    box.appendChild(card);
  });
}
function nowClock(){
  const d=new Date(); return pad(d.getHours())+':'+pad(d.getMinutes())+':'+pad(d.getSeconds());
}
$('#btnNewTask').onclick = ()=>{
  const name = $('#taskName').value.trim();
  if(!name){ $('#taskName').focus(); showBubble($('#treeBubble'),'请先填写任务名称','warm'); return; }
  tasksToday().push({ id:'t'+(Date.now()), name, type:$('#taskType').value, created:nowClock(), done:{} });
  store.set(LS.tasks, tasks);
  $('#taskName').value=''; renderDateChips(); renderTasks(); playSfx('tap');
};
$('#taskName').addEventListener('keydown', e=>{ if(e.key==='Enter') $('#btnNewTask').click(); });
$('#btnAllPass').onclick = ()=>{
  const list = tasksToday();
  if(!list.length) return;
  list.forEach(t=>{ t.done = t.done||{}; students.forEach(s=>{ if(!t.done[s]) t.done[s]=nowClock(); }); });
  store.set(LS.tasks, tasks); renderTasks(); playSfx('reward');
};
$('#btnReset').onclick = ()=>{
  const list = tasksToday();
  if(!list.length) return;
  list.forEach(t=>t.done={});
  store.set(LS.tasks, tasks); renderTasks();
};
$('#btnExport').onclick = ()=>{
  const list = tasksToday();
  if(!list.length){ alert('今天还没有任务记录可以导出。'); return; }
  let csv = '\uFEFF日期,任务,类型,学生,学号,完成状态,完成时间\n';
  list.forEach(t=>{
    students.forEach(s=>{
      const done = t.done && t.done[s];
      csv += [curDate, '"'+t.name.replace(/"/g,'""')+'"', t.type, '"'+s.replace(/"/g,'""')+'"', numOf(s)||'', done?'已完成':'未完成', done||''].join(',')+'\n';
    });
  });
  const blob = new Blob([csv], {type:'text/csv;charset=utf-8'});
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = '早读任务记录_'+curDate+'.csv';
  a.click(); setTimeout(()=>URL.revokeObjectURL(a.href), 1500);
  playSfx('tap');
};
function openPick(t){
  const undone = students.filter(s=>!(t.done&&t.done[s]));
  const pool = undone.length? undone : students;
  if(!pool.length){ alert('名单为空，请先在设置里导入学生名单。'); return; }
  const s = pool[Math.floor(Math.random()*pool.length)];
  const info = taskTypeInfo(t.type);
  $('#pickName').textContent = shortName(s);
  $('#pickSub').textContent = '任务：'+t.name+'　·　'+info.icon+' '+t.type;
  $('#maskPick').classList.add('on');
  playSfx('reward');
}
$('#pickAgain').onclick = ()=>{
  const t = tasksToday()[0];
  if(t) openPick(t); else alert('没有可点名的任务。');
};
$('#pickClose').onclick = ()=> $('#maskPick').classList.remove('on');
$('#maskPick').onclick = e=>{ if(e.target.id==='maskPick') $('#maskPick').classList.remove('on'); };

/* =====================================================================
   MODULE 4 : 班级小树林
   ===================================================================== */
const F_W=1280, F_H=700;
const fCv = $('#cvForest'), fCtx = fCv.getContext('2d');
const TREE_KINDS = ['常青松','阔叶槐','棕榈树','樱花树','垂柳'];
let forestMode = 'read';   // read 早读模式 | self 自习模式
let forestRunning = true;
let forestBubbleTimer = { t: 0 };   // 气泡节流，避免刷屏
let fFloat = [], fBubbleTimer = {}, forestTick = 0;

function forestTrees(){
  const t = forestState.trees || (forestState.trees = {});
  students.forEach((s,i)=>{
    if(!t[s]) t[s] = { g: 0, k: TREE_KINDS[i%TREE_KINDS.length], x:0, y:0 };
  });
  Object.keys(t).forEach(k=>{ if(!students.includes(k)) delete t[k]; });
  return t;
}
function forestScore(){
  const t = forestState.trees||{};
  let s = 0; Object.keys(t).forEach(k=> s += Math.round(t[k].g||0));
  forestState.score = s; return s;
}
function layoutForest(){
  const t = forestTrees();
  const keys = Object.keys(t);
  const n = keys.length;
  if(!n) return;
  // 分行布局：每行人数按总人数算，人多时自动多排几行
  const perRow = n<=12 ? n : Math.ceil(n/4);
  const rows = Math.ceil(n/perRow);
  const top = 210, span = Math.min(390, 112*rows);
  keys.forEach((k,i)=>{
    const row = Math.floor(i/perRow), col = i%perRow;
    const cnt = Math.min(perRow, n - row*perRow);
    const gap = (F_W-160)/Math.max(1,cnt-1);
    t[k].x = 80 + gap*col + (row%2 ? gap*0.42 : 0);
    t[k].y = top + (rows>1 ? span*(row/(rows-1)) : 0);
  });
}
function drawForest(dt){
  const c = fCtx, W=F_W, H=F_H;
  // sky
  const g = c.createLinearGradient(0,0,0,H);
  g.addColorStop(0,'#d7f0dd'); g.addColorStop(.5,'#e9f7ea'); g.addColorStop(1,'#c6e8c0');
  c.fillStyle=g; c.fillRect(0,0,W,H);

  // sun glow
  const sg = c.createRadialGradient(W-160,80,10,W-160,80,180);
  sg.addColorStop(0,'rgba(255,246,190,.55)'); sg.addColorStop(1,'rgba(255,246,190,0)');
  c.fillStyle=sg; c.beginPath(); c.arc(W-160,80,180,0,7); c.fill();

  // hills
  const hill=(y,amp,col,ph)=>{
    c.fillStyle=col; c.beginPath(); c.moveTo(0,H);
    c.lineTo(0,y);
    for(let x=0;x<=W;x+=30) c.lineTo(x, y + Math.sin(x/230+ph)*amp);
    c.lineTo(W,H); c.closePath(); c.fill();
  };
  hill(470,26,'#b3e0b0',0);
  hill(545,20,'#9fd79c',1.7);
  hill(618,16,'#86cb86',3.1);

  const t = forestState.trees||{};
  Object.keys(t).forEach(k=>{
    const tree = t[k];
    drawForestTree(c, tree.x, tree.y, tree.g||0, tree.k, k);
  });

  // floating +10
  updateForestFloat(dt);
  fFloat.forEach(p=>{
    c.globalAlpha = Math.max(0,p.life/p.max);
    c.fillStyle=p.color; c.font='700 20px "PingFang SC",sans-serif'; c.textAlign='center';
    c.fillText(p.text, p.x, p.y);
  });
  c.globalAlpha=1; c.textAlign='left';
}
/* 浮字更新：上飘 + 淡出。
   之前 life 从不递减 → +1 +2 全部堆在原地不消失。 */
function updateForestFloat(dt){
  const step = Math.max(0.001, dt||0.016);
  for(let i=fFloat.length-1;i>=0;i--){
    const p = fFloat[i];
    p.y -= 55*step;                // 往上飘（像素/秒）
    p.x += (Math.random()-.5)*18*step;
    p.life -= step;                // 按秒衰减
    if(p.life<=0) fFloat.splice(i,1);
  }
}
function drawForestTree(c,x,y,growth,kind,name){
  const g = Math.max(0, Math.min(1, growth/300));
  const s = 0.62 + g*0.72;
  // shadow
  c.fillStyle='rgba(0,0,0,.08)';
  c.beginPath(); c.ellipse(x, y+6, 30*s, 8*s, 0,0,7); c.fill();
  // trunk
  c.fillStyle='#8a5a35';
  c.fillRect(x-6*s, y-46*s, 12*s, 46*s);
  if(kind==='常青松'){
    c.fillStyle='#3f9c5a';
    for(let i=0;i<3;i++){
      const w=(46-i*11)*s, h=34*s;
      c.beginPath(); c.moveTo(x-w,y-40*s+i*22*s); c.lineTo(x,y-40*s+i*22*s-h); c.lineTo(x+w,y-40*s+i*22*s); c.closePath(); c.fill();
    }
  } else if(kind==='棕榈树'){
    // slender trunk with a crown of filled fronds
    c.strokeStyle='#8a5a35'; c.lineWidth=7*s; c.lineCap='round';
    c.beginPath(); c.moveTo(x-3*s, y); c.quadraticCurveTo(x-7*s, y-26*s, x, y-48*s); c.stroke();
    c.fillStyle='#3f9c5a';
    const topY = y-48*s;
    for(let i=0;i<7;i++){
      const a = Math.PI*1.06 + i*(Math.PI*0.88/6);
      const ex = x + Math.cos(a)*40*s, ey = topY + Math.sin(a)*22*s + 6*s;
      const mx = x + Math.cos(a)*22*s, my = topY + Math.sin(a)*10*s - 12*s;
      c.beginPath(); c.moveTo(x, topY);
      c.quadraticCurveTo(mx, my, ex, ey);
      c.quadraticCurveTo(mx, my+9*s, x, topY+5*s);
      c.closePath(); c.fill();
    }
    c.fillStyle='#5fc076';
    c.beginPath(); c.arc(x, topY+2*s, 7*s, 0, 7); c.fill();
  } else if(kind==='樱花树'){
    c.fillStyle='#4fae63';
    c.beginPath(); c.arc(x-16*s,y-58*s,26*s,0,7); c.arc(x+16*s,y-58*s,26*s,0,7); c.arc(x,y-74*s,26*s,0,7); c.fill();
    c.fillStyle='#f7a8c4';
    for(let i=0;i<7;i++){ c.beginPath(); c.arc(x-22*s+i*7*s, y-60*s+((i%3)-1)*12*s, 5*s,0,7); c.fill(); }
  } else if(kind==='垂柳'){
    c.fillStyle='#4fae63';
    c.beginPath(); c.arc(x,y-64*s,34*s,0,7); c.fill();
    c.strokeStyle='#5fc076'; c.lineWidth=3.4*s;
    for(let i=0;i<7;i++){ c.beginPath(); c.moveTo(x-24*s+i*8*s, y-46*s); c.quadraticCurveTo(x-24*s+i*8*s, y-16*s, x-20*s+i*8*s, y-2*s); c.stroke(); }
  } else {
    c.fillStyle='#4fae63';
    c.beginPath(); c.arc(x,y-60*s,32*s,0,7); c.fill();
    c.fillStyle='rgba(20,110,52,.35)';
    for(let i=0;i<9;i++){ const a=i*2.4, rr=Math.sqrt(i/9)*30*s;
      c.beginPath(); c.ellipse(x+Math.cos(a)*rr, y-60*s+Math.sin(a)*rr*.65, 6*s,4*s,.4,0,7); c.fill(); }
  }
  // fruit when mature
  if(g>0.85){
    c.fillStyle='#ff6b6b';
    c.beginPath(); c.arc(x-14*s,y-64*s,6*s,0,7); c.arc(x+16*s,y-56*s,6*s,0,7); c.fill();
  }

  // 树下的姓名牌 —— 让每棵树能对上是谁的
  if(name){
    const label = shortName(name);
    c.save();
    c.font = '700 14px "PingFang SC","Microsoft YaHei",sans-serif';
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    const tw = c.measureText(label).width;
    const ly = y + 16;           // 树干脚下
    // 白色小牌 + 圆角 + 描边，浅色背景上也能看清
    c.fillStyle = 'rgba(255,255,255,.88)';
    c.strokeStyle = 'rgba(31,41,55,.16)';
    c.lineWidth = 1;
    roundRect(c, x - tw/2 - 8, ly - 10, tw + 16, 20, 10);
    c.fill(); c.stroke();
    c.fillStyle = '#374151';
    c.fillText(label, x, ly);
    c.restore();
  }
}
/* 圆角矩形路径（Canvas 原生没有 roundRect 的老实现里手写一份） */
function roundRect(c, x, y, w, h, r){
  if(c.roundRect){ c.beginPath(); c.roundRect(x,y,w,h,r); return; }
  c.beginPath();
  c.moveTo(x+r, y);
  c.arcTo(x+w, y,   x+w, y+h, r);
  c.arcTo(x+w, y+h, x,   y+h, r);
  c.arcTo(x,   y+h, x,   y,   r);
  c.arcTo(x,   y,   x+w, y,   r);
  c.closePath();
}
function forestUI(){
  $('#fScore').textContent = forestScore();
  $('#fCount').textContent = students.length;
  $('#fMode').innerHTML = forestMode==='read' ? '📖 自习模式' : '🌅 早读模式';
}
$('#fMode').onclick = ()=>{ forestMode = forestMode==='read'?'self':'read'; forestState.mode=forestMode; store.set(LS.forest, forestState); forestUI(); };
$('#fStop').onclick = ()=>{ forestRunning=!forestRunning; $('#fStop').innerHTML = forestRunning? '<span>■</span>停止监听':'▶️ 继续监听'; };
$('#fSim').onclick = ()=>{
  simMode = !simMode;
  if(simMode){ simVol = 45; $('#fVol').value = 45; }
  $('#fSim').innerHTML = simMode ? '🔊 模拟中…' : '🔊 模拟测试';
  $('#fSim').classList.toggle('line', !simMode);
};
$('#fVol').oninput = e=>{ simVol = +e.target.value; };
$('#fFeed').onclick = ()=>{
  const t = forestTrees();
  Object.keys(t).forEach(k=>{ t[k].g = Math.min(300, (t[k].g||0) + 10); });
  store.set(LS.forest, forestState);
  forestFloat(10); playSfx('reward');
  showBubble($('#forestBubble'),'养料已投放，森林又茂盛啦！','cool',2000);
};
$('#fSens').onclick = ()=>{ $('#sensRange').value = settings.sens; $('#sensVal').textContent = settings.sens; $('#maskSens').classList.add('on'); };
$('#sensSave').onclick = ()=>{
  settings.sens = +$('#sensRange').value; store.set(LS.settings, settings);
  $('#maskSens').classList.remove('on'); syncSettings();
};
$('#fReset').onclick = ()=>{
  if(!confirm('确定重置整片森林吗？所有生长值将清零。')) return;
  forestState.trees = {}; forestState.score=0; store.set(LS.forest, forestState);
  layoutForest(); forestUI();
};
$('#fData').onclick = ()=>{ renderDataList(); $('#maskData').classList.add('on'); };
$('#dataClose').onclick = ()=> $('#maskData').classList.remove('on');
$('#maskSens').onclick = e=>{ if(e.target.id==='maskSens') $('#maskSens').classList.remove('on'); };
$('#maskData').onclick = e=>{ if(e.target.id==='maskData') $('#maskData').classList.remove('on'); };
function renderDataList(){
  const box = $('#dataList'); box.innerHTML='';
  const t = forestTrees();
  students.forEach(s=>{
    const tree = t[s];
    const d = document.createElement('div');
    d.style.cssText='border:1.5px solid var(--line);border-radius:11px;padding:10px;background:#fff';
    d.innerHTML =
      '<div style="font-weight:800;font-size:.88em">'+esc(shortName(s))+'</div>'+
      '<div style="font-size:.74em;color:var(--muted);margin:3px 0 6px">🌲 '+esc(tree.k)+'</div>'+
      '<div style="display:flex;align-items:center;gap:6px">'+
        '<input type="number" min="0" max="300" value="'+(tree.g||0)+'" style="width:64px;padding:4px 7px;border:1.5px solid var(--line);border-radius:7px">'+
        '<span style="font-size:.72em;color:var(--muted)">生长值</span>'+
        '<button data-a="rm" title="移除" style="margin-left:auto;width:24px;height:24px;border-radius:6px;background:var(--red-l);color:var(--red);font-weight:900">✕</button>'+
      '</div>';
    d.querySelector('input').onchange = e=>{
      tree.g = Math.max(0, Math.min(300, +e.target.value||0));
      store.set(LS.forest, forestState); forestUI();
    };
    d.querySelector('[data-a=rm]').onclick = ()=>{
      if(!confirm('移除「'+shortName(s)+'」的小树？')) return;
      delete t[s]; store.set(LS.forest, forestState);
      renderDataList(); forestUI(); layoutForest();
    };
    box.appendChild(d);
  });
}
function forestFloat(n){
  const t = forestState.trees||{};
  const keys = Object.keys(t);
  if(!keys.length) return;
  // 上限保护：连续喂食时别让浮字堆成山
  if(fFloat.length > 90) fFloat.splice(0, fFloat.length-90);
  for(let i=0;i<12;i++){
    const k = keys[Math.floor(Math.random()*keys.length)];
    if(!k) break;
    fFloat.push({ x:t[k].x+(Math.random()-.5)*30, y:t[k].y-50-Math.random()*30, text:'+'+n, color:'#16a34a', life:1.5, max:1.5 });
  }
}

/* =====================================================================
   SETTINGS
   ===================================================================== */
function renderRoster(){
  $('#rosterCount').textContent = '共 '+students.length+' 人，三个模块共享';
  const box = $('#rosterBox'); box.innerHTML='';
  students.forEach((s,i)=>{
    const el = document.createElement('span');
    el.className='rchip';
    el.innerHTML = (numOf(s)? '<span class="n">'+numOf(s)+'</span>':'') + esc(shortName(s)) + '<span class="x" title="移除">✕</span>';
    el.querySelector('.x').onclick = ()=>{
      students = students.filter(x=>x!==s);
      store.set(LS.students, students);
      renderRoster(); renderTasks(); layoutForest(); forestUI(); syncSettings();
    };
    box.appendChild(el);
  });
  $('#rosterArea').value = students.join('\n');
}
function parseNames(text){
  return String(text).split(/[\n,，\t]+/).map(s=>s.trim()).filter(Boolean);
}
$('#btnImport').onclick = ()=>{
  const list = parseNames($('#rosterArea').value);
  if(!list.length){ alert('没有解析到姓名，请检查粘贴内容。'); return; }
  if(!confirm('导入将覆盖当前 '+students.length+' 人名单，确定继续？')) return;
  students = list; store.set(LS.students, students);
  renderRoster(); renderTasks(); layoutForest(); forestUI(); syncSettings();
  playSfx('reward');
};
$('#btnAppend').onclick = ()=>{
  const list = parseNames($('#rosterArea').value).filter(s=>!students.includes(s));
  if(!list.length){ alert('没有新增姓名（可能已存在）。'); return; }
  students = students.concat(list); store.set(LS.students, students);
  renderRoster(); renderTasks(); layoutForest(); forestUI(); syncSettings();
};
$('#btnClear').onclick = ()=>{
  if(!confirm('确定清空全部学生名单？此操作不可撤销。')) return;
  students = []; store.set(LS.students, students);
  renderRoster(); renderTasks(); layoutForest(); forestUI(); syncSettings();
};
$('#btnAddOne').onclick = ()=>{
  const v = $('#rosterOne').value.trim();
  if(!v){ $('#rosterOne').focus(); return; }
  if(students.includes(v)){ alert('该姓名已存在。'); return; }
  students.push(v); store.set(LS.students, students);
  $('#rosterOne').value='';
  renderRoster(); renderTasks(); layoutForest(); forestUI(); syncSettings();
};
$('#rosterOne').addEventListener('keydown', e=>{ if(e.key==='Enter') $('#btnAddOne').click(); });
$('#swSound').onclick = ()=>{
  settings.sound = !settings.sound;
  store.set(LS.settings, settings);
  $('#swSound').classList.toggle('on', settings.sound);
  if(settings.sound) playSfx('tap');
};
$('#btnTestSound').onclick = ()=>{ const o=settings.sound; settings.sound=true; playSfx('reward'); settings.sound=o; };

/* 低延迟模式开关：切换后需要重启麦克风才生效 */
$('#swLowLat').onclick = ()=>{
  micRawMode = !micRawMode;
  try{ localStorage.setItem('ezd.lowLat', micRawMode ? '1':'0'); }catch(e){}
  $('#swLowLat').classList.toggle('on', micRawMode);
  if(mic.on){
    stopMic();
    startMic().then(ok=>{
      if(ok) App.toast('已切换采集模式，麦克风已重启', 'cool');
    });
  }else{
    App.toast('已切换采集模式，下次开启麦克风时生效', 'warm');
  }
};
$('#sTarget').oninput = e=>{ $('#vTarget').textContent = e.target.value; };
$('#sTarget').onchange = e=>{ settings.target = +e.target.value; store.set(LS.settings, settings); };
$('#sQuiet').oninput = e=>{ $('#vQuiet').textContent = e.target.value; };
$('#sQuiet').onchange = e=>{ settings.quiet = +e.target.value; store.set(LS.settings, settings); };
$('#sSens').oninput = e=>{ $('#vSens').textContent = e.target.value; };
$('#sSens').onchange = e=>{ settings.sens = +e.target.value; store.set(LS.settings, settings); };
$('#sClass').onchange = e=>{ settings.cls = e.target.value.trim()||'班级'; store.set(LS.settings, settings); renderHeader(); };
$('#sensRange').oninput = e=>{ $('#sensVal').textContent = e.target.value; };

function syncSettings(){
  $('#swSound').classList.toggle('on', !!settings.sound);
  $('#swLowLat').classList.toggle('on', micRawMode);
  $('#sTarget').value = settings.target; $('#vTarget').textContent = settings.target;
  $('#sQuiet').value = settings.quiet;   $('#vQuiet').textContent = settings.quiet;
  $('#sSens').value = settings.sens;     $('#vSens').textContent = settings.sens;
  $('#sClass').value = settings.cls || '';
  renderHeader();
}

/* =====================================================================
   MAIN LOOP
   ===================================================================== */
let lastSec = 0, lastTs = performance.now();
function resizeAll(){
  // Size each canvas backing store to its ACTUAL displayed size (× devicePixelRatio),
  // then apply a uniform transform so drawing code can keep using logical coords
  // (e.g. 1280x560). Sizing to the display box also stops the canvas' intrinsic
  // width from blowing out the surrounding grid.
  const dpr = Math.min(2, window.devicePixelRatio||1);
  [[treeCv,TREE_W,TREE_H],[skyCv,SKY_W,SKY_H],[fCv,F_W,F_H]].forEach(([c,lw,lh])=>{
    const dispW = c.clientWidth || lw;
    const dispH = dispW * (lh/lw);
    const bw = Math.max(1, Math.round(dispW*dpr));
    const bh = Math.max(1, Math.round(dispH*dpr));
    if(c.width !== bw || c.height !== bh){ c.width = bw; c.height = bh; }
    const s = bw / lw;
    c.getContext('2d').setTransform(s,0,0,s,0,0);
  });
}
window.addEventListener('resize', resizeAll);

let uiTicker = 0;
function loop(ts){
  const dt = Math.min(0.1, (ts-lastTs)/1000); lastTs = ts;
  // 桥接模式的数据由 WebSocket 直接推来，不需要轮询
  if(mic.mode !== 'bridge') readMic();

  // simulated volume for forest testing
  let vol = mic.on ? mic.level : (simMode ? simVol : 0);
  let db  = mic.on ? mic.db : (simMode ? (20*Math.log10(Math.max(1e-5, simVol/100))) : -90);

  /* ---- tree ---- */
  const tgt = settings.target;
  const curTreeOn = $('#v-tree').classList.contains('on');
  {
    $('#barFillT').style.width = vol.toFixed(1)+'%';
    $('#markT').style.left = tgt+'%';
    $('#readT').textContent = '音量 '+Math.round(vol)+' · '+ (db>-89? Math.round(db)+' dB':'-- dB') +' · 目标 '+tgt
      + (mic.on ? ' · 延迟 '+mic.latencyMs+'ms' : '');
    $('#pillT').textContent = mic.on ? '正在采集' : '麦克风已关闭';
    $('#pillT').className = 'pill ' + (mic.on?'on':'off');
    $('#micTreeTxt').textContent = mic.on ? '关闭麦克风' : '开启麦克风';
    $('#micTree').classList.toggle('live', mic.on);
    // 峰值保持线
    const pk = $('#peakT');
    if(pk){ pk.style.left = mic.on ? mic.peak.toFixed(1)+'%' : '0%'; pk.style.opacity = mic.on ? '1':'0'; }

    // sky meter mirrors the same mic
    $('#barFillS').style.width = vol.toFixed(1)+'%';
    $('#markS').style.left = settings.quiet+'%';
    $('#readS').textContent = '音量 '+Math.round(vol)+' · '+ (db>-89? Math.round(db)+' dB':'-- dB') +' · 安静线 '+settings.quiet
      + (mic.on ? ' · 延迟 '+mic.latencyMs+'ms' : '');
    $('#micSkyTxt').textContent = mic.on ? '关闭麦克风' : '开启麦克风';
    $('#micSky').classList.toggle('live', mic.on);
    const pk2 = $('#peakS');
    if(pk2){ pk2.style.left = mic.on ? mic.peak.toFixed(1)+'%' : '0%'; pk2.style.opacity = mic.on ? '1':'0'; }
  }
  const now = new Date(), sec = Math.floor(now.getTime()/1000);
  if(sec!==lastSec){
    lastSec = sec;
    // 本秒的有效读数在判定用完后清零，供下一秒重新累积
    const secValid = mic.secValid || 0;
    mic.secValid = 0;
    if(treeState.day!==todayStr()){ resetDayState(); }
    // tree growth —— 只在「已点开始早读」时累积
    // 判定用「本秒内最响的有效读数」—— 短暂达标也算数，
    // 但纯嘶吼（>90）不计入（防止靠吼叫刷分）。
    const hitVol = mic.on ? secValid : vol;
    if(treeState.running && hitVol>=tgt && hitVol<=90){
      treeState.pts++; treeState.hold++;
      if(treeState.hold%5===0) treeParticlesSpawn(4,'#ffd75e');
      if(treeState.hold%3===0) playSfx('grow');
      if(treeState.hold===60){ rainbow = 220; playSfx('reward'); showBubble($('#treeBubble'),'连续达标 1 分钟！彩虹出现啦 🌈','cool',2600); }
      if(treeState.pts===150){ playSfx('reward'); showBubble($('#treeBubble'),'太棒啦！小树开花结果了 🎉','cool',3600); }
    } else {
      if(treeState.hold>0) treeState.hold = Math.max(0, treeState.hold-2);
    }
    if(vol>90 && ts-treeLastBubble>3000){
      treeLastBubble = ts; showBubble($('#treeBubble'),'声音太吵哦，小树被吓到了！','hot',2400); playSfx('warn');
    } else if(vol<tgt-6 && vol>0 && ts-treeLastBubble>4200){
      treeLastBubble = ts; showBubble($('#treeBubble'),'偷懒哦，大声读起来！','warm',2400);
    }
    store.set(LS.tree, treeState);

    // sky —— 只在「已开始」状态下计时，按真实时间差累加
    const q = settings.quiet;
    const dt = skySession.tick();      // 真实时间差 + 写心跳
    if(skyState.running && dt > 0){
      // 用慢速平均值判定安静/喧闹 —— 一次关门声不会把整秒判成喧闹
      const skyVol = mic.on ? mic.avg : vol;
      if(skyVol<=q){
        skyMode='quiet';
        skyState.quiet += dt;
        skyState.elapsed = (skyState.elapsed||0) + dt;
        skyNoise = Math.max(0, skyNoise - 0.05*dt);
      } else if(skyVol<=q*1.9){
        skyMode='mild';
        skyNoise = Math.min(0.6, skyNoise+0.03*dt);
      } else {
        skyMode='loud';
        skyNoise = Math.min(1, skyNoise+0.06*dt);
        skyState.loss += dt;
      }
      store.set(LS.sky, skyState);
    } else if(!skyState.running){
      skyMode = 'idle';
      skyNoise = Math.max(0, skyNoise-0.02);
    }

    // forest — reads its own volume source so the slider always works
    const sens = settings.sens/100;
    const fThreshold = 100 - sens*70;
    const t2 = forestState.trees||{};
    const fVolNow = simMode ? simVol : (mic.on ? mic.level : 0);
    if(forestRunning){
      const noisy = fVolNow > fThreshold;
      if(noisy){
        forestTick = 0;
        if(ts-(forestBubbleTimer.t||0)>3600){
          forestBubbleTimer.t = ts;
          showBubble($('#forestBubble'),'太吵啦！小树被吓到了！','hot',2400); playSfx('scare');
        }
      } else {
        forestTick++;
        if(forestTick%2===0){
          const gain = forestMode==='read' ? (fVolNow>=tgt? 2 : 0) : (fVolNow<=settings.quiet? 2 : 0);
          if(gain>0){
            Object.keys(t2).forEach(k=>{ t2[k].g = Math.min(300, (t2[k].g||0)+gain); });
            forestFloat(gain);
            store.set(LS.forest, forestState);
          }
        }
      }
    }
    updateTreeStats();
    updateSkyUI();
    forestUI();
  }

  // draw active canvases (each guarded so one failure can't stall the app)
  try{ if($('#v-tree').classList.contains('on'))   drawTree(dt);   }catch(e){}
  try{ if($('#v-sky').classList.contains('on'))    drawSky(ts);   }catch(e){}
  try{ if($('#v-forest').classList.contains('on')) drawForest(dt); }catch(e){}

  requestAnimationFrame(loop);

  // ★ rAF 兜底定时器 ★
  // 浏览器会把「切到后台的标签页」的 requestAnimationFrame 冻结掉，
  // 那时画面不刷新、粒子不动，看起来就像「卡住了」。
  // 用一个低频 setInterval 顶上，保证后台时 UI 仍有基本的响应。
  if(!uiTicker){
    uiTicker = setInterval(()=>{
      if(document.hidden) return;
      const ts2 = performance.now();
      try{
        updateTreeStats(); updateSkyUI(); forestUI();
        if($('#v-tree').classList.contains('on'))   drawTree(0.016);
        if($('#v-sky').classList.contains('on'))    drawSky(ts2);
        if($('#v-forest').classList.contains('on')) drawForest(0.016);
      }catch(e){}
    }, 100);
  }
}

/* ---------------- mic buttons ---------------- */
async function toggleMic(btnId, txtId){
  if(mic.on){ stopMic(); }
  else {
    // ★ 优先尝试本地音频桥接（原生采集，延迟最低）★
    // 连不上就自动回退到浏览器内置麦克风，对用户完全透明。
    let ok = false;
    if(typeof Bridge !== 'undefined'){
      ok = await Bridge.connect();
      if(ok){
        mic.on = true;
        mic.mode = 'bridge';
        showBubble($('#treeBubble'),'已连接本地音频桥接，延迟最低！','cool',2400);
      }
    }
    if(!ok){
      ok = await startMic();
      if(!ok) return;
      showBubble($('#treeBubble'),'麦克风已开启，开始朗读吧！','cool',2200);
    }
  }
  const on = mic.on;
  ['#micTree','#micSky'].forEach(id=>{
    const b=$(id); if(!b) return;
    b.classList.toggle('live', on);
  });
  $('#micTreeTxt').textContent = on?'关闭麦克风':'开启麦克风';
  $('#micSkyTxt').textContent = on?'关闭麦克风':'开启麦克风';
  renderMicSource();
}

/** 在界面上显示当前用的是哪种采集方式 */
function renderMicSource(){
  const el = $('#micSource');
  if(!el) return;
  if(!mic.on){ el.className='src-badge off'; el.textContent='麦克风未开'; return; }
  if(mic.mode === 'bridge'){
    el.className='src-badge bridge';
    el.textContent = '⚡ 本地桥接 · 延迟 ' + (mic.latencyMs||0) + 'ms';
  }else{
    el.className='src-badge browser';
    el.textContent = '🎤 浏览器麦克风 · 延迟 ' + (mic.latencyMs||0) + 'ms';
  }
}
$('#micTree').onclick = ()=>toggleMic();
$('#micSky').onclick = ()=>toggleMic();

/* 桥接服务数据回调：把本地原生层算好的音量喂给应用 */
if(typeof Bridge !== 'undefined'){
  Bridge.onLevel = (d)=>{
    if(mic.mode !== 'bridge') return;
    applyBridgeLevel(d);
    renderMicSource();
  };
  Bridge.onStatus = (mode, text)=>{
    const el = $('#micSource');
    if(el && mode === 'browser' && mic.mode === 'bridge'){
      // 桥接断了 → 回退到浏览器麦克风
      mic.mode = 'analyser';
      mic.on = false;
    }
    renderMicSource();
    console.log('[Bridge]', text);
  };
  // 页面加载就尝试连接，点了麦克风按钮时直接可用
  setTimeout(()=>{ Bridge.connect(); }, 400);
}

/* 自习星空：开始 / 结束 按钮 */
$('#skyToggle').onclick = ()=>{
  if(skyState.running) skyStopSession();
  else skyStartSession();
};

/* 早读种树：开始 / 结束 按钮 */
$('#treeToggle').onclick = ()=>{
  if(treeState.running) treeStopSession();
  else treeStartSession();
};

/* 关闭浏览器前：把会话标记为「运行中」并记录心跳，
   下次打开时 settleOnBoot() 会据此精确结算，
   不会把「关闭浏览器的那段时间」算成学习时间。 */
window.addEventListener('beforeunload', ()=>{
  const now = Date.now();
  try{
    if(skyState.running){
      localStorage.setItem('ezd.session.sky', JSON.stringify({
        running:true, startedAt:skyState.startedAt, lastSeen:now
      }));
    }
    if(treeState.running){
      localStorage.setItem('ezd.session.tree', JSON.stringify({
        running:true, startedAt:treeState.startedAt, lastSeen:now
      }));
    }
  }catch(e){}
});

/* ---------------- boot ---------------- */
function boot(){
  resetDayState();
  syncSettings();
  renderHeader();
  renderDateChips();
  renderTasks();
  renderRoster();
  layoutForest();
  forestUI();
  initSky();
  resizeAll();
  updateTreeStats();
  updateSkyUI();
  requestAnimationFrame(loop);
}

/* ---------------- App 工具 ---------------- */
const App = {
  toast(text, kind){
    const el = $('#appToast');
    if(!el) return;
    el.className = 'appToast ' + (kind||'cool');
    el.textContent = text;
    el.classList.add('on');
    clearTimeout(App._tt);
    App._tt = setTimeout(()=>el.classList.remove('on'), 2600);
  },
  onSyncState(){ renderClassBar(); },
  /** 云端会话建立/恢复后：加载班级并进入第一个班级 */
  async onSessionSignedIn(){
    // 登录态一确认就刷新顶部状态（含管理员后台按钮显隐）
    renderCloudState();
    try{
      classes = await Cloud.loadClasses();
      let target = localStorage.getItem('ezd.lastClass');
      if(!target || !classes.some(c=>c.id===target)) target = classes[0] ? classes[0].id : null;
      if(!target){
        const c = await Cloud.createClass('');
        classes = Cloud.classes;
        await Cloud.pushStudents(c.id, students);
        await Cloud.pushStates(c.id, { settings, tree_state:treeState, sky_state:skyState, forest_state:forestState });
        target = c.id;
      }
      await switchClass(target);
      cloudReady = true;
    }catch(e){
      console.warn('[App] 会话恢复失败：', e.message);
      App.toast('加载云端数据失败：'+e.message, 'hot');
    }
    renderClassBar();
  }
};

/* ---------------- 云端状态显示（设置页） ---------------- */
function renderCloudState(){
  const el = $('#cloudState');
  const bl = $('#btnCloudLogin'), bo = $('#btnCloudLogout');
  const signedIn = !!(Cloud.user);
  if(el) el.textContent = signedIn
    ? '已登录 · ' + (Cloud.user.email || '云端账号')
    : '本地模式 · 数据只存在这台电脑';
  if(bl) bl.style.display = signedIn ? 'none' : '';
  if(bo) bo.style.display = signedIn ? '' : 'none';

  // 管理后台按钮：只有管理员邮箱登录后才出现
  const ad = $('#btnAdmin');
  const admin = signedIn && typeof isAdminEmail === 'function' && isAdminEmail(Cloud.user.email);
  if(ad) ad.style.display = admin ? '' : 'none';
}

/* ---------------- 云端启动流程 ---------------- */
async function startCloud(){
  renderClassBar();
  if(!window.supabase || !isConfigured()){
    const why = (typeof configProblem === 'function') ? configProblem() : null;
    App.toast(why ? ('未配置 Supabase：' + why) : '未配置 Supabase，当前为本地模式', 'warm');
    console.warn('[Config] Supabase 配置问题：', why || 'supabase-js 未加载');
    return;
  }
  await Cloud.init();

  // 闸门：不管登不登录，先问后台这台机器能不能进
  const passed = await checkDeviceGate();
  if(!passed) return;

  // 不再弹登录页 —— 进来先放一段进入动画，然后直接进主界面。
  // 之前登录过的话 Cloud.init() 会自动恢复会话，云端数据照常用；
  // 没登录过就是本地模式，数据只存在这台电脑，不再打扰老师。
  renderClassBar();
  if(Cloud.user){
    await App.onSessionSignedIn();
    App.toast('已连接云端 · ' + (classes.length) + ' 个班级', 'cool');
  }
  // 设备登记也不再自动弹窗 —— 设置页里有「重新登记这台机器」，需要时再点。
}

/* ============================================================
   设备信息采集 + 防查看源码
   ------------------------------------------------------------
   页面一加载就开始认机器，同时把 F12 / 右键 / Ctrl+U 这些挡掉。
   ============================================================ */
async function initDevice(){
  try{
    await Device.collect();
  }catch(e){
    console.warn('[Device] 采集失败：', e);
  }
  renderDeviceInfo();

  // 防查看源码 / 防 F12
  Device.enableLockdown({
    onAttempt: (what)=>{
      // 不弹窗骂人，只在页脚悄悄提一句 —— 弹窗反而在提醒他怎么搞
      const sig = $('.sig');
      if(sig){
        sig.dataset.tip = '（' + what + '已禁用）';
        sig.style.opacity = '.75';
      }
    },
    onBlur: ()=>{
      // 切走时给个提示，防止学生开小差
      App.toast('请回到大屏页面', 'warm');
    },
  });
}

/* ============================================================
   进入动画：替代原来的全屏登录页
   进来先放一段简短动画，然后自动淡出进主界面。
   ============================================================ */
function playIntro(){
  const intro = $('#intro');
  if(!intro) return;
  try{
    // 动画结束后把登录遮罩彻底清掉，防止残留挡住主界面
    const auth = $('#maskAuth');
    if(auth) auth.classList.remove('on');
    setTimeout(()=>{
      intro.classList.add('out');
      setTimeout(()=>{ if(intro.parentNode) intro.parentNode.removeChild(intro); }, 700);
    }, 2000);
  }catch(e){
    if(intro && intro.parentNode) intro.parentNode.removeChild(intro);
  }
}

boot();
playIntro();
startCloud();
initDevice();
/* ============================================================
   登录 / 注册 / 班级管理 交互
   ============================================================ */
function authShowMsg(t){ const el=$('#authMsg'); if(el) el.textContent = t || ''; }
function signShowMsg(t){ const el=$('#signMsg'); if(el) el.textContent = t || ''; }

/* 登录页上那两栏「登录 / 注册」切换 */
function switchAuthTab(which){
  document.querySelectorAll('.ac-tab').forEach(b=>b.classList.toggle('on', b.dataset.a===which));
  document.querySelectorAll('.ac-pane').forEach(p=>{
    p.style.display = (p.dataset.p===which) ? '' : 'none';
  });
  (which==='in' ? $('#authEmail') : $('#signEmail'))?.focus();
}

async function doAuth(kind){
  const email = kind === 'signup' ? $('#signEmail').value.trim() : $('#authEmail').value.trim();
  const pass  = kind === 'signup' ? $('#signPass').value  : $('#authPass').value;
  const msg   = kind === 'signup' ? signShowMsg : authShowMsg;
  msg('');
  if(!email || !pass){ msg('请填写邮箱和密码'); return; }
  if(pass.length < 6){ msg('密码至少 6 位'); return; }
  const btns = [$('#authSignIn'), $('#authSignUp')];
  btns.forEach(b => { if(b) b.disabled = true; });
  try{
    if(kind === 'signup'){
      const r = await Cloud.signUp(email, pass);
      if(r.needsEmailConfirm){
        signShowMsg('注册成功！请到邮箱点击验证链接后再登录。');
        $('#signPass').value = '';
        return;
      }
    } else {
      await Cloud.signIn(email, pass);
    }
    $('#maskAuth').classList.remove('on');
    store.set(LS.skipAuth, false);
    await App.onSessionSignedIn();
    renderCloudState();
    // 第一次注册 → 强制填设备登记
    if(kind === 'signup'){
      await openRegister(true);
    }else{
      App.toast('登录成功，欢迎回来！', 'cool');
      markDeviceSeen();
    }
  }catch(e){
    msg(e.message || '操作失败');
  }finally{
    btns.forEach(b => { if(b) b.disabled = false; });
  }
}

/* ============================================================
   设备登记
   ------------------------------------------------------------
   注册完账号强制走一遍：姓名、机器类型、教室、班级。
   填完写回后台，这台机器以后就是「已登记」状态。
   ============================================================ */
function renderRegDevice(){
  const box = $('#regDevice');
  if(!box) return;
  const s = Device.summary();
  const i = Device.info || {};
  const rows = [
    ['机器', (s.title||'未知') + ' · ' + s.source],
    ['指纹', '<span class="mono">'+(Device.fingerprint||'-')+'</span>'],
  ];
  if(i.mac)        rows.push(['MAC', '<span class="mono">'+esc(i.mac)+'</span>']);
  if(i.localIP)    rows.push(['内网 IP', '<span class="mono">'+esc(i.localIP)+'</span>']);
  if(i.publicIP)   rows.push(['公网 IP', '<span class="mono">'+esc(i.publicIP)+'</span>']);
  if(s.os)         rows.push(['系统', esc(s.os)]);
  if(s.cpu)        rows.push(['CPU', esc(s.cpu)]);
  if(s.memory)     rows.push(['内存', esc(s.memory)]);
  box.innerHTML = rows.map(r=>'<div><b>'+r[0]+'</b>　'+r[1]+'</div>').join('');
}

async function openRegister(force){
  if(!Cloud.online || !Cloud.user){ return; }
  // 本机已经登记过 → 直接跳过（force=true 时是用户主动点「重新登记」，照常弹）
  if(!force && localStorage.getItem('ezd.registered') === '1'){
    return;
  }
  // 云端查一下：这台机器已有登记信息也跳过
  try{
    const { data } = await Cloud.sb.from('devices')
      .select('id,display_name,classroom,class_name,device_type')
      .eq('fingerprint', Device.fingerprint).maybeSingle();
    if(data && data.display_name && !force){
      markDeviceSeen();
      return;
    }
  }catch(e){ /* 表还没建就照常弹窗 */ }

  renderRegDevice();
  $('#regMsg').textContent = '';
  $('#maskRegister').classList.add('on');
  setTimeout(()=>$('#regName')?.focus(), 260);
}

async function submitRegister(){
  const name  = $('#regName').value.trim();
  const type  = $('#regTypeVal').value;
  const room  = $('#regRoom').value.trim();
  const cls   = $('#regClass').value.trim();
  const label = $('#regLabel').value.trim();
  const msg   = $('#regMsg');

  if(!name){ msg('请填写姓名'); return; }
  if(!room){ msg('请填写教室'); return; }
  if(!cls) { msg('请填写班级'); return; }
  msg.textContent = '';

  const btn = $('#regSubmit');
  btn.disabled = true; btn.textContent = '正在登记…';
  try{
    const i = Device.info || {};
    const b = (i.browser || {});
    const { error } = await Cloud.sb.rpc('register_device', {
      p_fingerprint:  Device.fingerprint,
      p_mac:          i.mac || '',
      p_hostname:     (i.system||{}).hostname || '',
      p_device_label: label,
      p_device_type:  type,
      p_display_name: name,
      p_classroom:    room,
      p_class_name:   cls,
      p_local_ip:     i.localIP || '',
      p_public_ip:    i.publicIP || '',
      p_os_info:      ((i.system||{}).os||'') + ' ' + ((i.system||{}).osVersion||''),
      p_browser_info: (b.platform||'') + ' ' + (b.ua||'').slice(0,180),
    });
    if(error) throw new Error(error.message);
    $('#maskRegister').classList.remove('on');
    App.toast('登记完成，这台机器已记入后台', 'cool');
    markDeviceSeen();
  }catch(e){
    const em = String(e.message||'');
    // 后台还没建表 -> 先记下，别每次进页面都弹
    if(/function|does not exist|not found|schema/i.test(em)){
      try{ localStorage.setItem('ezd.registered', '1'); }catch(x){}
      $('#maskRegister').classList.remove('on');
      msg('后台还没启用设备登记，本次已跳过。到 Supabase 执行 supabase/schema_devices.sql');
    }else{
      msg('登记失败：'+e.message);
    }
  }finally{
    btn.disabled = false; btn.textContent = '完成登记，进入';
  }
}

/* 登记完成打个标记，下次进来不再弹（固定值，不依赖会变的指纹） */
function markDeviceSeen(){
  try{ localStorage.setItem('ezd.registered', '1'); }catch(e){}
}

/* ============================================================
   访问闸门
   ------------------------------------------------------------
   页面一进来先问后台一句「这台机器能进吗」。
   老师可以在后台把某台机器拉黑，被拉黑的机器打开页面就是上面那屏。
   ============================================================ */
async function checkDeviceGate(){
  if(!Cloud.sb || !Device.fingerprint) return true;
  try{
    const { data, error } = await Cloud.sb.rpc('gate_status', { p_fingerprint: Device.fingerprint });
    if(error) return true;          // 查不到就放行，别因为后台故障挡住正常上课
    const g = data || {};
    if(g.allowed === false){
      showBlocked(g);
      return false;
    }
    // 放行：记一次「来过」
    markDeviceSeen();
    try{ await Cloud.sb.rpc('touch_device', { p_fingerprint: Device.fingerprint, p_local_ip: (Device.info||{}).localIP||'', p_public_ip: (Device.info||{}).publicIP||'' }); }catch(e){}
    return true;
  }catch(e){
    return true;
  }
}

function showBlocked(g){
  const i = Device.info || {};
  const s = Device.summary();
  const why = (g.mode === 'whitelist')
    ? '现在是白名单模式，只有后台登记过的机器能进。这台机器还没被加进名单。'
    : '后台已把这台设备加入黑名单。';
  $('#blockedWhy').textContent = why;
  const rows = [
    ['机器', s.title || '未知'],
    ['指纹', '<span class="mono">'+esc(Device.fingerprint||'-')+'</span>'],
  ];
  if(i.mac) rows.push(['MAC', '<span class="mono">'+esc(i.mac)+'</span>']);
  if(i.localIP) rows.push(['内网 IP', '<span class="mono">'+esc(i.localIP)+'</span>']);
  if(i.publicIP) rows.push(['公网 IP', '<span class="mono">'+esc(i.publicIP)+'</span>']);
  if(s.os) rows.push(['系统', esc(s.os)]);
  $('#blockedInfo').innerHTML = rows.map(r=>'<div><b>'+r[0]+'</b>　'+r[1]+'</div>').join('');
  $('#maskBlocked').classList.add('on');
  $('#maskAuth').classList.remove('on');
  $('#maskHelp').classList.remove('on');
}

/* ============================================================
   设备信息 · 设置页与登录页展示
   ============================================================ */
function renderDeviceInfo(){
  const s = Device.summary();
  const box = $('#authDevice');
  if(box){
    box.innerHTML =
      '<div><b>本机</b>　'+esc(s.title||'未知')+'　·　'+esc(s.source)+'</div>' +
      (s.subtitle ? '<div>'+esc(s.subtitle)+'</div>' : '') +
      '<div><b>指纹</b>　<span class="mono">'+esc(s.fingerprint||'-')+'</span></div>';
  }
  const dev = $('#setDeviceInfo');
  if(dev){
    dev.innerHTML =
      '<div class="dev-row"><span>设备名称</span><b>'+esc(s.title||'未知')+'</b></div>' +
      '<div class="dev-row"><span>采集方式</span><b>'+esc(s.source)+'</b></div>' +
      '<div class="dev-row"><span>设备指纹</span><b class="mono">'+esc(s.fingerprint||'-')+'</b></div>' +
      (s.os ? '<div class="dev-row"><span>操作系统</span><b>'+esc(s.os)+'</b></div>' : '') +
      (s.cpu ? '<div class="dev-row"><span>处理器</span><b>'+esc(s.cpu)+'</b></div>' : '') +
      (s.memory ? '<div class="dev-row"><span>内存</span><b>'+esc(s.memory)+'</b></div>' : '') +
      (Device.info && Device.info.mac ? '<div class="dev-row"><span>MAC 地址</span><b class="mono">'+esc(Device.info.mac)+'</b></div>' : '') +
      (Device.info && Device.info.localIP ? '<div class="dev-row"><span>内网 IP</span><b class="mono">'+esc(Device.info.localIP)+'</b></div>' : '') +
      (Device.info && Device.info.publicIP ? '<div class="dev-row"><span>公网 IP</span><b class="mono">'+esc(Device.info.publicIP)+'</b></div>' : '');
  }
}

/* 后台数据导出 CSV（按当前标签导出对应内容） */
function exportDevices(){
  const tab = Admin.tab || 'device';

  // —— 班级 ——
  if(tab === 'class'){
    const o = Admin.overview || {};
    const rows = o.classes || [];
    if(!rows.length){ App.toast('还没有班级数据可以导出', 'warm'); return; }
    const head = ['班级','所属账号','学生数','任务数','任务天数','完成记录','种树分','星空值','树林分','树林棵数','最后完成'];
    const csv = [head.join(',')].concat(rows.map(r=>[
      r.name||'', r.owner_email||'', r.student_count||0, r.task_count||0,
      r.task_day_count||0, r.record_count||0, r.tree_pts||0, r.sky_quiet||0,
      r.forest_score||0, r.forest_tree_count||0, r.last_record_at||''
    ].map(v=>'"'+String(v).replace(/"/g,'""')+'"').join(','))).join('\n');
    downloadCSV(csv, '班级数据_' + todayStr() + '.csv');
    App.toast('已导出 '+rows.length+' 个班级', 'cool');
    return;
  }

  // —— 账号 ——
  if(tab === 'account'){
    const o = Admin.overview || {};
    const rows = o.accounts || [];
    if(!rows.length){ App.toast('还没有账号数据可以导出', 'warm'); return; }
    const head = ['邮箱','班级数','学生数','任务数','完成记录','设备数','拦截数','注册时间','最后在线'];
    const csv = [head.join(',')].concat(rows.map(r=>[
      r.email||'', r.class_count||0, r.student_count||0, r.task_count||0,
      r.record_count||0, r.device_count||0, r.blocked_count||0,
      r.created_at||'', r.device_last_seen||r.last_sign_in_at||''
    ].map(v=>'"'+String(v).replace(/"/g,'""')+'"').join(','))).join('\n');
    downloadCSV(csv, '账号数据_' + todayStr() + '.csv');
    App.toast('已导出 '+rows.length+' 个账号', 'cool');
    return;
  }

  // —— 设备 ——
  const rows = Admin.rows || [];
  if(!rows.length){ App.toast('还没有设备可以导出', 'warm'); return; }
  const head = ['状态','姓名','机器名','指纹','MAC','教室','班级','类型','内网IP','公网IP','最后出现'];
  const csv = [head.join(',')].concat(rows.map(r=>[
    r.status==='blocked'?'已拦截':(r.status==='allowed'?'放行':'待定'),
    r.display_name||'', r.device_label||r.hostname||'', r.fingerprint||'',
    r.mac||'', r.classroom||'', r.class_name||'', r.device_type||'',
    r.local_ip||'', r.public_ip||'', r.last_seen_at||''
  ].map(v=>'"'+String(v).replace(/"/g,'""')+'"').join(','))).join('\n');
  downloadCSV(csv, '设备清单_' + todayStr() + '.csv');
  App.toast('已导出 '+rows.length+' 条设备记录', 'cool');
}

function downloadCSV(csv, filename){
  const blob = new Blob(['\ufeff'+csv], {type:'text/csv;charset=utf-8'});
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  setTimeout(()=>URL.revokeObjectURL(a.href), 1000);
}

document.addEventListener('DOMContentLoaded', ()=>{
  const si = $('#authSignIn'), su = $('#authSignUp'), sk = $('#authSkip');
  if(si) si.onclick = ()=>doAuth('signin');
  if(su) su.onclick = ()=>doAuth('signup');
  if(sk) sk.onclick = ()=>{
    // 记住「这次不登录」→ 以后打开不再打扰，需要时可从设置里重新登录
    store.set(LS.skipAuth, true);
    $('#maskAuth').classList.remove('on');
    App.toast('已切换为本地模式 · 数据只存在这台电脑','warm');
    renderClassBar();
  };
  const gk = $('#guideOk');
  if(gk) gk.onclick = ()=>$('#guideMask').classList.remove('on');
  const cm = $('#clsMgrClose');
  if(cm) cm.onclick = ()=>$('#maskClsMgr').classList.remove('on');
  const am = $('#maskAuth');
  if(am) am.onclick = e=>{ if(e.target.id==='maskAuth' && Cloud.online===false && window.supabase && isConfigured()) {} };

  // 登录 / 注册 标签切换
  document.querySelectorAll('.ac-tab').forEach(b=>{
    b.onclick = ()=>switchAuthTab(b.dataset.a);
  });

  // 设备登记
  const rb = $('#regSubmit');
  if(rb) rb.onclick = ()=>submitRegister();
  const rl = $('#regLater');
  if(rl) rl.onclick = ()=>{ $('#maskRegister').classList.remove('on'); };
  document.querySelectorAll('#regType .seg-b').forEach(b=>{
    b.onclick = ()=>{
      document.querySelectorAll('#regType .seg-b').forEach(x=>x.classList.remove('on'));
      b.classList.add('on');
      $('#regTypeVal').value = b.dataset.v;
    };
  });

  // 设备管理后台
  const ad = $('#btnAdmin');
  if(ad) ad.onclick = ()=>Admin.open();
  if(location.hash === '#admin') setTimeout(()=>Admin.open(), 800);
  const rg = $('#btnReReg');
  if(rg) rg.onclick = ()=>openRegister(true);
  const ac2 = $('#adminClose2');
  if(ac2) ac2.onclick = ()=>Admin.close();
  const ar = $('#adminRefresh');
  if(ar) ar.onclick = ()=>Admin.refresh();
  const ae = $('#adminExport');
  if(ae) ae.onclick = ()=>exportDevices();
  const amw = $('#adminModeWhite'), amb = $('#adminModeBlack');
  if(amw) amw.onclick = ()=>Admin.setMode('whitelist');
  if(amb) amb.onclick = ()=>Admin.setMode('blacklist');

  // 后台标签切换（设备 / 班级 / 账号）
  document.querySelectorAll('#adminMask .ac-tab').forEach(b=>{
    b.onclick = async ()=>{
      Admin.switchTab(b.dataset.tab);
      await Admin.refresh();
    };
  });

  // 设置页 · 云端登录入口
  const bl = $('#btnCloudLogin'), bo = $('#btnCloudLogout');
  if(bl) bl.onclick = ()=>{
    store.set(LS.skipAuth, false);     // 允许再次弹出登录框
    showAuthMask();
  };
  if(bo) bo.onclick = async ()=>{
    try{ await Cloud.signOut(); }catch(e){}
    store.set(LS.skipAuth, false);
    renderCloudState();
    App.toast('已退出云端登录', 'warm');
  };
  renderCloudState();

  initHelp();
});

/* ============================================================
   使用教程弹窗
   ------------------------------------------------------------
   · 第一次打开自动弹一次（短、够用就够）
   · 勾了「不再自动提示」就记住，以后不打扰
   · 页头「📖 教程」按钮随时可以再打开
   ============================================================ */
const HELP_KEY = 'ezd.helpSeen';

/* 教程弹窗开着的时候，别把登录框也糊上来 —— 等教程关掉再弹 */
let _authPending = false;
function showAuthMask(force){
  const help = $('#maskHelp');
  if(!force && help && help.classList.contains('on')){
    _authPending = true;   // 教程关掉时再弹
    return;
  }
  // 强制显示时（每次进页面）先收起教程，保证登录页一定看得见
  if(force){
    if(help) help.classList.remove('on');
    _authPending = false;
  }
  $('#maskAuth').classList.add('on');
}
/* 教程要弹了 → 先把登录框收起来，等教程关完再给它 */
function hideAuthMaskForHelp(){
  const auth = $('#maskAuth');
  if(auth && auth.classList.contains('on')){
    auth.classList.remove('on');
    _authPending = true;
  }
}

function initHelp(){
  const mask = $('#maskHelp');
  if(!mask) return;

  const close = ()=>{
    mask.classList.remove('on');
    if(_authPending){ _authPending = false; showAuthMask(); }
  };
  const btnClose = $('#helpClose');
  if(btnClose) btnClose.onclick = ()=>{
    const dont = $('#helpDontShow');
    if(dont && dont.checked){
      try{ localStorage.setItem(HELP_KEY, '1'); }catch(e){}
    }
    close();
  };
  // 点遮罩空白处也能关
  mask.onclick = e=>{ if(e.target.id === 'maskHelp') close(); };

  // 页头按钮：随时重看
  const btn = $('#btnHelp');
  if(btn) btn.onclick = ()=>{
    const dont = $('#helpDontShow');
    if(dont) dont.checked = false;   // 手动打开时不预勾「不再提示」
    hideAuthMaskForHelp();           // 手动打开教程时也把登录框收起来
    mask.classList.add('on');
  };

  // 教程不再自动弹出 —— 进来就是进入动画 + 主界面。
  // 需要时点页头「📖 教程」按钮随时打开。
  try{ localStorage.setItem(HELP_KEY, '1'); }catch(e){}
}

