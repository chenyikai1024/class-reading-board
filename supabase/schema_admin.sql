-- ============================================================
--  管理员数据总览（班级 / 账号）
--  在 Supabase 控制台 → SQL Editor → 新建查询 → 粘贴本文件 → Run
--  作者：陈奕铠（温州市实验中学教育集团府东分校 2026 级 7 班）
--
--  作用：让老师在一个后台里同时看到
--    · 每个班级：学生数、任务数、完成记录数、种树 / 星空 / 树林的成长数据
--    · 每个账号：邮箱、注册时间、名下班级数、设备数、拦截数、最后在线时间
--
--  ⚠️ 执行顺序：先执行 supabase/schema_devices.sql，再执行本文件。
--     本文件依赖其中的 admins 表和 is_admin() 函数。
--  本脚本是幂等的，重复执行不会报错。
-- ============================================================


-- ------------------------------------------------------------
--  1) 管理员跨班级读取权限
--     原来的策略只允许「班级所有者」读写自己的数据。
--     这里额外开一条：管理员可以读所有班级的数据（只读，不能改）。
-- ------------------------------------------------------------
drop policy if exists "classes_admin_read" on public.classes;
create policy "classes_admin_read" on public.classes
  for select to authenticated using (public.is_admin());

drop policy if exists "students_admin_read" on public.students;
create policy "students_admin_read" on public.students
  for select to authenticated using (public.is_admin());

drop policy if exists "tasks_admin_read" on public.tasks;
create policy "tasks_admin_read" on public.tasks
  for select to authenticated using (public.is_admin());

drop policy if exists "task_records_admin_read" on public.task_records;
create policy "task_records_admin_read" on public.task_records
  for select to authenticated using (public.is_admin());

drop policy if exists "class_states_admin_read" on public.class_states;
create policy "class_states_admin_read" on public.class_states
  for select to authenticated using (public.is_admin());


-- ------------------------------------------------------------
--  2) 后台总览函数
--     返回一个 jsonb：
--       {
--         "classes":  [ { 班级明细 } ],
--         "accounts": [ { 账号明细 } ],
--         "totals":   { 汇总 }
--       }
--     只有 admins 表里的邮箱调用才会返回数据，其他人调用直接报错。
-- ------------------------------------------------------------
create or replace function public.admin_overview()
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  v_devmap  jsonb := '{}'::jsonb;
  v_classes jsonb;
  v_accounts jsonb;
  v_totals  jsonb;
begin
  -- 不是管理员就直接拒绝
  if not public.is_admin() then
    raise exception '只有管理员可以查看后台总览';
  end if;

  -- 2.1 设备统计（devices 表可能还没建，这里做存在性判断，避免报错）
  if to_regclass('public.devices') is not null then
    select coalesce(jsonb_object_agg(d.owner_id::text, jsonb_build_object(
             'count',    count(*),
             'blocked',  count(*) filter (where d.status = 'blocked'),
             'last_seen', max(d.last_seen_at)
           )), '{}'::jsonb)
      into v_devmap
      from public.devices d
     where d.owner_id is not null;
  end if;

  -- 2.2 班级明细
  select coalesce(jsonb_agg(row_to_json(c) order by c.created_at), '[]'::jsonb)
    into v_classes
  from (
    select c.id::text                    as id,
           c.name                         as name,
           coalesce(u.email, '')          as owner_email,
           c.owner_id::text               as owner_id,
           c.created_at                   as created_at,
           c.updated_at                   as updated_at,
           (select count(*) from public.students s where s.class_id = c.id)          as student_count,
           (select count(*) from public.tasks t where t.class_id = c.id)             as task_count,
           (select count(distinct t.task_date) from public.tasks t where t.class_id = c.id) as task_day_count,
           (select count(*) from public.task_records r
              join public.tasks t on t.id = r.task_id where t.class_id = c.id)       as record_count,
           (select max(r.completed_at) from public.task_records r
              join public.tasks t on t.id = r.task_id where t.class_id = c.id)       as last_record_at,
           (select max(t.created_at) from public.tasks t where t.class_id = c.id)    as last_task_at,
           coalesce((select cs.tree_state ->> 'pts' from public.class_states cs where cs.class_id = c.id), '0')   as tree_pts,
           coalesce((select cs.sky_state  ->> 'quiet' from public.class_states cs where cs.class_id = c.id), '0') as sky_quiet,
           coalesce((select cs.forest_state ->> 'score' from public.class_states cs where cs.class_id = c.id), '0') as forest_score,
           coalesce((select case when jsonb_typeof(cs.forest_state -> 'trees') = 'object'
                                 then jsonb_object_length(cs.forest_state -> 'trees') else 0 end
                       from public.class_states cs where cs.class_id = c.id), 0)       as forest_tree_count,
           coalesce((select cs.updated_at from public.class_states cs where cs.class_id = c.id), c.updated_at) as state_updated_at
      from public.classes c
      left join auth.users u on u.id = c.owner_id
  ) c;

  -- 2.3 账号明细
  select coalesce(jsonb_agg(row_to_json(a) order by a.created_at), '[]'::jsonb)
    into v_accounts
  from (
    select u.id::text        as user_id,
           u.email           as email,
           u.created_at      as created_at,
           u.last_sign_in_at as last_sign_in_at,
           (select count(*) from public.classes c where c.owner_id = u.id)  as class_count,
           (select count(*) from public.students s
              join public.classes c on c.id = s.class_id where c.owner_id = u.id) as student_count,
           (select count(*) from public.tasks t
              join public.classes c on c.id = t.class_id where c.owner_id = u.id)  as task_count,
           (select count(*) from public.task_records r
              join public.tasks t on t.id = r.task_id
              join public.classes c on c.id = t.class_id where c.owner_id = u.id) as record_count,
           coalesce((v_devmap -> u.id::text) ->> 'count', '0')::int    as device_count,
           coalesce((v_devmap -> u.id::text) ->> 'blocked', '0')::int  as blocked_count,
           (v_devmap -> u.id::text) ->> 'last_seen'                    as device_last_seen
      from auth.users u
  ) a;

  -- 2.4 汇总
  select jsonb_build_object(
    'class_count',    (select count(*) from public.classes),
    'student_count',  (select count(*) from public.students),
    'task_count',     (select count(*) from public.tasks),
    'record_count',   (select count(*) from public.task_records),
    'account_count',  (select count(*) from auth.users)
  ) into v_totals;

  return jsonb_build_object(
    'classes',  v_classes,
    'accounts', v_accounts,
    'totals',   v_totals
  );
end;
$$;

grant execute on function public.admin_overview() to authenticated;


-- ------------------------------------------------------------
--  3) 把你自己加进管理员
--     把下面这行的邮箱改成你自己的，然后单独执行这一句。
--     不加这一句，后台会提示「不是管理员」，看不到任何数据。
-- ------------------------------------------------------------
-- insert into public.admins(email) values ('你的邮箱@163.com');
