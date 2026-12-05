-- ============================================================
--  设备登记与访问管控
--  在 Supabase 控制台 → SQL Editor → 新建查询 → 粘贴本文件 → Run
--  作者：陈奕铠（温州市实验中学教育集团府东分校 2026 级 7 班）
--
--  这个脚本是幂等的，重复执行不会报错。
--  如果之前已经建过 schema.sql，那两份都跑一遍就行。
-- ============================================================


-- ------------------------------------------------------------
--  1) 设备登记表
--     一台机器一行。指纹（fingerprint）唯一标识这台设备。
-- ------------------------------------------------------------
create table if not exists public.devices (
  id            uuid primary key default gen_random_uuid(),
  owner_id      uuid references auth.users(id) on delete set null,

  -- 身份
  fingerprint   text not null unique,     -- 设备指纹（MAC 或浏览器特征哈希）
  mac           text default '',          -- 物理地址，装着桥接才有
  hostname      text default '',          -- 机器名，比如 CHENYIKAIPC
  device_label  text default '',          -- 老师自己起个好认的名字
  device_type   text default '',          -- 个人电脑 / 教室一体机
  display_name  text default '',          -- 使用者姓名
  classroom     text default '',          -- 在几零几
  class_name    text default '',          -- 哪个班

  -- 运行环境
  local_ip      text default '',
  public_ip     text default '',
  os_info       text default '',
  browser_info  text default '',

  -- 管控
  status        text not null default 'pending'
                check (status in ('pending','allowed','blocked')),

  last_seen_at  timestamptz,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);

create index if not exists idx_devices_owner    on public.devices(owner_id);
create index if not exists idx_devices_status   on public.devices(status);
create index if not exists idx_devices_lastseen on public.devices(last_seen_at desc);


-- ------------------------------------------------------------
--  2) 站点配置（全局开关）
--     gate_mode = 'whitelist' 只放行名单内的机器
--     gate_mode = 'blacklist' 只拦截名单内的机器（默认）
-- ------------------------------------------------------------
create table if not exists public.site_config (
  key         text primary key,
  value       text not null default '',
  updated_at  timestamptz not null default now()
);

insert into public.site_config(key, value)
  values ('gate_mode', 'blacklist')
  on conflict (key) do nothing;


-- ------------------------------------------------------------
--  3) 管理员名单
--     把老师的邮箱填进来，他才能在后台改名单。
--     格式：insert into public.admins(email) values ('xxx@xx.com');
-- ------------------------------------------------------------
create table if not exists public.admins (
  email       text primary key,
  added_at    timestamptz not null default now()
);


-- ------------------------------------------------------------
--  4) 判断当前登录的人是不是管理员
-- ------------------------------------------------------------
create or replace function public.is_admin()
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.admins a
    where lower(a.email) = lower(coalesce(auth.jwt() ->> 'email', ''))
  );
$$;


-- ------------------------------------------------------------
--  5) 访问闸门
--     学生在浏览器里调这个函数，问「这台机器能进吗」。
--     注意：这是给匿名页面调用的，所以不能泄露任何设备资料，
--          只返回一个「放行 / 拦截」。
-- ------------------------------------------------------------
create or replace function public.gate_status(p_fingerprint text)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  v_mode   text;
  v_status text;
begin
  select coalesce(value,'blacklist') into v_mode
    from public.site_config where key = 'gate_mode';

  select coalesce(d.status,'unknown') into v_status
    from public.devices d
    where d.fingerprint = p_fingerprint
    limit 1;

  return jsonb_build_object(
    'mode',    v_mode,
    'status',  v_status,
    'allowed', case
                  when v_mode = 'whitelist' then (v_status = 'allowed')
                  else (v_status <> 'blocked')
                end
  );
end;
$$;

grant execute on function public.gate_status(text) to anon, authenticated;


