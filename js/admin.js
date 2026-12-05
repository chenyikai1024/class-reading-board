/* ============================================================
   设备管理后台
   ------------------------------------------------------------
   老师/管理员在这里能看到所有登记过的教室机，
   并决定谁能用、谁不能用。

   两种模式：
     · 白名单模式 —— 只有名单里的机器能打开页面（最严）
     · 黑名单模式 —— 名单里的机器被拒绝，其他人都能进（默认）

   访问方式：主站右下角签名 → 点「设备管理」进来。
   管理员身份 = 已登录且是 classes 表里的 class owner。
   ============================================================ */

const Admin = {
  rows: [],
  mode: 'blacklist',

  /* ---------- 入口 ---------- */
  async open(){
    if(!Cloud.online || !Cloud.user){
      App.toast('请先登录云端账号', 'warm');
      return;
    }
    this.mode = localStorage.getItem('ezd.gateMode') || 'blacklist';
    $('#adminMask').classList.add('on');
    await this.refresh();
  },

  close(){ $('#adminMask').classList.remove('on'); },

  /* ---------- 读设备表 ---------- */
  async refresh(){
    const box = $('#adminDeviceList');
    if(!Cloud.sb){ box.innerHTML = '<div class="empty">云端未连接</div>'; return; }
    box.innerHTML = '<div class="empty">读取中…</div>';
    try{
      const { data, error } = await Cloud.sb
        .from('devices')
        .select('*')
        .order('last_seen_at', { ascending:false, nullsFirst:false })
        .limit(300);
      if(error) throw new Error(error.message);
      this.rows = data || [];
      this.render();
    }catch(e){
      box.innerHTML = '<div class="empty">读取失败：' + esc(e.message) +
        '<br><br><span style="font-size:.85em;color:var(--muted)">' +
        '如果提示表不存在，请到 Supabase 执行 supabase/schema.sql 里的 devices 建表语句。</span></div>';
    }
  },

  render(){
    const box = $('#adminDeviceList');
    if(!this.rows.length){
      box.innerHTML = '<div class="empty">还没有设备登记。<br>' +
        '<span style="font-size:.85em;color:var(--muted)">' +
        '老师在教室机上注册账号并填写登记信息后，就会出现在这里。</span></div>';
      return;
    }
    const blocked = this.rows.filter(r=>r.status==='blocked').length;
    const allowed = this.rows.filter(r=>r.status==='allowed').length;
    const pending = this.rows.filter(r=>r.status!=='blocked' && r.status!=='allowed').length;

    let html = '<div class="adm-stats">' +
      '<div class="adm-stat"><b>'+this.rows.length+'</b><span>已登记</span></div>' +
      '<div class="adm-stat"><b>'+allowed+'</b><span>放行</span></div>' +
      '<div class="adm-stat"><b>'+blocked+'</b><span>拦截</span></div>' +
      '<div class="adm-stat"><b>'+pending+'</b><span>待定</span></div>' +
      '</div>';

    html += '<table class="adm-table"><thead><tr>' +
      '<th>状态</th><th>姓名 / 设备</th><th>教室 · 班级</th><th>网络</th><th>最近出现</th><th>操作</th>' +
      '</tr></thead><tbody>';

    this.rows.forEach(r=>{
      const st = r.status || 'pending';
      const stTxt = st==='blocked' ? '已拦截' : (st==='allowed' ? '放行' : '待定');
      const stCls = st==='blocked' ? 'bad' : (st==='allowed' ? 'ok' : 'wait');
      const when = r.last_seen_at ? timeAgo(r.last_seen_at) : '—';
      const dev = esc(r.device_label || r.hostname || '未命名设备');
      const who = r.display_name ? '<b>'+esc(r.display_name)+'</b><br>' : '';
      html += '<tr>' +
        '<td><span class="adm-st '+stCls+'">'+stTxt+'</span></td>' +
        '<td>'+who+dev+'<br><span class="adm-mono">'+esc(r.fingerprint||'')+'</span></td>' +
        '<td>'+esc(r.classroom||'—')+' · '+esc(r.class_name||'—')+'<br>' +
          '<span class="adm-mono">'+esc(r.device_type||'')+'</span></td>' +
        '<td class="adm-mono">'+esc(r.local_ip||'—')+'<br>'+esc(r.public_ip||'')+'</td>' +
        '<td>'+when+'</td>' +
        '<td class="adm-ops">' +
          '<button class="btn sm '+(st==='blocked'?'green':'red')+'" data-a="toggle" data-id="'+r.id+'">' +
            (st==='blocked'?'放行':'拦截')+'</button>' +
          '<button class="btn sm line" data-a="del" data-id="'+r.id+'">删除</button>' +
        '</td></tr>';
    });
    html += '</tbody></table>';
    box.innerHTML = html;

    // 绑定按钮
    box.querySelectorAll('[data-a=toggle]').forEach(btn=>{
      btn.onclick = ()=>this.toggle(btn.dataset.id);
    });
    box.querySelectorAll('[data-a=del]').forEach(btn=>{
      btn.onclick = ()=>this.remove(btn.dataset.del || btn.dataset.id);
    });
  },

  /* ---------- 改状态 ---------- */
  async toggle(id){
    const row = this.rows.find(r=>r.id===id);
    if(!row) return;
    const next = (row.status === 'blocked') ? 'allowed' : 'blocked';
    const { error } = await Cloud.sb.from('devices')
      .update({ status: next, updated_at: new Date().toISOString() })
      .eq('id', id);
    if(error){ App.toast('修改失败：'+error.message, 'hot'); return; }
    row.status = next;
    this.render();
    App.toast(next==='blocked' ? '已拦截这台设备' : '已放行这台设备', 'cool');
  },

  async remove(id){
    if(!confirm('确定删除这台设备的登记记录吗？\n删除后它需要重新登记。')) return;
    const { error } = await Cloud.sb.from('devices').delete().eq('id', id);
    if(error){ App.toast('删除失败：'+error.message, 'hot'); return; }
    this.rows = this.rows.filter(r=>r.id!==id);
    this.render();
    App.toast('已删除', 'cool');
  },

  /* ---------- 模式切换 ---------- */
  async setMode(mode){
    this.mode = mode;
    localStorage.setItem('ezd.gateMode', mode);
    if(Cloud.sb){
      // 把模式写进 classes.settings，别的设备也能读到
      try{
        const cid = Cloud.currentClassId;
        if(cid){
          const { data } = await Cloud.sb.from('class_states')
            .select('settings').eq('class_id', cid).maybeSingle();
          const st = (data && data.settings) || {};
          st.gateMode = mode;
          await Cloud.sb.from('class_states')
            .upsert({ class_id: cid, settings: st, updated_at: new Date().toISOString() });
        }
      }catch(e){}
    }
    this.renderMode();
    App.toast(mode==='whitelist' ? '已切到白名单模式：只放行名单内的机器' : '已切到黑名单模式', 'cool');
  },

  renderMode(){
    const w = $('#adminModeWhite'), b = $('#adminModeBlack');
    if(w) w.classList.toggle('on', this.mode==='whitelist');
    if(b) b.classList.toggle('on', this.mode==='blacklist');
    const tip = $('#adminModeTip');
    if(tip){
      tip.textContent = this.mode==='whitelist'
        ? '白名单模式：只有下面标记为「放行」的设备能打开这个网站。别人把网址复制到自己电脑上，会被挡在门外。'
        : '黑名单模式：下面标记为「拦截」的设备会被拒绝，其他设备都能正常进入。';
    }
  },
};

/* 相对时间：后台列表用 */
function timeAgo(iso){
  if(!iso) return '';
  try{
    const d = new Date(iso).getTime();
    if(!d) return '';
    const s = Math.floor((Date.now()-d)/1000);
    if(s < 60) return '刚刚';
    if(s < 3600) return Math.floor(s/60)+' 分钟前';
    if(s < 86400) return Math.floor(s/3600)+' 小时前';
    if(s < 86400*7) return Math.floor(s/86400)+' 天前';
    return new Date(iso).toLocaleDateString('zh-CN');
  }catch(e){ return ''; }
}
