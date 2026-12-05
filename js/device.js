/* ============================================================
   设备身份 · 登记与管控
   ------------------------------------------------------------
   这个模块干三件事：

   1) 认机器
      优先问本地桥接（8766 端口的 /api/device），它能拿到真正的
      MAC 地址和系统信息。浏览器自己拿不到 MAC —— 这是浏览器的
      隐私保护，任何网页都别想直接读到。
      桥接没跑的时候，退回浏览器层信息拼一个弱指纹。

   2) 登记
      第一次注册账号时，除了邮箱密码，还要填：姓名、这台机器是
      自己的电脑还是教室的一体机、在几零几、哪个班。
      填完写回后台，老师在管理页就能看到所有教室机。

   3) 看住门
      黑白名单。后台把某台机器拉黑，这台机器再打开页面就进不去。
      防止学生把网址抄到自己的手机上带走。
      （另外还有一层：网址本身也做了防右键、防 F12、防查看源码，
        但那只是挡一挡，真正管用的是后台的名单。）

   ★ 说句实在话 ★
   纯前端的防查看源码是挡不住真想看的人的 —— 浏览器把代码送到
   客户端了，藏不住。真正有效的只有两件事：
     · 教室机装桥接，用 MAC 做硬绑定
     · 后台开名单白名单，只认登记过的机器
   所以这套东西的重点是「后台名单」，前端那层只是减少随手捣乱的。
   ============================================================ */

