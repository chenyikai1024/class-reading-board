/* ============================================================
   Cloud —— 纯本地模式（已移除云端）
   ------------------------------------------------------------
   这个应用现在是纯本地的：所有数据只存在这台电脑的 localStorage，
   不需要联网、不登录、没有 Supabase。

   这里保留一个「空壳」对象，方法名和原来的云端层完全一样，但都是
   安全的空操作 —— 这样 app.js 里几十处调用不用改，也不会报错。

   “班级”在本地就是一份数据快照，createClass / pullClass 这些都
   返回本地存的那一份，不上报、不下载。
   ============================================================ */

const LOCAL_CLASS_KEY = 'ezd.local.class';

const Cloud = {
  sb: null,
  user: null,
  classes: [],
  currentClassId: null,
  ready: true,
  online: false,       // 永远离线
  syncing: false,
  lastSync: null,
  suppress: false,

  async init(){
    this.online = false;
    this.user = null;
    this.classes = [];
    this.ready = true;
  },

  /* ---------- 认证：全部禁用 ---------- */
  async signUp(){ throw new Error('当前为本地模式，无需登录'); },
  async signIn(){ throw new Error('当前为本地模式，无需登录'); },
  async signOut(){ this.user = null; this.online = false; },
  _zhError(err){ return err?.message || '操作失败'; },

  /* ---------- 班级：本地快照 ---------- */
  async loadClasses(){
    const c = store.get(LOCAL_CLASS_KEY, { id:'local', name:'' });
    this.classes = [c];
    return this.classes;
  },
  async createClass(name){
    const c = { id:'local', name: name || '' };
    store.set(LOCAL_CLASS_KEY, c);
    this.classes = [c];
    return c;
  },
  async renameClass(id, name){
    const c = { id:'local', name: name || '' };
    store.set(LOCAL_CLASS_KEY, c);
    return c;
  },
  async deleteClass(){ /* 本地只有一个班级，不删 */ },
  async pullClass(){ return null; },      // 没云端可拉，用本地现有数据

  /* ---------- 推送：全部空操作 ---------- */
  async pushStudents(){},
  async pushTasks(){},
  async pushStates(){},
  onLocalWrite(){},                        // 本地写入不再往云端同步
  schedule(){},
  async flushNow(){},
  async _flush(){},
};
