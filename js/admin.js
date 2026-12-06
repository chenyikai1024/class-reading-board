/* ============================================================
   管理后台
   ------------------------------------------------------------
   老师/管理员在这里能看到三样东西：
     · 设备   —— 登记过的教室机，决定谁能进、谁不能进
     · 班级   —— 每个班的名单、任务完成量、成长数据
     · 账号   —— 每个注册账号名下有什么、最后在线时间

   两种访问控制模式：
     · 白名单模式 —— 只有名单里的机器能打开页面（最严）
     · 黑名单模式 —— 名单里的机器被拒绝，其他人都能进（默认）

   访问方式：主站右下角签名 → 点「设备管理」进来。
   班级 / 账号数据需要管理员身份（admins 表里的邮箱）。
   ============================================================ */

const Admin = {
  rows: [],            // 设备列表
  mode: 'blacklist',
  tab: 'device',       // device | class | account
  overview: null,      // { classes:[], accounts:[], totals:{} }

  /* ---------- 入口 ---------- */
  async open(){
    if(!Cloud.online || !Cloud.user){
      App.toast('请先登录云端账号', 'warm');
      return;
    }
    this.mode = localStorage.getItem('ezd.gateMode') || 'blacklist';
    $('#adminMask').classList.add('on');
    this.switchTab(this.tab);
    this.renderMode();
    await this.refresh();
    // 从全局配置读一次当前模式（多设备一致）
    if(Cloud.sb){
      try{
        const { data } = await Cloud.sb.from('site_config')
          .select('value').eq('key','gate_mode').maybeSingle();
        if(data && data.value){
          this.mode = data.value;
          localStorage.setItem('ezd.gateMode', this.mode);
          this.renderMode();
        }
      }catch(e){}
    }
  },

  close(){ $('#adminMask').classList.remove('on'); },

  /* ---------- 标签切换 ---------- */
  switchTab(tab){
    this.tab = tab || 'device';
    document.querySelectorAll('#adminMask .ac-tab').forEach(b=>{
      b.classList.toggle('on', b.dataset.tab === this.tab);
    });
    document.querySelectorAll('#adminMask [data-panel]').forEach(p=>{
      p.hidden = (p.dataset.panel !== this.tab);
    });
  },

  /* ---------- 刷新当前标签 ---------- */
  async refresh(){
    if(this.tab === 'device')      await this.refreshDevices();
    else if(this.tab === 'class')  await this.refreshOverview();
    else                           await this.refreshOverview();
  },

  /* ---------- 读设备表 ---------- */
  async refreshDevices(){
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
        '如果提示表不存在，请到 Supabase 执行 supabase/schema_devices.sql 里的 devices 建表语句。</span></div>';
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

    html += '<div class="adm-scroll"><table class="adm-table"><thead><tr>' +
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
    html += '</tbody></table></div>';
    box.innerHTML = html;

    // 绑定按钮
    box.querySelectorAll('[data-a=toggle]').forEach(btn=>{
      btn.onclick = ()=>this.toggle(btn.dataset.id);
    });
    box.querySelectorAll('[data-a=del]').forEach(btn=>{
      btn.onclick = ()=>this.remove(btn.dataset.del || btn.dataset.id);
    });
  },

  /* ============================================================
     班级 / 账号总览
     调 admin_overview() 一次拿全部数据，函数在 SQL 侧算好，
     前端只负责渲染 —— 班级多的时候也不会慢。
     ============================================================ */
  async refreshOverview(){
    const clsBox = $('#adminClassList');
    const accBox = $('#adminAccountList');
    const busy = this.tab === 'class' ? clsBox : accBox;
    busy.innerHTML = '<div class="empty">读取中…</div>';

    if(!Cloud.sb){ busy.innerHTML = '<div class="empty">云端未连接</div>'; return; }

    let data = null, error = null;
    try{
      const r = await Cloud.sb.rpc('admin_overview');
      data = r.data; error = r.error;
    }catch(e){ error = e; }

    if(error){
      // 兜底汇总要用到设备数，先确保设备表读到了
      if(!this.rows.length){
        try{
          const d = await Cloud.sb.from('devices').select('*').limit(300);
          if(!d.error) this.rows = d.data || [];
        }catch(e){}
      }

      // 后台函数没装或者当前账号不是管理员 —— 退回「只看我自己的班级」模式，
      // 这样老师至少能看见自己班的明细，不至于整个页面空白。
      const fallback = await this.overviewFallback();
      if(fallback){
        this.overview = fallback;
        this.renderOverview();
        const tip = '<div class="adm-note">当前显示的是<b>你自己名下</b>的班级数据。' +
          '想看全部班级和账号，请在 Supabase 执行 supabase/schema_admin.sql，' +
          '并把你加进管理员：<code>insert into public.admins(email) values (\'你的邮箱\')</code></div>';
        clsBox.insertAdjacentHTML('afterbegin', tip);
        accBox.insertAdjacentHTML('afterbegin', tip);
        return;
      }
      const msg = error.message || String(error);
      const html = '<div class="empty">读取失败：' + esc(msg) +
        '<br><br><span style="font-size:.85em;color:var(--muted)">' +
        (/只有管理员/.test(msg)
          ? '当前账号不是管理员。请在 Supabase 执行：<br><code>insert into public.admins(email) values (\'你的邮箱\')</code>'
          : '如果提示函数不存在，请到 Supabase 执行 supabase/schema_admin.sql。') +
        '</span></div>';
      clsBox.innerHTML = html;
      accBox.innerHTML = html;
      return;
    }

    this.overview = data || { classes:[], accounts:[], totals:{} };
    this.renderOverview();
  },

  /* ============================================================
     兜底汇总：不依赖 admin_overview() 函数，直接查表自己算。
     RLS 限制下老师只能看到自己名下的班级 —— 这也正是兜底方案的范围。
     ============================================================ */
  async overviewFallback(){
    try{
      const [clsRes, stuRes, tskRes] = await Promise.all([
        Cloud.sb.from('classes').select('id,name,created_at,owner_id').limit(300),
        Cloud.sb.from('students').select('id,class_id,name').limit(5000),
        Cloud.sb.from('tasks').select('id,class_id,task_date,name,task_type,created_at').limit(3000),
      ]);
      if(clsRes.error || stuRes.error || tskRes.error) return null;
      const classes = clsRes.data || [];
      const students = stuRes.data || [];
      const tasks = tskRes.data || [];

      // 完成记录按班级取
      const recByClass = {};
      let recordTotal = 0;
      for(const t of tasks){
        const r = await Cloud.sb.from('task_records')
          .select('id,task_id,student_id,completed_at')
          .eq('task_id', t.id).limit(2000);
        if(r.error) continue;
        const n = (r.data || []).length;
        recByClass[t.class_id] = (recByClass[t.class_id] || 0) + n;
        recordTotal += n;
      }

      const stuByClass = {};
      students.forEach(s=>{ stuByClass[s.class_id] = (stuByClass[s.class_id]||0)+1; });

      const taskByClass = {};
      const taskDayByClass = {};
      const lastTaskByClass = {};
      const lastRecByClass = {};
      tasks.forEach(t=>{
        taskByClass[t.class_id] = (taskByClass[t.class_id]||0)+1;
        const d = t.task_date || '';
        taskDayByClass[t.class_id] = taskDayByClass[t.class_id] || {};
        if(d) taskDayByClass[t.class_id][d] = 1;
        if(t.created_at > (lastTaskByClass[t.class_id]||'')) lastTaskByClass[t.class_id] = t.created_at;
      });

      // 各班成长状态
      const stateMap = {};
      for(const c of classes){
        const s = await Cloud.sb.from('class_states').select('*').eq('class_id', c.id).maybeSingle();
        if(!s.error && s.data) stateMap[c.id] = s.data;
      }

      const clsRows = classes.map(c=>{
        const st = stateMap[c.id] || {};
        const tree = st.tree_state || {}, sky = st.sky_state || {}, forest = st.forest_state || {};
        const days = Object.keys(taskDayByClass[c.id] || {}).length;
        const done = recByClass[c.id] || 0;
        const poss = (taskByClass[c.id]||0) * (stuByClass[c.id]||0);
        return {
          id: c.id, name: c.name, created_at: c.created_at,
          owner_email: (Cloud.user && Cloud.user.email) || '',
          owner_id: c.owner_id,
          student_count: stuByClass[c.id] || 0,
          task_count: taskByClass[c.id] || 0,
          task_day_count: days,
          record_count: done,
          last_record_at: '',
          last_task_at: lastTaskByClass[c.id] || '',
          tree_pts: tree.pts || 0,
          sky_quiet: sky.quiet || 0,
          forest_score: forest.score || 0,
          forest_tree_count: Object.keys(forest.trees || {}).length,
          state_updated_at: st.updated_at || c.created_at,
          _rate: poss ? Math.round(done/poss*100) : 0
        };
      });

      // 账号：兜底模式下只能看到自己
      const accRows = [];
      if(Cloud.user){
        const mine = clsRows.filter(c=>c.owner_id === Cloud.user.id);
        const total = mine.reduce((a,c)=>({
          student_count: a.student_count + c.student_count,
          task_count: a.task_count + c.task_count,
          record_count: a.record_count + c.record_count,
        }), {student_count:0, task_count:0, record_count:0});
        accRows.push({
          user_id: Cloud.user.id,
          email: Cloud.user.email,
          created_at: '',
          last_sign_in_at: '',
          class_count: mine.length,
          student_count: total.student_count,
          task_count: total.task_count,
          record_count: total.record_count,
          device_count: this.rows.length,
          blocked_count: this.rows.filter(r=>r.status==='blocked').length,
          device_last_seen: this.rows.length
            ? this.rows.map(r=>r.last_seen_at).filter(Boolean).sort().pop() : ''
        });
      }

      return {
        classes: clsRows,
        accounts: accRows,
        totals: {
          class_count: classes.length,
          student_count: students.length,
          task_count: tasks.length,
          record_count: recordTotal,
          account_count: accRows.length
        }
      };
    }catch(e){
      console.warn('[Admin] 兜底汇总失败：', e);
      return null;
    }
  },

  renderOverview(){
    const o = this.overview || { classes:[], accounts:[], totals:{} };
    const t = o.totals || {};
    const cls = o.classes || [];
    const acc = o.accounts || [];

    // ---------- 汇总条 ----------
    const totals = '<div class="adm-stats">' +
      '<div class="adm-stat"><b>'+(t.class_count||0)+'</b><span>班级</span></div>' +
      '<div class="adm-stat"><b>'+(t.student_count||0)+'</b><span>学生</span></div>' +
      '<div class="adm-stat"><b>'+(t.task_count||0)+'</b><span>任务</span></div>' +
      '<div class="adm-stat"><b>'+(t.record_count||0)+'</b><span>完成记录</span></div>' +
      '<div class="adm-stat"><b>'+(t.account_count||0)+'</b><span>账号</span></div>' +
      '</div>';

    // ---------- 班级表 ----------
    let ch = totals;
    if(!cls.length){
      ch += '<div class="empty">还没有班级。<br><span style="font-size:.85em;color:var(--muted)">' +
            '老师在主站新建班级后，这里会出现明细。</span></div>';
    }else{
      ch += '<div class="adm-scroll"><table class="adm-table"><thead><tr>' +
        '<th>班级</th><th>所属账号</th><th>人数</th><th>任务</th><th>完成</th>' +
        '<th>种树</th><th>星空</th><th>树林</th><th>最后活动</th>' +
        '</tr></thead><tbody>';
      cls.forEach(c=>{
        const done = c.record_count||0;
        const poss = (c.task_count||0) * (c.student_count||0);
        const rate = poss ? Math.round(done/poss*100) : 0;
        ch += '<tr>' +
          '<td><b>'+esc(c.name||'未命名')+'</b><br>' +
            '<span class="adm-mono">'+esc(c.created_at ? c.created_at.slice(0,10) : '')+'</span></td>' +
          '<td class="adm-mono">'+esc(c.owner_email||'—')+'</td>' +
          '<td>'+(c.student_count||0)+'</td>' +
          '<td>'+(c.task_count||0)+'<br><span class="adm-mono">'+(c.task_day_count||0)+' 天</span></td>' +
          '<td>'+done+'<br><span class="adm-mono">完成率 '+rate+'%</span></td>' +
          '<td>'+num(c.tree_pts)+' 分</td>' +
          '<td>'+num(c.sky_quiet)+'</td>' +
          '<td>'+num(c.forest_score)+' 分<br><span class="adm-mono">'+(c.forest_tree_count||0)+' 棵树</span></td>' +
          '<td>'+(c.last_record_at ? timeAgo(c.last_record_at)
                : (c.last_task_at ? timeAgo(c.last_task_at) : '—'))+'</td>' +
        '</tr>';
      });
      ch += '</tbody></table></div>';
    }
    $('#adminClassList').innerHTML = ch;

    // ---------- 账号表 ----------
    let ah = totals;
    if(!acc.length){
      ah += '<div class="empty">还没有账号。</div>';
    }else{
      ah += '<div class="adm-scroll"><table class="adm-table"><thead><tr>' +
        '<th>账号</th><th>班级</th><th>学生</th><th>任务</th><th>完成</th>' +
        '<th>设备</th><th>拦截</th><th>注册时间</th><th>最后在线</th>' +
        '</tr></thead><tbody>';
      acc.forEach(a=>{
        ah += '<tr>' +
          '<td class="adm-mono">'+esc(a.email||'—')+'</td>' +
          '<td>'+(a.class_count||0)+'</td>' +
          '<td>'+(a.student_count||0)+'</td>' +
          '<td>'+(a.task_count||0)+'</td>' +
          '<td>'+(a.record_count||0)+'</td>' +
          '<td>'+(a.device_count||0)+'</td>' +
          '<td>'+((a.blocked_count||0) ? '<span class="adm-st bad">'+(a.blocked_count||0)+'</span>' : '0')+'</td>' +
          '<td class="adm-mono">'+esc(a.created_at ? a.created_at.slice(0,10) : '—')+'</td>' +
          '<td>'+(a.device_last_seen ? timeAgo(a.device_last_seen)
                : (a.last_sign_in_at ? timeAgo(a.last_sign_in_at) : '—'))+'</td>' +
        '</tr>';
      });
      ah += '</tbody></table></div>';
    }
    $('#adminAccountList').innerHTML = ah;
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
      // 优先写全局配置 site_config（所有设备都读这个）
      let ok = false;
      try{
        const { error } = await Cloud.sb.from('site_config')
          .upsert({ key:'gate_mode', value: mode, updated_at: new Date().toISOString() });
        ok = !error;
      }catch(e){}
      // 不是管理员时写不进去，退而求其次写进当前班级的 settings
      if(!ok){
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

/* 数字格式化：空值显示 0，带千分位 */
function num(v){
  const n = Number(v||0);
  if(!isFinite(n)) return '0';
  return n.toLocaleString('zh-CN');
}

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
