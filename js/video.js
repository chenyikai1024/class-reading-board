/* 英语早读本地 MP4：播放时暂停小树计分，结束后自动回到早读种树。
   支持桥接 videos 文件夹、本机 MP4 选择，以及 ?englishVideo=1 自动唤起。 */
(() => {
  const $ = s => document.querySelector(s);
  const mask = $('#englishVideoMask');
  const video = $('#englishVideo');
  if(!mask || !video) return;

  const state = window.EnglishVideo = { playing: false, open: false, source: '', objectUrl: '', videos: [] };
  const toast = (t, k) => { if(window.App && App.toast) App.toast(t, k || 'cool'); };
  const fmt = s => { s = Math.max(0, Math.floor(s || 0)); return String(Math.floor(s/60)).padStart(2,'0') + ':' + String(s%60).padStart(2,'0'); };
  const videoPlaying = () => !!(window.EnglishVideo && EnglishVideo.playing);

  function pauseOn(){ return !!(typeof settings !== 'undefined' && settings.pauseVideoScore); }
  function sync(){
    state.playing = state.open && !video.paused && !video.ended && video.readyState > 2;
    mask.classList.toggle('playing', state.playing);
    $('#evPlay').textContent = video.paused ? '▶ 播放' : '⏸ 暂停';
    $('#evTime').textContent = fmt(video.currentTime) + ' / ' + fmt(video.duration);
    $('#evProgress').value = video.duration ? Math.round(video.currentTime / video.duration * 1000) : 0;
    const paused = state.playing && pauseOn();
    const sc = document.querySelector('.ev-score');
    if(sc) sc.textContent = pauseOn() ? '领读视频播放期间，小树暂停计分' : '领读视频播放期间，小树照常计分';
    const pill = $('#pillT');
    if(pill && state.open) pill.textContent = state.playing
      ? (paused ? '视频领读 · 暂停计分' : '视频领读 · 照常计分')
      : '视频已暂停';
  }
  state.sync = sync;

  /* ---------- 网页内可拖动 / 可调大小的小窗 ---------- */
  const POS_KEY = 'evWinRect';
  const clamp = (v, lo, hi) => Math.min(Math.max(v, lo), hi);
  function saveRect(){
    try{
      const r = mask.getBoundingClientRect();
      localStorage.setItem(POS_KEY, JSON.stringify({ x:Math.round(r.left), y:Math.round(r.top), w:Math.round(r.width), h:Math.round(r.height) }));
    }catch(e){}
  }
  function placeWindow(){
    let s = null;
    try{ s = JSON.parse(localStorage.getItem(POS_KEY) || 'null'); }catch(e){}
    const w = clamp((s && s.w) || 760, 320, innerWidth - 24);
    const h = clamp((s && s.h) || 470, 220, innerHeight - 80);
    const x = s ? clamp(s.x, 0, Math.max(0, innerWidth - 120)) : Math.max(16, Math.round((innerWidth - 250 - w) / 2));
    const y = s ? clamp(s.y, 0, Math.max(0, innerHeight - 52)) : Math.max(70, Math.round((innerHeight - h) / 2));
    mask.style.width = w + 'px';
    mask.style.height = h + 'px';
    mask.style.left = x + 'px';
    mask.style.top = y + 'px';
  }
  function bindDrag(handle, mode){
    if(!handle) return;
    let d = null;
    handle.addEventListener('pointerdown', e => {
      if(e.target.closest && e.target.closest('button')) return;
      const r = mask.getBoundingClientRect();
      d = { mode, x:e.clientX, y:e.clientY, left:r.left, top:r.top, w:r.width, h:r.height, id:e.pointerId };
      handle.setPointerCapture(e.pointerId);
      mask.classList.add(mode === 'move' ? 'dragging' : 'resizing');
    });
    handle.addEventListener('pointermove', e => {
      if(!d || e.pointerId !== d.id) return;
      const dx = e.clientX - d.x, dy = e.clientY - d.y;
      if(d.mode === 'move'){
        mask.style.left = clamp(d.left + dx, 0, Math.max(0, innerWidth - 120)) + 'px';
        mask.style.top = clamp(d.top + dy, 0, Math.max(0, innerHeight - 52)) + 'px';
      }else{
        mask.style.width = clamp(d.w + dx, 320, innerWidth - d.left - 8) + 'px';
        mask.style.height = clamp(d.h + dy, 220, innerHeight - d.top - 8) + 'px';
      }
    });
    const end = () => {
      if(!d) return;
      d = null;
      mask.classList.remove('dragging', 'resizing');
      saveRect();
    };
    handle.addEventListener('pointerup', end);
    handle.addEventListener('pointercancel', end);
  }
  bindDrag($('#evDrag'), 'move');
  bindDrag($('#evResize'), 'resize');
  addEventListener('resize', () => {
    if(!state.open) return;
    const r = mask.getBoundingClientRect();
    mask.style.left = clamp(r.left, 0, Math.max(0, innerWidth - 120)) + 'px';
    mask.style.top = clamp(r.top, 0, Math.max(0, innerHeight - 52)) + 'px';
    mask.style.width = Math.min(r.width, innerWidth - 16) + 'px';
    mask.style.height = Math.min(r.height, innerHeight - 60) + 'px';
  });

  function open(auto){
    state.open = true;
    mask.classList.remove('mini');
    placeWindow();
    mask.classList.add('on');
    mask.setAttribute('aria-hidden', 'false');
    if(!video.src) $('#evEmpty').style.display = 'flex';
    refreshVideos(auto);
  }

  function close(){
    video.pause();
    state.open = false;
    state.playing = false;
    mask.classList.remove('on', 'playing', 'mini');
    mask.setAttribute('aria-hidden', 'true');
    if(document.fullscreenElement) document.exitFullscreen().catch(() => {});
    toast('已返回早读种树，成长计分已恢复', 'cool');
  }

  function setSource(url, name, autoplay){
    if(state.objectUrl){ URL.revokeObjectURL(state.objectUrl); state.objectUrl = ''; }
    video.src = url;
    if(url.indexOf('blob:') === 0) state.objectUrl = url;
    state.source = url;
    $('#evName').textContent = name || '英语早读视频';
    $('#evEmpty').style.display = 'none';
    video.load();
    if(autoplay){
      video.play().catch(() => toast('视频已准备好，请点「播放」开始（浏览器需要老师确认一次）', 'warm'));
    }
  }

  async function refreshVideos(autoplay){
    const select = $('#evSelect');
    try{
      if(typeof Bridge === 'undefined' || !Bridge._apiBase) throw new Error('no bridge');
      const base = await Bridge._apiBase();
      if(!base) throw new Error('no bridge');
      const r = await fetch(base + '/api/videos', { cache:'no-store' });
      const j = await r.json();
      state.videos = (j.videos || []).map(v => ({ name:v.name, url: base + v.url.split('/').map(encodeURIComponent).join('/') }));
      select.innerHTML = '';
      state.videos.forEach((v, i) => {
        const o = document.createElement('option'); o.value = i; o.textContent = v.name; select.appendChild(o);
      });
      select.hidden = !state.videos.length;
      select.onchange = () => { const v = state.videos[Number(select.value)]; if(v) setSource(v.url, v.name, false); };
      $('#evHint').textContent = state.videos.length
        ? '发现 ' + state.videos.length + ' 个视频。选择后可播放，也可换本机其他 MP4。'
        : '桥接 videos 文件夹暂无 MP4，也可以直接选择本机视频。';
      if(autoplay && state.videos.length && !video.src){
        select.value = '0';
        setSource(state.videos[0].url, state.videos[0].name, true);
      }
    }catch(e){
      state.videos = [];
      select.hidden = true;
      $('#evHint').textContent = '未连接桥接：点「选择本机 MP4」即可播放，视频不会上传。';
      if(autoplay) toast('请点「选择本机 MP4」准备英语早读视频', 'warm');
    }
  }

  $('#btnEnglishVideo').onclick = () => open(false);
  $('#evClose').onclick = close;
  $('#evMini').onclick = () => {
    const mini = mask.classList.toggle('mini');
    $('#evMini').textContent = mini ? '▢' : '—';
    $('#evMini').title = mini ? '展开窗口' : '最小化';
    if(!mini) placeWindow();
  };
  $('#evChoose').onclick = () => $('#englishVideoFile').click();
  $('#evRefresh').onclick = () => refreshVideos(false);
  $('#englishVideoFile').onchange = e => {
    const f = e.target.files && e.target.files[0];
    if(!f) return;
    setSource(URL.createObjectURL(f), f.name, true);
    e.target.value = '';
  };
  $('#evPlay').onclick = () => {
    if(!video.src){ $('#englishVideoFile').click(); return; }
    if(video.paused) video.play().catch(() => toast('视频无法播放，请确认是有效的 MP4 文件', 'hot'));
    else video.pause();
  };
  $('#evMute').onclick = () => { video.muted = !video.muted; $('#evMute').textContent = video.muted ? '🔇 已静音' : '🔊 声音'; };
  $('#evFullscreen').onclick = () => {
    if(document.fullscreenElement) document.exitFullscreen().catch(() => {});
    else mask.requestFullscreen().catch(() => toast('当前浏览器不允许全屏，可按 F11', 'warm'));
  };
  $('#evProgress').oninput = e => { if(video.duration) video.currentTime = video.duration * Number(e.target.value) / 1000; };
  ['play','pause','ended','timeupdate','loadedmetadata','waiting','canplay'].forEach(ev => video.addEventListener(ev, sync));
  video.addEventListener('ended', () => { state.playing = false; toast('英语领读结束，可以开始学生跟读啦', 'cool'); setTimeout(close, 1200); });
  video.addEventListener('error', () => toast('视频读取失败，请使用常见的 H.264 编码 MP4', 'hot'));
  document.addEventListener('keydown', e => {
    if(!state.open) return;
    if(e.code === 'Escape') close();
    if(e.code === 'Space' && e.target.tagName !== 'SELECT'){ e.preventDefault(); $('#evPlay').click(); }
  });

  const params = new URLSearchParams(location.search);
  if(params.get('englishVideo') === '1' || params.get('mode') === 'english-video'){
    setTimeout(() => open(true), 2300);
  }
})();