-- ------------------------------------------------------------
--  6) 登记 / 更新一台设备
--     老师注册完账号后填登记信息时调用。
-- ------------------------------------------------------------
create or replace function public.register_device(
  p_fingerprint   text,
  p_mac           text,
  p_hostname      text,
  p_device_label  text,
  p_device_type   text,
  p_display_name  text,
  p_classroom     text,
  p_class_name    text,
  p_local_ip      text,
  p_public_ip     text,
  p_os_info       text,
  p_browser_info  text
)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_id uuid;
begin
  if auth.uid() is null then
    raise exception '未登录';
  end if;

  insert into public.devices (
    owner_id, fingerprint, mac, hostname, device_label, device_type,
    display_name, classroom, class_name, local_ip, public_ip,
    os_info, browser_info, status, last_seen_at, updated_at
  ) values (
    auth.uid(), p_fingerprint, coalesce(p_mac,''), coalesce(p_hostname,''),
    coalesce(p_device_label,''), coalesce(p_device_type,''),
    coalesce(p_display_name,''), coalesce(p_classroom,''), coalesce(p_class_name,''),
    coalesce(p_local_ip,''), coalesce(p_public_ip,''),
    coalesce(p_os_info,''), coalesce(p_browser_info,''),
    'allowed', now(), now()
  )
  on conflict (fingerprint) do update set
    owner_id      = excluded.owner_id,
    mac           = excluded.mac,
    hostname      = excluded.hostname,
    device_label  = coalesce(nullif(excluded.device_label,''), public.devices.device_label),
    device_type   = coalesce(nullif(excluded.device_type,''), public.devices.device_type),
    display_name  = coalesce(nullif(excluded.display_name,''), public.devices.display_name),
    classroom     = coalesce(nullif(excluded.classroom,''), public.devices.classroom),
    class_name    = coalesce(nullif(excluded.class_name,''), public.devices.class_name),
    local_ip      = excluded.local_ip,
    public_ip     = excluded.public_ip,
    os_info       = excluded.os_info,
    browser_info  = excluded.browser_info,
    last_seen_at  = now(),
    updated_at     = now()
  returning id into v_id;

  -- 已经登记过的机器，重新登记时不要把它原有的放行状态改回去。
  -- 老师可能在后台手动拦截过某台机器，学生换个账号再登记一次
  -- 不应该把它"洗白"。所以这里只在第一次登记时给 allowed，
  -- 重复登记保持原状态。
  update public.devices
     set status = 'allowed'
   where id = v_id
     and status = 'pending';

  return jsonb_build_object('id', v_id, 'ok', true);
end;
$$;

grant execute on function public.register_device(
  text,text,text,text,text,text,text,text,text,text,text,text
) to authenticated;


-- ------------------------------------------------------------
--  7) 记一次「这台设备来过」
--     登录后调用，更新最后出现时间。
-- ------------------------------------------------------------
create or replace function public.touch_device(p_fingerprint text, p_local_ip text, p_public_ip text)
returns void language sql security definer set search_path = public as $$
  update public.devices
     set last_seen_at = now(),
         local_ip     = coalesce(nullif(p_local_ip,''), local_ip),
         public_ip    = coalesce(nullif(p_public_ip,''), public_ip)
   where fingerprint = p_fingerprint;
$$;

grant execute on function public.touch_device(text,text,text) to authenticated;


-- ------------------------------------------------------------
--  8) 行级安全
-- ------------------------------------------------------------
alter table public.devices      enable row level security;
alter table public.site_config  enable row level security;
alter table public.admins       enable row level security;

-- devices
drop policy if exists "devices_read" on public.devices;
create policy "devices_read" on public.devices
  for select to authenticated using (true);

drop policy if exists "devices_write" on public.devices;
create policy "devices_write" on public.devices
  for all to authenticated
  using (owner_id = auth.uid() or public.is_admin())
  with check (owner_id = auth.uid() or public.is_admin());

-- site_config：所有人能读，改只有管理员
drop policy if exists "site_config_read" on public.site_config;
create policy "site_config_read" on public.site_config
  for select to anon, authenticated using (true);

drop policy if exists "site_config_write" on public.site_config;
create policy "site_config_write" on public.site_config
  for all to authenticated
  using (public.is_admin()) with check (public.is_admin());

-- admins：只有管理员能读
drop policy if exists "admins_read" on public.admins;
create policy "admins_read" on public.admins
  for select to authenticated using (public.is_admin());


-- ------------------------------------------------------------
--  9) 把你自己加进管理员
--     把下面这行的邮箱改成你自己的，然后单独执行这一句。
--     （老师账号和后台管理是同一个人的时候，这一步必须做，
--       否则后台看不到设备列表，也改不了黑白名单。）
-- ------------------------------------------------------------
-- insert into public.admins(email) values ('你的邮箱@163.com');
