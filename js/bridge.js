/* ============================================================
   本地音频桥接客户端
   ------------------------------------------------------------
   作用：优先连接本机运行的 bridge（ws://127.0.0.1:8765），
        由本地原生层采集并算好 dB，网页只负责画图 → 延迟最低。

   连不上时自动回退到浏览器内置麦克风（AudioWorklet 方案），
   对用户完全透明 —— 页面右上角会显示当前用的是哪种采集方式。

   ★ 关于 https 页面连 ws://localhost ★
   线上大屏在 Netlify 上（https），浏览器默认会拦 https → ws:// 的
   混合内容连接。Chrome / Edge 从 89 开始，对 localhost / 127.0.0.1
   这类回环地址放宽了判定，通常能直接连上；但如果被拦，
   会退回到浏览器麦克风（照常能用，只是延迟略高）。

   想强制走桥接又不被拦，可以用下面两种办法之一：
     1) 在浏览器里对 chenyikai1024.github.io 允许「不安全内容」
     2) 用本地兜底地址 http://127.0.0.1:8766/index.html 打开
   ============================================================ */

const Bridge = {
  ws: null,
  connected: false,
  trying: false,
  hello: null,
  last: null,
  onLevel: null,       // (data) => void
  onStatus: null,      // (mode, info) => void

  /** 默认尝试的端口 */
  ports: [8765, 8766, 8767],

  /** 尝试连接的主机名（回环地址混用，部分浏览器只认其中一种）*/
  hosts: ['127.0.0.1', 'localhost'],

  /** 连接本地桥接服务 */
  async connect(){
    if(this.connected || this.trying) return this.connected;
    this.trying = true;
    try{
      for(const port of this.ports){
        for(const host of this.hosts){
          const ok = await this._tryPort(host, port);
          if(ok){ this.trying = false; return true; }
        }
      }
      this.trying = false;
      this._status('browser', '本地桥接未运行 → 使用浏览器麦克风');
      return false;
    }catch(e){
      this.trying = false;
      this._status('browser', '本地桥接未运行 → 使用浏览器麦克风');
      return false;
    }
  },

  _tryPort(host, port){
    return new Promise((resolve)=>{
      let ws;
      let settled = false;
      const done = (v)=>{ if(!settled){ settled = true; resolve(v); } };
      // 1.2 秒内没连上就放弃这个地址
      const timer = setTimeout(()=>{ try{ ws && ws.close(); }catch(e){} done(false); }, 1200);

      try{
        ws = new WebSocket(`ws://${host}:${port}`);
      }catch(e){
        clearTimeout(timer); done(false); return;
      }

      ws.onopen = ()=>{
        clearTimeout(timer);
        this.ws = ws;
        this.connected = true;
        this._status('bridge', '已连接本地音频桥接');
        done(true);
      };
      // 失败尝试的连接不要影响后续尝试
      ws.onerror = ()=>{
        clearTimeout(timer);
        try{ ws.close(); }catch(e){}
        done(false);
      };
      ws.onmessage = (ev)=>{
        let d;
        try{ d = JSON.parse(ev.data); }catch(e){ return; }
        if(d.type === 'hello'){
          this.hello = d;
          this._status('bridge',
            '本地桥接 · ' + (d.device || '默认设备') + ' · 延迟 ' + (d.latencyMs||0) + 'ms');
        }else if(d.type === 'level'){
          this.last = d;
          this.onLevel && this.onLevel(d);
        }
      };
      ws.onclose = ()=>{
        // 只有关掉「当前这次连接」才切回浏览器模式。
        // 否则之前的失败尝试的 close 事件会误伤已经建立好的连接。
        if(this.ws === ws){
          this.ws = null;
          this.connected = false;
          this._status('browser', '本地桥接已断开 → 切回浏览器麦克风');
        }
        clearTimeout(timer);
        done(this.connected);
      };
    });
  },

  /* ============================================================
     数据持久化 —— 把网页数据存到桥接的本地文件
     桥接在 8766 端口提供 /api/data（GET 读 / POST 写）。
     网页在 Netlify(https) 上时要访问 http://127.0.0.1，属跨源，
     桥接已经开了 CORS，浏览器放行。
     ============================================================ */
  dataPorts: [8766, 8765],
  dataHosts: ['127.0.0.1', 'localhost'],

  async _apiBase(){
    // 优先用之前 WS 连上的那个地址对应的 HTTP 端口，没有就扫一遍
    for(const host of this.dataHosts){
      for(const port of this.dataPorts){
        try{
          const r = await fetch(`http://${host}:${port}/api/health`, { signal: AbortSignal.timeout ? AbortSignal.timeout(700) : undefined });
          if(r.ok) return `http://${host}:${port}`;
        }catch(e){}
      }
    }
    return null;
  },

  /** 从桥接读整包数据；没桥接返回 null */
  async loadData(){
    const base = await this._apiBase();
    if(!base) return null;
    try{
      const r = await fetch(base + '/api/data', { cache:'no-store' });
      const j = await r.json();
      return (j && j.ok && j.data) ? j.data : null;
    }catch(e){ return null; }
  },

  /** 把整包数据写到桥接；返回是否成功 */
  async saveData(obj){
    const base = await this._apiBase();
    if(!base) return false;
    try{
      const r = await fetch(base + '/api/data', {
        method:'POST',
        headers:{ 'Content-Type':'application/json' },
        body: JSON.stringify(obj)
      });
      const j = await r.json();
      return !!(j && j.ok);
    }catch(e){ return false; }
  },

  /** 断开 */
  disconnect(){
    try{ this.ws && this.ws.close(); }catch(e){}
    this.ws = null;
    this.connected = false;
  },

  /** 发指令（比如重置秒累计） */
  send(obj){
    if(this.connected && this.ws){
      try{ this.ws.send(JSON.stringify(obj)); }catch(e){}
    }
  },

  _status(mode, text){
    this.mode = mode;
    this.statusText = text;
    this.onStatus && this.onStatus(mode, text);
  }
};

/**
 * 把桥接的数据喂给应用的音量状态机。
 * 用的是和浏览器 AudioWorklet 完全相同的处理逻辑，
 * 所以两种模式的数值表现一致，切换时无感。
 */
function applyBridgeLevel(d){
  if(!d) return;
  // 桥接已经算好 level/avg/peak/secValid，这里直接采用，
  // 但仍走一遍和浏览器模式相同的语义（保证 secValid 的清零时机一致）。
  mic.db = d.db;
  mic.raw = d.raw != null ? d.raw : d.level;
  mic.level = d.level;
  mic.avg = d.avg;
  mic.peak = d.peak;
  if(d.secValid != null) mic.secValid = d.secValid;
  mic.latencyMs = d.latencyMs != null ? d.latencyMs : mic.latencyMs;

  // ★ 实时达标反馈（与浏览器模式一致）★
  const tgt = settings.target;
  const hit = (mic.raw >= tgt && mic.raw <= 90);
  if(hit && !mic.lastHit && treeState.running){
    treeParticlesSpawn(3, '#ffd75e');
    mic.lastHit = 1;
  }else if(!hit){
    mic.lastHit = 0;
  }
}
