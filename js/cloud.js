/* ============================================================
   云端数据层 · Supabase
   负责：登录注册、班级管理、多班级数据读写、与本地缓存同步
   ============================================================ */

const Cloud = {
  sb: null,
  user: null,
  classes: [],
  currentClassId: null,
  ready: false,
  online: false,       // 是否已登录并连上云端
  syncing: false,
  lastSync: null,
  _timers: {},
  suppress: false,

  /* ---------- 初始化 ---------- */
  async init(){
    if(!window.supabase || !isConfigured()){
      this.ready = true;
      this.online = false;
      return;
    }
    try{
      this.sb = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
      const { data } = await this.sb.auth.getSession();
      this.user = data?.session?.user || null;
      if(this.user) await this.loadClasses();
      this.online = !!this.user;

      // 监听会话变化：token 自动刷新、异地登录导致登出
      this.sb.auth.onAuthStateChange((event, session) =>{
        if(event === 'SIGNED_OUT'){
          this.online = false; this.user = null;
          App.onSyncState && App.onSyncState();
        }else if(event === 'SIGNED_IN' && session?.user){
          this.user = session.user; this.online = true;
          App.onSessionSignedIn && App.onSessionSignedIn(session.user);
          App.onSyncState && App.onSyncState();
        }
      });
    }catch(e){
      console.warn('[Cloud] 初始化失败，退回本地模式：', e);
      this.sb = null;
      this.online = false;
    }
    this.ready = true;
  },

  /* ---------- 认证 ---------- */
  async signUp(email, password){
    if(!this.sb) throw new Error('未配置 Supabase，无法注册');
    const { data, error } = await this.sb.auth.signUp({ email, password });
    if(error){
      // 注册失败时确保不留下半登录状态
      this.user = null; this.online = false;
      throw new Error(this._zhError(error));
    }
    // 若项目开启了邮箱验证，用户需先验证邮箱才能登录
    if(data.user && !data.session){
      return { needsEmailConfirm: true, email };
    }
    this.user = data.user;
    this.online = true;
    await this.loadClasses();
    return { needsEmailConfirm: false, email };
  },

  async signIn(email, password){
    if(!this.sb) throw new Error('未配置 Supabase，无法登录');
    const { data, error } = await this.sb.auth.signInWithPassword({ email, password });
    if(error) throw new Error(this._zhError(error));
    this.user = data.user;
    this.online = true;
    await this.loadClasses();
    return data.user;
  },

  async signOut(){
    if(this.sb) { try{ await this.sb.auth.signOut(); }catch(e){} }
    this.user = null;
    this.online = false;
    this.classes = [];
    this.currentClassId = null;
    this._pending = {};
  },

  _zhError(err){
    const m = (err?.message||'') + ' ' + (err?.code||'');
    if(/Invalid login credentials/i.test(m)) return '邮箱或密码不正确';
    if(/already registered/i.test(m))   return '该邮箱已注册，请直接登录';
    if(/Email not confirmed/i.test(m))  return '邮箱尚未验证，请先查收验证邮件';
    if(/Password should be/i.test(m))    return '密码强度不足，至少 6 位';
    if(/rate limit/i.test(m))           return '操作过于频繁，请稍后再试';
    if(/Failed to fetch|NetworkError|ERR_NAME_NOT_RESOLVED|ERR_INTERNET_DISCONNECTED|fetch failed/i.test(m))
      return '连不上云端服务器（这个网络可能访问不了 supabase.co），请换网络或先用「本机模式」';
    if(/fetch|network/i.test(m))        return '网络连接失败，请检查网络';
    return err?.message || '操作失败，请稍后再试';
  },

  /* ---------- 班级 ---------- */
  async loadClasses(){
    if(!this.sb) return [];
    const { data, error } = await this.sb
      .from('classes')
      .select('id,name,created_at')
      .order('created_at', { ascending: true });
    if(error) throw new Error(this._zhError(error));
    this.classes = data || [];
    return this.classes;
  },

  async createClass(name){
    if(!this.sb) throw new Error('未配置 Supabase，无法使用云端功能');
    if(!this.user)  throw new Error('尚未登录，无法新建班级');
    const { data, error } = await this.sb
      .from('classes')
      .insert({ owner_id: this.user.id, name: (name||'').trim() })
      .select('id,name,created_at')
      .single();
    if(error) throw new Error(this._zhError(error));
    if(!data) throw new Error('创建班级失败：服务器未返回数据，请稍后重试');
    this.classes.push(data);
    return data;
  },

  async renameClass(id, name){
    if(!this.sb) return;
    const { error } = await this.sb.from('classes').update({ name: (name||'').trim() }).eq('id', id);
    if(error) throw new Error(this._zhError(error));
    const c = this.classes.find(x=>x.id===id);
    if(c) c.name = (name||'').trim();
  },

  async deleteClass(id){
    if(!this.sb) return;
    const { error } = await this.sb.from('classes').delete().eq('id', id);
    if(error) throw new Error(this._zhError(error));
    this.classes = this.classes.filter(c=>c.id!==id);
  },

  /* ---------- 拉取一个班级的全部数据 ---------- */
  async pullClass(classId){
    if(!this.sb || !classId) return null;
    const [stu, tsk, state] = await Promise.all([
      this.sb.from('students').select('id,name,seat_no,sort_order').eq('class_id', classId).order('sort_order'),
      this.sb.from('tasks').select('id,task_date,name,task_type,created_at').eq('class_id', classId).order('created_at'),
      this.sb.from('class_states').select('*').eq('class_id', classId).maybeSingle(),
    ]);
    if(stu.error) throw new Error(this._zhError(stu.error));
    if(tsk.error) throw new Error(this._zhError(tsk.error));

    // 完成记录只取本班任务下的（先拿 task id 再过滤），避免拉取其他班级的数据
    const taskIds = (tsk.data||[]).map(t => t.id);
    let rec = { data: [] };
    if(taskIds.length){
      rec = await this.sb.from('task_records').select('id,task_id,student_id,completed_at').in('task_id', taskIds);
      if(rec.error) throw new Error(this._zhError(rec.error));
    }

    const studentById = {};
    (stu.data||[]).forEach(s => { studentById[s.id] = s; });

    // 任务按日期分组，完成记录按 task_id + student_id 归位
    const tasks = {};
    (tsk.data||[]).forEach(t => {
      const key = t.task_date;
      if(!tasks[key]) tasks[key] = [];
      const done = {};
      (rec.data||[]).filter(r=>r.task_id===t.id).forEach(r=>{
        const s = studentById[r.student_id];
        if(s) done[s.name] = r.completed_at;
      });
      tasks[key].push({
        id: t.id, name: t.name, type: t.task_type,
        created: new Date(t.created_at).toTimeString().slice(0,8),
        done: done
      });
    });

    const students = (stu.data||[]).map(s => s.name);

    const s = state.data || {};
    return {
      students: students,
      tasks: tasks,
      tree: s.tree_state || {},
      sky:  s.sky_state  || {},
      forest: s.forest_state || {},
      settings: s.settings || {},
    };
  },

  /* ---------- 推送：整班同步（先学生，后任务，避免 ID 错位） ---------- */
  /**
   * 同步学生名单。
   * 采用「差异更新」而非「全部删除再插入」——这样 student id 保持稳定，
   * 否则任务完成记录会因为外键指向已删除的学生而丢失。
   */
  async pushStudents(classId, students){
    if(!this.sb || !classId) return;
    const { data: existing, error } = await this.sb
      .from('students').select('id,name,seat_no').eq('class_id', classId);
    if(error) throw new Error(this._zhError(error));

    // name 字段保存原始显示串（如 "01 张三"），保证拉回来时格式无损
    // sort_order 记录名单顺序，差异更新时同步维护，避免拉回来顺序错乱
    const desired = (students||[]).map((raw, i) => {
      const t = String(raw).trim();
      const m = t.match(/^(\d+)\s+(.*)$/);
      return { raw: t, name: t, seat_no: m ? parseInt(m[1],10) : null, sort_order: i };
    });

    const byKey = {};
    (existing||[]).forEach(s => { byKey[s.name] = s; });

    const keepIds = [];
    const inserts = [];
    for(const d of desired){
      const hit = byKey[d.raw];
      if(hit){
        keepIds.push(hit.id);
        if(hit.seat_no !== d.seat_no || hit.sort_order !== d.sort_order){
          this.sb.from('students')
            .update({ seat_no: d.seat_no, sort_order: d.sort_order })
            .eq('id', hit.id);
        }
      } else {
        inserts.push({ class_id: classId, name: d.raw, seat_no: d.seat_no, sort_order: d.sort_order });
      }
    }
    if(inserts.length){
      const { error: iErr } = await this.sb.from('students').insert(inserts);
      if(iErr) throw new Error(this._zhError(iErr));
    }
    const drop = (existing||[]).filter(s => !keepIds.includes(s.id)).map(s => s.id);
    if(drop.length){
      const { error: dErr } = await this.sb.from('students').delete().in('id', drop);
      if(dErr) console.warn('[Cloud] 删除多余学生失败：', dErr.message);
    }
  },

  async pushTasks(classId, tasksByDate){
    if(!this.sb || !classId) return;
    const { data: oldTasks } = await this.sb.from('tasks').select('id,name,task_date').eq('class_id', classId);
    const { data: oldStuds } = await this.sb.from('students').select('id,name,seat_no').eq('class_id', classId);

    // 学生原始串 -> id，用于把完成记录挂到正确的学生上
    const studIdByKey = {};
    (oldStuds||[]).forEach(s => { studIdByKey[s.name] = s.id; });

    const oldIds = (oldTasks||[]).map(t=>t.id);
    if(oldIds.length){
      await this.sb.from('task_records').delete().in('task_id', oldIds);
      await this.sb.from('tasks').delete().in('id', oldIds);
    }

    const taskRows = [], meta = [];
    Object.keys(tasksByDate||{}).forEach(date=>{
      (tasksByDate[date]||[]).forEach(t =>{
        taskRows.push({ class_id: classId, task_date: date, name: t.name, task_type: t.type });
        meta.push({ date, name: t.name, done: t.done||{} });
      });
    });
    if(!taskRows.length) return;

    const { data: inserted, error } = await this.sb.from('tasks').insert(taskRows).select('id,name,task_date');
    if(error) throw new Error(this._zhError(error));

    const recRows = [];
    meta.forEach(k=>{
      const found = (inserted||[]).find(x => x.name===k.name && x.task_date===k.date);
      if(!found) return;
      Object.keys(k.done).forEach(skey=>{
        const sid = studIdByKey[skey];
        if(sid) recRows.push({ task_id: found.id, student_id: sid, completed_at: k.done[skey] || new Date().toISOString() });
      });
    });
    if(recRows.length){
      const { error: rErr } = await this.sb.from('task_records').insert(recRows);
      if(rErr) console.warn('[Cloud] 完成记录写入失败：', rErr.message);
    }
  },

  async pushStates(classId, patch){
    if(!this.sb || !classId) return;
    const { data: existing } = await this.sb.from('class_states').select('class_id').eq('class_id', classId).maybeSingle();
    const row = { class_id: classId, updated_at: new Date().toISOString(), ...patch };
    if(existing) await this.sb.from('class_states').update(row).eq('class_id', classId);
    else        await this.sb.from('class_states').insert(row);
  },

  /* ---------- 本地写入 → 触发云端同步 ---------- */
  onLocalWrite(key, value){
    if(this.suppress) return;                            // 拉取回填期间不回推，避免循环
    if(!this.online || !this.currentClassId) return;   // 本地模式，无需同步
    if(key === LS.students)      this.schedule('students', id => this.pushStudents(id, value));
    else if(key === LS.tasks)     this.schedule('tasks',    id => this.pushTasks(id, value));
    else if(key === LS.settings)  this.schedule('settings', id => this.pushStates(id, { settings:value }));
    else if(key === LS.tree)      this.schedule('tree',     id => this.pushStates(id, { tree_state:value }));
    else if(key === LS.sky)       this.schedule('sky',      id => this.pushStates(id, { sky_state:value }));
    else if(key === LS.forest)    this.schedule('forest',   id => this.pushStates(id, { forest_state:value }));
  },

  /**
   * 防抖推送调度。
   * 关键：任务记录依赖学生 id，因此必须「先推学生、再推任务」。
   * 这里用一个共享队列串行化所有推送，避免并发导致顺序错乱。
   */
  schedule(key, fn, delay){
    this._pending = this._pending || {};
    this._pending[key] = fn;
    clearTimeout(this._timers[key]);
    this._timers[key] = setTimeout(()=>this._flush(), delay || 1200);
  },

  /** 立即把待推送队列跑完（切换班级前调用，避免数据写到错误的班级） */
  async flushNow(){
    this._pending = this._pending || {};
    if(!Object.keys(this._pending).length) return;
    clearTimeout(this._timers.__now);
    this._timers.__now = setTimeout(()=>this._flush(), 0);
    for(let i=0;i<60;i++){
      await new Promise(r=>setTimeout(r, 50));
      if(!this._flushing && !Object.keys(this._pending).length) return;
    }
  },

  async _flush(){
    if(this._flushing) { this._flushAgain = true; return; }
    this._flushing = true;
    const order = ['students', 'tasks', 'settings', 'tree', 'sky', 'forest'];
    try{
      while(true){
        const key = order.find(k => this._pending[k]);
        if(!key) break;
        const fn = this._pending[key];
        delete this._pending[key];
        if(!this.online || !this.currentClassId) break;
        this.syncing = true; App.onSyncState && App.onSyncState();
        try{ await fn(this.currentClassId); this.lastSync = new Date(); }
        catch(e){ console.warn('[Cloud] 同步失败('+key+')：', e.message); App.toast && App.toast('同步失败：'+e.message,'hot'); }
      }
    }finally{
      this.syncing = false;
      this._flushing = false;
      App.onSyncState && App.onSyncState();
      if(this._flushAgain){ this._flushAgain = false; this.schedule('__again', ()=>{}, 100); }
    }
  }
};
