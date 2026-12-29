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

  function sync(){
    state.playing = state.open && !video.paused && !video.ended && video.readyState > 2;
    mask.classList.toggle('playing', state.playing);
    $('#evPlay').textContent = video.paused ? '▶ 播放' : '⏸ 暂停';
    $('#evTime').textContent = fmt(video.currentTime) + ' / ' + fmt(video.duration);
    $('#evProgress').value = video.duration ? Math.round(video.currentTime / video.duration * 1000) : 0;
    const pill = $('#pillT');
    if(pill && state.open) pill.textContent = state.playing ? '视频领读 · 暂停计分' : '视频已暂停';
  }

  function open(auto){
    state.open = true;
    mask.classList.add('on');
    mask.setAttribute('aria-hidden', 'false');
    document.body.classList.add('ev-open');
    if(!video.src) $('#evEmpty').style.display = 'flex';
    refreshVideos(auto);
  }

  function close(){
    video.pause();
    state.open = false;
    state.playing = false;
    mask.classList.remove('on', 'playing');
    mask.setAttribute('aria-hidden', 'true');
    document.body.classList.remove('ev-open');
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
