/* ============================================================
   Supabase 配置 —— 请填入你自己的项目信息
   获取位置：Supabase 控制台 → Project Settings → API Keys
     · Project URL          → SUPABASE_URL
     · Publishable key      → SUPABASE_ANON_KEY
       （老项目叫 anon public key，同样填这里；
         新版是 sb_publishable_... 开头，两种都支持）
   ⚠️ secret key（sb_secret_...）绝对不要填进来！
      那是服务端专用密钥，放进前端等于把数据库大门敞开。
   ============================================================ */

const SUPABASE_URL = 'https://evuwlmjjmrzjjxatqyvi.supabase.co';
const SUPABASE_ANON_KEY = 'sb_publishable_rtLwzXiGPk-W04sgtL6rtw_jVItA_Mb';

/* 管理员白名单：只有这些邮箱登录后看得到「管理后台」按钮。
   要加管理员，在这里加一行邮箱即可（改完要重新发布网页）。 */
const ADMIN_EMAILS = [
  'yikaichen24@gmail.com',
  '13506510565@163.com'
];

/** 当前登录邮箱是不是管理员（前端判断，不依赖数据库） */
function isAdminEmail(email){
  const e = String(email || '').toLowerCase().trim();
  return ADMIN_EMAILS.some(a => a.toLowerCase() === e);
}

/** 配置是否已填写完整 */
function isConfigured() {
  return configProblem() === null;
}

/**
 * 返回配置缺失的具体原因；返回 null 表示配置完整。
 * 让报错信息能精确指出「缺哪一项」，而不是笼统地说未配置。
 */
function configProblem() {
  if (typeof SUPABASE_URL !== 'string' || !SUPABASE_URL.trim()) {
    return '缺少 Project URL';
  }
  if (typeof SUPABASE_ANON_KEY !== 'string' || !SUPABASE_ANON_KEY.trim()) {
    return '缺少 Publishable key';
  }
  const url = SUPABASE_URL.trim();
  const key = SUPABASE_ANON_KEY.trim();

  if (url.includes('你的项目ID') || url.includes('你的')) {
    return 'Project URL 还是占位符没替换（应为 https://xxxx.supabase.co）';
  }
  // 线上要求 https；本地调试（localhost / 127.0.0.1）允许 http
  const isLocal = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(url);
  if (!url.startsWith('https://') && !isLocal) {
    return 'Project URL 格式不对，应以 https:// 开头';
  }
  if (key.includes('填入') || key.includes('你的')) {
    return 'Publishable key 还是占位符没替换';
  }
  if (key.startsWith('sb_secret_')) {
    return '你填的是 secret key！换成 Publishable key（sb_publishable_...）';
  }
  if (key.length <= 20) {
    return 'Publishable key 长度不对，可能复制不全';
  }
  return null;
}
