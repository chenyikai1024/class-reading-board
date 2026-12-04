-- ============================================================
--  班级早读自习激励大屏 · Supabase 数据库结构
--  在 Supabase 控制台 → SQL Editor → 新建查询 → 粘贴本文件 → Run
--  作者：陈奕铠（温州市实验中学教育集团府东分校 2026 级 7 班）
-- ============================================================

-- 1) 班级表：每个老师账号可创建多个班级
create table if not exists public.classes (
  id          uuid primary key default gen_random_uuid(),
  owner_id    uuid not null references auth.users(id) on delete cascade,
  name        text not null default '',
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

-- 2) 学生名单：每个班级一份，互不干扰
create table if not exists public.students (
  id          uuid primary key default gen_random_uuid(),
  class_id    uuid not null references public.classes(id) on delete cascade,
  name        text not null,
  seat_no     int,
  sort_order  int not null default 0,
  created_at  timestamptz not null default now()
);

-- 3) 早读任务：按班级 + 日期归档
create table if not exists public.tasks (
  id          uuid primary key default gen_random_uuid(),
  class_id    uuid not null references public.classes(id) on delete cascade,
  task_date   date not null default current_date,
  name        text not null,
  task_type   text not null default '背诵',
  created_at  timestamptz not null default now()
);

-- 4) 任务完成记录：谁在什么时候完成了哪个任务
create table if not exists public.task_records (
  id            uuid primary key default gen_random_uuid(),
  task_id       uuid not null references public.tasks(id) on delete cascade,
  student_id    uuid not null references public.students(id) on delete cascade,
  completed_at  timestamptz not null default now(),
  unique(task_id, student_id)
);

-- 5) 三个可视化模块的运行时状态（种树 / 星空 / 小树林）
create table if not exists public.class_states (
  class_id      uuid primary key references public.classes(id) on delete cascade,
  tree_state    jsonb not null default '{}'::jsonb,
  sky_state     jsonb not null default '{}'::jsonb,
  forest_state  jsonb not null default '{}'::jsonb,
  settings      jsonb not null default '{}'::jsonb,
  updated_at    timestamptz not null default now()
);

-- ------------------------------------------------------------
--  索引
-- ------------------------------------------------------------
create index if not exists idx_classes_owner        on public.classes(owner_id);
create index if not exists idx_students_class       on public.students(class_id, sort_order);
create index if not exists idx_tasks_class_date     on public.tasks(class_id, task_date);
create index if not exists idx_task_records_task    on public.task_records(task_id);

-- ------------------------------------------------------------
--  行级安全（RLS）：确保每个老师只能读写自己名下的班级
-- ------------------------------------------------------------
alter table public.classes      enable row level security;
alter table public.students     enable row level security;
alter table public.tasks        enable row level security;
alter table public.task_records enable row level security;
alter table public.class_states enable row level security;

-- 辅助函数：判断当前登录用户是否拥有该班级
create or replace function public.owns_class(p_class_id uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.classes c where c.id = p_class_id and c.owner_id = auth.uid());
$$;

-- classes
drop policy if exists "classes_owner_all" on public.classes;
create policy "classes_owner_all" on public.classes
  for all using (owner_id = auth.uid()) with check (owner_id = auth.uid());

-- students
drop policy if exists "students_owner_all" on public.students;
create policy "students_owner_all" on public.students
  for all using (public.owns_class(class_id)) with check (public.owns_class(class_id));

-- tasks
drop policy if exists "tasks_owner_all" on public.tasks;
create policy "tasks_owner_all" on public.tasks
  for all using (public.owns_class(class_id)) with check (public.owns_class(class_id));

-- task_records（通过任务归属的班级判断）
drop policy if exists "task_records_owner_all" on public.task_records;
create policy "task_records_owner_all" on public.task_records
  for all using (
    exists (select 1 from public.tasks t where t.id = task_id and public.owns_class(t.class_id))
  ) with check (
    exists (select 1 from public.tasks t where t.id = task_id and public.owns_class(t.class_id))
  );

-- class_states
drop policy if exists "class_states_owner_all" on public.class_states;
create policy "class_states_owner_all" on public.class_states
  for all using (public.owns_class(class_id)) with check (public.owns_class(class_id));