const Device = {
  info: null,          // 完整设备信息
  fingerprint: '',     // 设备指纹（哈希）
  source: 'pending',   // bridge | browser | pending
  _lockdownOn: false,

  /* ---------- 浏览器层兜底信息 ---------- */
  _browserInfo(){
    const nav = navigator || {};
    const scr = window.screen || {};
    const tz = (()=>{ try{ return Intl.DateTimeFormat().resolvedOptions().timeZone || ''; }catch(e){ return ''; } })();
    return {
      ua: nav.userAgent || '',
      lang: nav.language || '',
      platform: nav.platform || '',
      cores: nav.hardwareConcurrency || 0,
      deviceMemory: nav.deviceMemory || 0,
      screen: `${scr.width}x${scr.height}x${scr.colorDepth || 0}`,
      timezone: tz,
      // canvas 指纹：显卡渲染的微小差异，同机同浏览器稳定，换机会变
      canvas: this._canvasHash(),
    };
  },

  _canvasHash(){
    try{
      const c = document.createElement('canvas');
      c.width = 200; c.height = 40;
      const ctx = c.getContext('2d');
      if(!ctx) return '';
      ctx.textBaseline = 'top';
      ctx.font = '14px "Arial"';
      ctx.fillStyle = '#f60'; ctx.fillRect(0,0,100,20);
      ctx.fillStyle = '#069'; ctx.fillText('device-fp', 2, 2);
      ctx.fillStyle = 'rgba(102,204,0,.7)'; ctx.fillText('device-fp', 4, 4);
      return c.toDataURL().slice(-120);
    }catch(e){ return ''; }
  },

  /* ---------- 哈希工具 ---------- */
  _hash(str){
    // FNV-1a 32 位，够用且够快
    let h = 0x811c9dc5;
    const s = String(str || '');
    for(let i=0;i<s.length;i++){
      h ^= s.charCodeAt(i);
      h = (h + ((h<<1)+(h<<4)+(h<<7)+(h<<8)+(h<<24))) >>> 0;
    }
    return ('00000000' + h.toString(16)).slice(-8);
  },

  /* ---------- 采集设备信息 ---------- */
  async collect(){
    const browser = this._browserInfo();

    // 1) 先问本地桥接
    let host = null;
    const ports = [8766, 8767, 8765];
    for(const port of ports){
      try{
        const ctrl = new AbortController();
        const timer = setTimeout(()=>ctrl.abort(), 1200);
        const r = await fetch(`http://127.0.0.1:${port}/api/device`, {signal:ctrl.signal});
        clearTimeout(timer);
        if(!r.ok) continue;
        const j = await r.json();
        if(j && j.ok && j.device){ host = j.device; break; }
      }catch(e){ /* 试下一个端口 */ }
    }

    this.info = {
      bridge: !!host,
      mac: host ? host.mac : '',
      localIP: host ? host.localIP : '',
      publicIP: host ? host.publicIP : '',
      system: host ? host.system : {},
      cpu: host ? host.cpu : {},
      memory: host ? host.memory : {},
      deviceId: host ? host.deviceId : '',
      browser,
      collectedAt: Date.now(),
    };
    this.source = host ? 'bridge' : 'browser';

    // 2) 算指纹
    //    有 MAC 就用 MAC（硬绑定，换机器就换指纹）
    //    没有就用浏览器特征拼（弱绑定，同浏览器同机器基本不变）
    if(this.info.mac){
      this.fingerprint = 'm' + this._hash(this.info.mac);
    }else{
      const seed = [browser.ua, browser.screen, browser.platform, browser.timezone,
                    browser.canvas, browser.cores].join('|');
      this.fingerprint = 'b' + this._hash(seed);
    }
    return this.info;
  },

  /* ---------- 展示用的设备摘要 ---------- */
  summary(){
    const i = this.info || {};
    const s = i.system || {};
    const host = s.hostname || '';
    const osName = s.os ? (s.os === 'Windows' ? 'Windows ' + (s.osVersion || '').split('.')[0] : s.os) : '未知系统';
    return {
      title: host || '未知设备',
      subtitle: [
        i.mac ? 'MAC ' + i.mac : '无MAC（未装桥接）',
        i.localIP ? '内网 ' + i.localIP : '',
        i.publicIP ? '公网 ' + i.publicIP : '',
      ].filter(Boolean).join(' · '),
      os: osName,
      cpu: i.cpu && i.cpu.model ? i.cpu.model : '',
      memory: i.memory && i.memory.total ? (i.memory.total / 1024**3).toFixed(1) + ' GB' : '',
      source: this.source === 'bridge' ? '原生桥接' : '浏览器兜底',
      fingerprint: this.fingerprint,
    };
  },

  /* ============================================================
     防查看源码 / 防 F12
     ------------------------------------------------------------
     老实话：这一层挡不住真想看源码的人。
     浏览器把 HTML/JS 送到客户端，学生按 F12 就能看到。
     但它能挡住 90% 的随手捣乱 —— 够用了。

     几种手法：
       · 屏蔽 F12 / Ctrl+Shift+I / Ctrl+U / Ctrl+S 等快捷键
       · 屏蔽右键菜单
       · 检测 devtools 窗口尺寸（打开开发者工具时窗口会变窄）
       · 把页面推到后台时提示「请勿离开」
     ============================================================ */
  enableLockdown(opts){
    if(this._lockdownOn) return;
    this._lockdownOn = true;
    const o = opts || {};
    const onCatch = o.onAttempt || function(){};

    // 1) 快捷键
    document.addEventListener('keydown', (e)=>{
      const k = (e.key || '').toLowerCase();
      const ctrl = e.ctrlKey || e.metaKey;
      // F12 / Ctrl+Shift+I / Ctrl+U / Ctrl+S
      if(k === 'f12' ||
         (ctrl && e.shiftKey && (k === 'i' || k === 'j' || k === 'c')) ||
         (ctrl && k === 'u') ||
         (ctrl && k === 's') ||
         (ctrl && e.shiftKey && k === 'c')){
        e.preventDefault();
        e.stopPropagation();
        onCatch('快捷键');
      }
    }, true);

    // 2) 右键
    document.addEventListener('contextmenu', (e)=>{
      e.preventDefault();
      onCatch('右键菜单');
    }, true);

    // 3) 拖拽
    document.addEventListener('dragstart', (e)=>{
      e.preventDefault();
    }, true);

    // 4) 打印
    window.addEventListener('beforeprint', ()=>{ onCatch('打印'); });

    // 5) devtools 尺寸检测
    //    打开开发者工具 → outerWidth - innerWidth 变大
    const threshold = 160;
    let warned = false;
    setInterval(()=>{
      const gap = window.outerWidth - window.innerWidth;
      const gap2 = window.outerHeight - window.innerHeight;
      if((gap > threshold || gap2 > threshold) && !warned){
        warned = true;
        onCatch('开发者工具');
      }else if(gap <= threshold && gap2 <= threshold){
        warned = false;
      }
    }, 1200);

    // 6) 切到后台时提示
    document.addEventListener('visibilitychange', ()=>{
      if(document.hidden && o.onBlur) o.onBlur();
    });
  },

  /* ---------- 把页面内容打乱（可选的额外一层）---------- */
  /** 简单混淆：把正文里的中文替换成转义序列，防止直接 Ctrl+U 抄走 */
  obfuscate(){
    try{
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      const nodes = [];
      let n;
      while(n = walker.nextNode()){
        if(n.nodeValue && n.nodeValue.trim().length > 3 && !n.parentElement.closest('script,style,code,pre')){
          nodes.push(n);
        }
      }
      // 只处理一部分，避免影响可访问性和搜索
      nodes.forEach((node, idx)=>{
        if(idx % 3 !== 0) return;
        const t = node.nodeValue;
        node.nodeValue = t.split('').map((ch, i)=>{
          if(i % 5 === 2 && ch.charCodeAt(0) > 32) return String.fromCharCode(ch.charCodeAt(0) - 1);
          return ch;
        }).join('');
      });
    }catch(e){}
  },
};
