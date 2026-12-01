-- =============================================================================
-- 绘界 ARTVERSE · PostgreSQL 17 数据库 DDL
-- -----------------------------------------------------------------------------
-- 基线版本   : BASELINE-2026.12.01-v1（见 docs/00-评审基线.md 第 4 节）
-- 数据库     : artverse
-- 表         : 75 张（基线第 4 节，BASELINE-2026.12.01-v1 已勘误为 75）
-- 模块       : 17 个，命名与基线第 3 节一一对应
-- 分区表     : api_logs / audit_logs / ai_usage_records，RANGE(created_at) 按月
-- 扩展       : pgcrypto（gen_random_uuid）/ vector（pgvector）/ pg_trgm
-- 执行方式   : psql -v ON_ERROR_STOP=1 -d artverse -f infra/sql/schema.sql
-- 幂等性     : 表、索引、约束、种子均可重复执行；分区与 RLS 策略先 DROP IF EXISTS
-- 表计数口径 : 「CREATE TABLE IF NOT EXISTS <表名> (」共 75 处，与基线一致；
--              分区子表（PARTITION OF）不计入这 75 处，见第 7 节。
-- 约定       :
--   1) 主键统一 id uuid DEFAULT gen_random_uuid()；分区表主键必须含分区键。
--   2) 业务表必含 org_id / created_at / updated_at / created_by / deleted_at。
--      例外：全局表（users / organizations / plans / permissions /
--      system_configs / feature_flags）无 org_id；三类日志表不再写 updated_at
--      触发器，仅保留列以对齐统一审计口径。
--   3) 金额 numeric(12,2)；配额 bigint；计数 integer。
--   4) 状态字段一律 text + CHECK，不用 PG ENUM（迁移期加减状态值不需要
--      ALTER TYPE + 全表锁，与 Prisma Migrate 的差异比对也更友好）。
--   5) 软删除统一用 deleted_at；唯一约束一律写成 partial unique index，
--      条件带 deleted_at IS NULL，否则删除后无法复用名称。
--   6) created_by 不加外键：避免删除用户时被历史数据阻塞，用户 ID 由应用层
--      保证有效；其余业务外键一律显式声明。
-- =============================================================================

SET client_min_messages = warning;
SET search_path TO public;

-- ----------------------------------------------------------------------------
-- 0. 扩展
-- ----------------------------------------------------------------------------
CREATE EXTENSION IF NOT EXISTS pgcrypto;   -- gen_random_uuid()
CREATE EXTENSION IF NOT EXISTS vector;     -- pgvector：asset_embeddings.embedding
CREATE EXTENSION IF NOT EXISTS pg_trgm;    -- 中文/英文模糊检索（name ILIKE '%x%'）

-- pg_bigm 为第三方编译扩展，云托管实例多数不提供，默认不强制启用。
-- 若实例已安装，取消下行注释可获得更好的中文二元分词检索：
-- CREATE EXTENSION IF NOT EXISTS pg_bigm;

-- ----------------------------------------------------------------------------
-- 1. 公共函数
-- ----------------------------------------------------------------------------

-- updated_at 自动维护：所有带 updated_at 的表统一挂此触发器
CREATE OR REPLACE FUNCTION set_updated_at() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

COMMENT ON FUNCTION set_updated_at() IS '写入前刷新 updated_at，供全表 BEFORE UPDATE 触发器复用';

-- 当前请求的租户上下文，由应用层在事务开始时 SET LOCAL app.current_org_id = '<uuid>'
CREATE OR REPLACE FUNCTION app_current_org() RETURNS uuid
LANGUAGE sql STABLE AS $$
  SELECT NULLIF(current_setting('app.current_org_id', true), '')::uuid;
$$;

COMMENT ON FUNCTION app_current_org() IS '读取当前事务的租户上下文；未设置时返回 NULL，RLS 策略据此拒绝全部行';

-- 运维/迁移通道：SET LOCAL app.bypass_rls = 'on' 可跨租户读写（RLS 策略内显式放行）
CREATE OR REPLACE FUNCTION app_rls_bypass() RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT coalesce(current_setting('app.bypass_rls', true), 'off') IN ('on', 'true', '1');
$$;

COMMENT ON FUNCTION app_rls_bypass() IS 'RLS 逃生通道，仅迁移与后台运维任务使用，普通请求不得设置';

-- =============================================================================
-- 模块 1 · identity（用户与认证）
-- =============================================================================

-- TABLE: users
CREATE TABLE IF NOT EXISTS users (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email             text        NOT NULL,
  phone             text,
  display_name      text        NOT NULL,
  avatar_url        text,
  locale            text        NOT NULL DEFAULT 'zh-CN',
  timezone          text        NOT NULL DEFAULT 'Asia/Shanghai',
  status            text        NOT NULL DEFAULT 'active'
                    CHECK (status IN ('pending', 'active', 'disabled', 'locked')),
  email_verified_at timestamptz,
  phone_verified_at timestamptz,
  last_login_at     timestamptz,
  is_platform_admin boolean     NOT NULL DEFAULT false,
  metadata          jsonb       NOT NULL DEFAULT '{}'::jsonb,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  created_by        uuid,
  deleted_at        timestamptz,
  CONSTRAINT ck_users_email_shape CHECK (position('@' IN email) > 1)
);

COMMENT ON TABLE users IS '用户全局身份主表，跨组织唯一；组织归属见 org_members';

-- 索引理由：登录与邀请接受均按邮箱大小写不敏感匹配；partial 使软删用户释放邮箱
CREATE UNIQUE INDEX IF NOT EXISTS uq_users_email_alive
  ON users (lower(email)) WHERE deleted_at IS NULL;
-- 索引理由：手机号登录/找回密码；稀疏索引，无手机号的行不进索引
CREATE UNIQUE INDEX IF NOT EXISTS uq_users_phone_alive
  ON users (phone) WHERE deleted_at IS NULL AND phone IS NOT NULL;
-- 索引理由：管理端按状态筛选并按注册时间倒序分页
CREATE INDEX IF NOT EXISTS idx_users_status_created
  ON users (status, created_at DESC) WHERE deleted_at IS NULL;

-- TABLE: user_credentials
CREATE TABLE IF NOT EXISTS user_credentials (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id               uuid,   -- 身份域表不归属组织，保留列以对齐统一租户列口径
  user_id              uuid        NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  password_hash        text        NOT NULL,
  password_algo        text        NOT NULL DEFAULT 'argon2id'
                       CHECK (password_algo IN ('argon2id', 'scrypt', 'bcrypt')),
  password_updated_at  timestamptz NOT NULL DEFAULT now(),
  must_change          boolean     NOT NULL DEFAULT false,
  failed_attempts      integer     NOT NULL DEFAULT 0,
  last_failed_at       timestamptz,
  locked_until         timestamptz,
  mfa_enabled          boolean     NOT NULL DEFAULT false,
  mfa_secret_enc       text,
  mfa_recovery_enc     text,
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now(),
  created_by           uuid,
  deleted_at           timestamptz,
  CONSTRAINT ck_user_credentials_failed CHECK (failed_attempts >= 0)
);

COMMENT ON TABLE user_credentials IS '密码与 MFA 凭据，与 users 一对一；单独成表以便收紧读权限与审计查询';

-- 索引理由：登录时按 user 取凭据，一对一约束防止并发注册写出两条
CREATE UNIQUE INDEX IF NOT EXISTS uq_user_credentials_user
  ON user_credentials (user_id) WHERE deleted_at IS NULL;

-- TABLE: sessions
CREATE TABLE IF NOT EXISTS sessions (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id             uuid REFERENCES organizations(id) ON DELETE SET NULL,
  user_id            uuid        NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  refresh_token_hash text        NOT NULL,
  family_id          uuid        NOT NULL DEFAULT gen_random_uuid(),
  auth_method        text        NOT NULL DEFAULT 'password'
                     CHECK (auth_method IN ('password', 'oauth', 'api_key', 'sso', 'share_link')),
  device_id          text,
  user_agent         text,
  ip                 inet,
  expires_at         timestamptz NOT NULL,
  last_seen_at       timestamptz NOT NULL DEFAULT now(),
  revoked_at         timestamptz,
  revoke_reason      text,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  created_by         uuid,
  deleted_at         timestamptz,
  CONSTRAINT ck_sessions_expires CHECK (expires_at > created_at)
);

COMMENT ON TABLE sessions IS '刷新令牌会话；org_id 记录当前活动组织，支持切换组织与按租户下线全部会话';

-- 索引理由：/auth/refresh 每次请求按 token 哈希精确查找，必须唯一且 O(1)
CREATE UNIQUE INDEX IF NOT EXISTS uq_sessions_refresh_hash ON sessions (refresh_token_hash);
-- 索引理由：会话管理页按用户列出活跃设备，配合 revoked_at 过滤
CREATE INDEX IF NOT EXISTS idx_sessions_user_active
  ON sessions (user_id, last_seen_at DESC) WHERE revoked_at IS NULL;
-- 索引理由：清理任务扫描临期/过期会话
CREATE INDEX IF NOT EXISTS idx_sessions_expires
  ON sessions (expires_at) WHERE revoked_at IS NULL;
-- 索引理由：令牌重放检测——同一 family 被复用即整族吊销
CREATE INDEX IF NOT EXISTS idx_sessions_family ON sessions (family_id) WHERE revoked_at IS NULL;

-- TABLE: oauth_accounts
CREATE TABLE IF NOT EXISTS oauth_accounts (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id              uuid,   -- 身份域表，保留列占位
  user_id             uuid        NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider            text        NOT NULL
                      CHECK (provider IN ('wechat', 'wechat_work', 'dingtalk', 'feishu', 'google', 'github', 'apple')),
  provider_account_id text        NOT NULL,
  union_id            text,
  nickname            text,
  avatar_url          text,
  access_token_enc    text,
  refresh_token_enc   text,
  scope               text,
  token_expires_at    timestamptz,
  profile             jsonb       NOT NULL DEFAULT '{}'::jsonb,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  created_by          uuid,
  deleted_at          timestamptz
);

COMMENT ON TABLE oauth_accounts IS '第三方登录绑定；令牌列一律密文存储（应用层 AES-GCM，密钥走 KMS）';

-- 索引理由：OAuth 回调按 (provider, 平台账号 ID) 反查本平台用户，全局唯一
CREATE UNIQUE INDEX IF NOT EXISTS uq_oauth_provider_account
  ON oauth_accounts (provider, provider_account_id) WHERE deleted_at IS NULL;
-- 索引理由：个人设置页列出已绑定渠道
CREATE INDEX IF NOT EXISTS idx_oauth_user ON oauth_accounts (user_id) WHERE deleted_at IS NULL;

-- =============================================================================
-- 模块 2 · org（组织与成员）
-- =============================================================================

-- TABLE: organizations
CREATE TABLE IF NOT EXISTS organizations (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name               text        NOT NULL,
  slug               text        NOT NULL,
  logo_url           text,
  owner_id           uuid REFERENCES users(id) ON DELETE SET NULL,
  industry           text,
  scale              text        CHECK (scale IS NULL OR scale IN ('1-10', '11-50', '51-200', '201-1000', '1000+')),
  region             text,
  status             text        NOT NULL DEFAULT 'active'
                     CHECK (status IN ('active', 'suspended', 'closed')),
  seat_limit         integer     NOT NULL DEFAULT 3,
  storage_used_bytes bigint      NOT NULL DEFAULT 0,
  trial_ends_at      timestamptz,
  settings           jsonb       NOT NULL DEFAULT '{}'::jsonb,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  created_by         uuid,
  deleted_at         timestamptz,
  CONSTRAINT ck_organizations_slug CHECK (slug ~ '^[a-z0-9][a-z0-9-]{1,47}$'),
  CONSTRAINT ck_organizations_seat CHECK (seat_limit > 0),
  CONSTRAINT ck_organizations_storage CHECK (storage_used_bytes >= 0)
);

COMMENT ON TABLE organizations IS '租户主体；所有业务表的 org_id 均指向本表，是隔离边界';

-- 索引理由：slug 用于登录后跳转与子域名，软删后允许复用
CREATE UNIQUE INDEX IF NOT EXISTS uq_organizations_slug
  ON organizations (slug) WHERE deleted_at IS NULL;
-- 索引理由：运营后台按状态筛选租户
CREATE INDEX IF NOT EXISTS idx_organizations_status
  ON organizations (status, created_at DESC) WHERE deleted_at IS NULL;

-- TABLE: org_members
CREATE TABLE IF NOT EXISTS org_members (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id         uuid        NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  user_id        uuid        NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title          text,
  department     text,
  employee_no    text,
  status         text        NOT NULL DEFAULT 'active'
                 CHECK (status IN ('invited', 'active', 'suspended', 'left')),
  joined_at      timestamptz,
  invited_by     uuid,
  last_active_at timestamptz,
  metadata       jsonb       NOT NULL DEFAULT '{}'::jsonb,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  created_by     uuid,
  deleted_at     timestamptz
);

COMMENT ON TABLE org_members IS '组织成员关系，是 RBAC 的授予主体（roles 通过 member_roles 绑到这里）';

-- 索引理由：同一用户在同一组织只能有一条有效成员记录；软删后可重新邀请
CREATE UNIQUE INDEX IF NOT EXISTS uq_org_members_alive
  ON org_members (org_id, user_id) WHERE deleted_at IS NULL;
-- 索引理由：成员列表按状态分页，覆盖索引可避免回表
CREATE INDEX IF NOT EXISTS idx_org_members_status
  ON org_members (org_id, status, created_at DESC) WHERE deleted_at IS NULL;
-- 索引理由：登录后列出“我加入的组织”（工作台组织切换器）
CREATE INDEX IF NOT EXISTS idx_org_members_user
  ON org_members (user_id, status) WHERE deleted_at IS NULL;

-- TABLE: invitations
CREATE TABLE IF NOT EXISTS invitations (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id       uuid        NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  email        text        NOT NULL,
  role_id      uuid,       -- 跨模块，约束在文末补齐
  token_hash   text        NOT NULL,
  message      text,
  status       text        NOT NULL DEFAULT 'pending'
               CHECK (status IN ('pending', 'accepted', 'expired', 'revoked')),
  invited_by   uuid,
  expires_at   timestamptz NOT NULL DEFAULT (now() + interval '7 days'),
  accepted_at  timestamptz,
  accepted_by  uuid REFERENCES users(id) ON DELETE SET NULL,
  revoked_at   timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  created_by   uuid,
  deleted_at   timestamptz
);

COMMENT ON TABLE invitations IS '成员邀请；只存 token 哈希，链接原文仅在发出时可见一次';

-- 索引理由：接受邀请时按 token 哈希校验，必须唯一
CREATE UNIQUE INDEX IF NOT EXISTS uq_invitations_token ON invitations (token_hash);
-- 索引理由：同一组织对同一邮箱不允许存在两条 pending 邀请（防重复发信）
CREATE UNIQUE INDEX IF NOT EXISTS uq_invitations_pending
  ON invitations (org_id, lower(email)) WHERE status = 'pending' AND deleted_at IS NULL;
-- 索引理由：邀请列表页按组织+状态筛选
CREATE INDEX IF NOT EXISTS idx_invitations_org_status
  ON invitations (org_id, status, created_at DESC);

-- =============================================================================
-- 模块 3 · rbac（角色与权限）
-- =============================================================================

-- TABLE: roles
CREATE TABLE IF NOT EXISTS roles (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id      uuid REFERENCES organizations(id) ON DELETE CASCADE,  -- NULL = 平台内置角色
  code        text        NOT NULL,
  name        text        NOT NULL,
  description text,
  is_system   boolean     NOT NULL DEFAULT false,
  is_default  boolean     NOT NULL DEFAULT false,
  level       integer     NOT NULL DEFAULT 50,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid,
  deleted_at  timestamptz,
  CONSTRAINT ck_roles_code CHECK (code ~ '^[a-z][a-z0-9_]{1,31}$'),
  CONSTRAINT ck_roles_level CHECK (level BETWEEN 0 AND 100)
);

COMMENT ON TABLE roles IS '角色定义；org_id 为 NULL 表示五个平台内置角色（owner/admin/designer/reviewer/client_viewer），由租户复制或直接引用';

-- 索引理由：租户自定义角色在组织内 code 唯一；NULL 走下面独立索引，避免唯一约束被 NULL 击穿
CREATE UNIQUE INDEX IF NOT EXISTS uq_roles_org_code
  ON roles (org_id, code) WHERE deleted_at IS NULL AND org_id IS NOT NULL;
-- 索引理由：内置角色 code 全局唯一，防止重复灌种子
CREATE UNIQUE INDEX IF NOT EXISTS uq_roles_system_code
  ON roles (code) WHERE deleted_at IS NULL AND org_id IS NULL;

-- TABLE: permissions
CREATE TABLE IF NOT EXISTS permissions (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code        text        NOT NULL,
  module      text        NOT NULL
              CHECK (module IN ('identity', 'org', 'rbac', 'design', 'file', 'export',
                                'template', 'asset', 'project', 'collab', 'brand', 'ai',
                                'batch', 'openapi', 'billing', 'notify', 'admin')),
  action      text        NOT NULL,
  name        text        NOT NULL,
  description text,
  sort_order  integer     NOT NULL DEFAULT 100,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid,
  deleted_at  timestamptz,
  CONSTRAINT ck_permissions_code CHECK (code ~ '^[a-z][a-z0-9_]*(:[a-z][a-z0-9_]*)+$')
);

COMMENT ON TABLE permissions IS '权限码字典（全局表），module 取值受基线 17 模块约束，新增模块须先改基线';

-- 索引理由：鉴权时按 code 全量加载到内存，必须唯一
CREATE UNIQUE INDEX IF NOT EXISTS uq_permissions_code ON permissions (code);
-- 索引理由：管理端按模块分组展示权限矩阵
CREATE INDEX IF NOT EXISTS idx_permissions_module ON permissions (module, sort_order);

-- TABLE: role_permissions
CREATE TABLE IF NOT EXISTS role_permissions (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id        uuid REFERENCES organizations(id) ON DELETE CASCADE,  -- 内置角色为 NULL
  role_id       uuid        NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
  permission_id uuid        NOT NULL REFERENCES permissions(id) ON DELETE CASCADE,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  created_by    uuid,
  deleted_at    timestamptz,
  CONSTRAINT uq_role_permissions UNIQUE (role_id, permission_id)
);

COMMENT ON TABLE role_permissions IS '角色-权限多对多；内联唯一约束（非 partial）便于种子 ON CONFLICT 幂等写入';

-- 索引理由：鉴权时按 role_id 一次性取出权限码集合
CREATE INDEX IF NOT EXISTS idx_role_permissions_role ON role_permissions (role_id);
-- 索引理由：反查“哪些角色拥有该权限”，权限下线前影响面评估
CREATE INDEX IF NOT EXISTS idx_role_permissions_permission ON role_permissions (permission_id);

-- TABLE: member_roles
CREATE TABLE IF NOT EXISTS member_roles (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id     uuid        NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  member_id  uuid        NOT NULL REFERENCES org_members(id) ON DELETE CASCADE,
  role_id    uuid        NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
  granted_by uuid,
  granted_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid,
  deleted_at timestamptz,
  CONSTRAINT uq_member_roles UNIQUE (member_id, role_id)
);

COMMENT ON TABLE member_roles IS '成员-角色授予；users 不直接挂角色，一律经 org_members 中转，换组织即换权限';

-- 索引理由：每次请求解析“当前用户在当前组织的权限”走这条索引
CREATE INDEX IF NOT EXISTS idx_member_roles_member ON member_roles (member_id);
-- 索引理由：按角色统计成员数、删除角色前检查引用
CREATE INDEX IF NOT EXISTS idx_member_roles_role ON member_roles (role_id);

-- =============================================================================
-- 模块 4 · design（设计中心）
-- =============================================================================
-- 核心决策：图形内容只以 DesignDocument 的整份 JSONB 快照存在 design_versions
-- 与 design_snapshots，不拆 design_elements 行级表。元素级批注通过
-- comments.element_id / preflight_issues.element_id 以字符串引用，不建外键。
-- 原因与代价见 docs/03-数据库设计.md 第 1.1 节。

-- TABLE: design_folders
CREATE TABLE IF NOT EXISTS design_folders (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id     uuid        NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  project_id uuid,   -- 跨模块，约束在文末补齐；NULL = 组织级公共目录
  parent_id  uuid REFERENCES design_folders(id) ON DELETE CASCADE,
  name       text        NOT NULL,
  path       text        NOT NULL DEFAULT '/',      -- 物化路径，如 /海报/门店/，便于前缀查询
  depth      integer     NOT NULL DEFAULT 0,
  sort_order integer     NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid,
  deleted_at timestamptz,
  CONSTRAINT ck_design_folders_depth CHECK (depth >= 0 AND depth <= 8)
);

COMMENT ON TABLE design_folders IS '设计目录树，自引用；depth 上限 8 层，超出由应用层拒绝';

-- 索引理由：同级目录不允许重名（partial 让软删目录不占用名字）
CREATE UNIQUE INDEX IF NOT EXISTS uq_design_folders_sibling
  ON design_folders (org_id, coalesce(parent_id, '00000000-0000-0000-0000-000000000000'::uuid), lower(name))
  WHERE deleted_at IS NULL;
-- 索引理由：目录树展开只取一层子节点，按排序位返回
CREATE INDEX IF NOT EXISTS idx_design_folders_parent
  ON design_folders (org_id, parent_id, sort_order) WHERE deleted_at IS NULL;
-- 索引理由：路径前缀查询（整个子树）走 text_pattern_ops
CREATE INDEX IF NOT EXISTS idx_design_folders_path
  ON design_folders (org_id, path text_pattern_ops) WHERE deleted_at IS NULL;

-- TABLE: designs
CREATE TABLE IF NOT EXISTS designs (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id             uuid        NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  project_id         uuid,   -- 跨模块，约束在文末补齐
  folder_id          uuid REFERENCES design_folders(id) ON DELETE SET NULL,
  template_id        uuid,   -- 跨模块，约束在文末补齐
  brand_id           uuid,   -- 跨模块，约束在文末补齐
  current_version_id uuid,   -- 跨模块（循环），约束在文末补齐
  name               text        NOT NULL,
  description        text,
  status             text        NOT NULL DEFAULT 'draft'
                     CHECK (status IN ('draft', 'active', 'archived')),
  current_version_no integer     NOT NULL DEFAULT 0,
  canvas_width       numeric(10,2) NOT NULL DEFAULT 210.00,
  canvas_height      numeric(10,2) NOT NULL DEFAULT 297.00,
  canvas_unit        text        NOT NULL DEFAULT 'mm'
                     CHECK (canvas_unit IN ('mm', 'cm', 'in', 'px')),
  dpi                integer     NOT NULL DEFAULT 300,
  bleed_mm           numeric(6,2) NOT NULL DEFAULT 3.00,
  safe_margin_mm     numeric(6,2) NOT NULL DEFAULT 5.00,
  color_mode         text        NOT NULL DEFAULT 'rgb' CHECK (color_mode IN ('rgb', 'cmyk', 'gray')),
  page_count         integer     NOT NULL DEFAULT 1,
  element_count      integer     NOT NULL DEFAULT 0,
  thumbnail_url      text,
  size_bytes         bigint      NOT NULL DEFAULT 0,
  tags               text[]      NOT NULL DEFAULT ARRAY[]::text[],
  owner_id           uuid REFERENCES users(id) ON DELETE SET NULL,
  last_saved_at      timestamptz,
  archived_at        timestamptz,
  metadata           jsonb       NOT NULL DEFAULT '{}'::jsonb,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  created_by         uuid,
  deleted_at         timestamptz,
  CONSTRAINT ck_designs_canvas CHECK (canvas_width > 0 AND canvas_height > 0),
  CONSTRAINT ck_designs_limits CHECK (page_count BETWEEN 1 AND 50 AND element_count >= 0),
  CONSTRAINT ck_designs_dpi CHECK (dpi BETWEEN 36 AND 1200)
);

COMMENT ON TABLE designs IS '设计单据（元数据 + 指针），图形内容不在此表，而在 design_versions.document';

-- 索引理由：设计中心默认视图——本组织未删设计按最近保存倒序分页
CREATE INDEX IF NOT EXISTS idx_designs_org_recent
  ON designs (org_id, last_saved_at DESC NULLS LAST) WHERE deleted_at IS NULL;
-- 索引理由：项目详情页按项目聚合设计，配合 status 过滤
CREATE INDEX IF NOT EXISTS idx_designs_project
  ON designs (org_id, project_id, status) WHERE deleted_at IS NULL AND project_id IS NOT NULL;
-- 索引理由：目录树左侧导航按文件夹列举
CREATE INDEX IF NOT EXISTS idx_designs_folder
  ON designs (org_id, folder_id, updated_at DESC) WHERE deleted_at IS NULL;
-- 索引理由：同一目录下设计重名提示（不阻断保存，只做 warning，故为普通索引）
CREATE INDEX IF NOT EXISTS idx_designs_name_trgm
  ON designs USING gin (name gin_trgm_ops) WHERE deleted_at IS NULL;
-- 索引理由：标签筛选（tags @> ARRAY['双十一']），GIN 是数组包含的唯一可走索引
CREATE INDEX IF NOT EXISTS idx_designs_tags
  ON designs USING gin (tags);
-- 索引理由：协作/分享按状态捞待审稿
CREATE INDEX IF NOT EXISTS idx_designs_status
  ON designs (org_id, status, updated_at DESC) WHERE deleted_at IS NULL;

-- TABLE: design_versions
CREATE TABLE IF NOT EXISTS design_versions (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id           uuid        NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  design_id        uuid        NOT NULL REFERENCES designs(id) ON DELETE CASCADE,
  version_no       integer     NOT NULL,
  parent_version_id uuid REFERENCES design_versions(id) ON DELETE SET NULL,
  branch           text        NOT NULL DEFAULT 'main',   -- 分支持久化预留：二期接 CRDT/Yjs 时按 branch 归并
  is_checkpoint    boolean     NOT NULL DEFAULT false,    -- 不可删的里程碑快照（最终稿/送审稿）
  document         jsonb       NOT NULL,   -- DesignDocument 整份快照（唯一真相）
  schema_version   integer     NOT NULL DEFAULT 1,
  checksum         text        NOT NULL,   -- document 规范化后的 SHA-256，用于 ETag、去重与冲突检测
  page_count       integer     NOT NULL DEFAULT 1,
  element_count    integer     NOT NULL DEFAULT 0,
  size_bytes       integer     NOT NULL DEFAULT 0,
  message          text,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  created_by       uuid,
  deleted_at       timestamptz,
  CONSTRAINT uq_design_versions_no UNIQUE (design_id, version_no),
  CONSTRAINT ck_design_versions_no CHECK (version_no > 0),
  CONSTRAINT ck_design_versions_schema CHECK (schema_version BETWEEN 1 AND 999),
  CONSTRAINT ck_design_versions_doc CHECK (jsonb_typeof(document) = 'object'),
  CONSTRAINT ck_design_versions_branch CHECK (branch ~ '^[a-z0-9][a-z0-9_/-]{0,63}$')
);

COMMENT ON TABLE design_versions IS '设计版本：一版一行，document 为 DesignDocument 完整快照（JSONB），是渲染/导出/AI 的唯一输入';

-- 索引理由：版本列表与“取最新版”都按 (design_id, version_no DESC) 走，唯一约束已覆盖
-- 索引理由：JSONB 路径查询（如按画布尺寸、元素类型统计）用 jsonb_path_ops，体积约为默认 ops 的 1/3
CREATE INDEX IF NOT EXISTS idx_design_versions_doc_gin
  ON design_versions USING gin (document jsonb_path_ops);
-- 索引理由：里程碑快照不可删，清理任务必须跳过它们；partial 让索引只覆盖检查点
CREATE INDEX IF NOT EXISTS idx_design_versions_checkpoint
  ON design_versions (design_id, version_no DESC) WHERE is_checkpoint = true AND deleted_at IS NULL;
-- 索引理由：内容去重与 ETag——同设计同 checksum 直接复用，不重复落盘
CREATE INDEX IF NOT EXISTS idx_design_versions_checksum
  ON design_versions (design_id, checksum);
-- 索引理由：schema 升级巡检，统计各版本 doc 结构版本分布
CREATE INDEX IF NOT EXISTS idx_design_versions_schema ON design_versions (schema_version);
-- 索引理由：按分支列版本（二期协同编辑合流）
CREATE INDEX IF NOT EXISTS idx_design_versions_branch
  ON design_versions (design_id, branch, version_no DESC);

-- TABLE: design_snapshots
CREATE TABLE IF NOT EXISTS design_snapshots (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id          uuid        NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  design_id       uuid        NOT NULL REFERENCES designs(id) ON DELETE CASCADE,
  user_id         uuid REFERENCES users(id) ON DELETE SET NULL,
  base_version_id uuid REFERENCES design_versions(id) ON DELETE SET NULL,  -- 快照基于哪一版正式版本
  document        jsonb       NOT NULL,
  client_seq      integer     NOT NULL DEFAULT 0,   -- 客户端单调序号，用于丢弃乱序/重放写入
  size_bytes      integer     NOT NULL DEFAULT 0,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  created_by      uuid,
  deleted_at      timestamptz,
  CONSTRAINT ck_design_snapshots_seq CHECK (client_seq >= 0)
);

COMMENT ON TABLE design_snapshots IS '编辑器自动保存快照（30s 级），不产生正式版本；每设计每人只保留最近 20 份，由 worker 按序裁剪';

-- 索引理由：核心查询“每设计每人最近 20 份”——按 (design_id, user_id, created_at DESC) 取 TOP N
CREATE INDEX IF NOT EXISTS idx_design_snapshots_owner
  ON design_snapshots (design_id, user_id, created_at DESC);
-- 索引理由：同一设计同一用户的 client_seq 单调递增，唯一约束让乱序/重放写入直接被拒
CREATE UNIQUE INDEX IF NOT EXISTS uq_design_snapshots_seq
  ON design_snapshots (design_id, user_id, client_seq);
-- 索引理由：崩溃恢复时取整个设计最近一份（不限用户），编辑器打开即走这条
CREATE INDEX IF NOT EXISTS idx_design_snapshots_recent
  ON design_snapshots (design_id, created_at DESC);

-- =============================================================================
-- 模块 5 · file（文件与转换）
-- =============================================================================

-- TABLE: files
CREATE TABLE IF NOT EXISTS files (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id         uuid        NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  storage_key    text        NOT NULL,
  bucket         text        NOT NULL DEFAULT 'artverse',
  provider       text        NOT NULL DEFAULT 's3' CHECK (provider IN ('s3', 'minio', 'oss')),
  original_name  text        NOT NULL,
  mime_type      text        NOT NULL,
  ext            text,
  kind           text        NOT NULL DEFAULT 'other'
                 CHECK (kind IN ('image', 'vector', 'font', 'pdf', 'psd', 'ai', 'cdr', 'video', 'archive', 'other')),
  size_bytes     bigint      NOT NULL,
  checksum_sha256 text,
  width          integer,
  height         integer,
  dpi            integer,
  color_space    text        CHECK (color_space IS NULL OR color_space IN ('srgb', 'cmyk', 'gray', 'p3')),
  has_alpha      boolean     NOT NULL DEFAULT false,
  status         text        NOT NULL DEFAULT 'pending'
                 CHECK (status IN ('pending', 'uploading', 'ready', 'failed', 'quarantined', 'deleted')),
  virus_scan     text        NOT NULL DEFAULT 'skipped'
                 CHECK (virus_scan IN ('skipped', 'pending', 'clean', 'infected')),
  ref_count      integer     NOT NULL DEFAULT 0,
  metadata       jsonb       NOT NULL DEFAULT '{}'::jsonb,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  created_by     uuid,
  deleted_at     timestamptz,
  CONSTRAINT ck_files_size CHECK (size_bytes >= 0)
);

COMMENT ON TABLE files IS '文件对象索引，二进制在 S3；storage_key 是唯一权威位置，URL 一律预签名即时生成，不落库';

-- 索引理由：预签名完成后按 key 定位，且 (bucket,key) 天然唯一
CREATE UNIQUE INDEX IF NOT EXISTS uq_files_storage_key ON files (bucket, storage_key);
-- 索引理由：秒传/去重：同组织内相同 sha256 直接复用
CREATE INDEX IF NOT EXISTS idx_files_checksum
  ON files (org_id, checksum_sha256) WHERE checksum_sha256 IS NOT NULL AND deleted_at IS NULL;
-- 索引理由：资源库按类型+时间浏览
CREATE INDEX IF NOT EXISTS idx_files_org_kind
  ON files (org_id, kind, created_at DESC) WHERE deleted_at IS NULL;
-- 索引理由：孤儿文件回收任务只扫 ref_count=0 且已就绪的对象
CREATE INDEX IF NOT EXISTS idx_files_orphan
  ON files (created_at) WHERE ref_count = 0 AND status = 'ready' AND deleted_at IS NULL;
-- 索引理由：文件名模糊搜索
CREATE INDEX IF NOT EXISTS idx_files_name_trgm
  ON files USING gin (original_name gin_trgm_ops) WHERE deleted_at IS NULL;

-- TABLE: file_versions
CREATE TABLE IF NOT EXISTS file_versions (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id       uuid        NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  file_id      uuid        NOT NULL REFERENCES files(id) ON DELETE CASCADE,
  version_no   integer     NOT NULL DEFAULT 1,
  storage_key  text        NOT NULL,
  size_bytes   bigint      NOT NULL DEFAULT 0,
  checksum_sha256 text,
  change_note  text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  created_by   uuid,
  deleted_at   timestamptz,
  CONSTRAINT uq_file_versions_no UNIQUE (file_id, version_no)
);

COMMENT ON TABLE file_versions IS '文件版本；覆盖上传时新增版本而非覆盖原对象，导出件可回溯';

-- 索引理由：按文件取版本历史
CREATE INDEX IF NOT EXISTS idx_file_versions_file
  ON file_versions (file_id, version_no DESC) WHERE deleted_at IS NULL;

-- TABLE: file_conversions
CREATE TABLE IF NOT EXISTS file_conversions (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id            uuid        NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  file_id           uuid        NOT NULL REFERENCES files(id) ON DELETE CASCADE,
  source_version_id uuid REFERENCES file_versions(id) ON DELETE SET NULL,
  output_file_id    uuid REFERENCES files(id) ON DELETE SET NULL,
  target_format     text        NOT NULL CHECK (target_format IN ('svg', 'pdf', 'png', 'jpg', 'webp', 'psd_pdf', 'ai_pdf', 'cdr_pdf', 'pdf_cmyk')),
  status            text        NOT NULL DEFAULT 'queued'
                    CHECK (status IN ('queued', 'running', 'succeeded', 'failed', 'canceled', 'unsupported')),
  engine            text        CHECK (engine IS NULL OR engine IN ('resvg', 'ghostscript', 'libreoffice', 'vendor_sdk', 'internal')),
  engine_version    text,
  params            jsonb       NOT NULL DEFAULT '{}'::jsonb,
  error_code        text,
  error_message     text,
  started_at        timestamptz,
  finished_at       timestamptz,
  duration_ms       integer,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  created_by        uuid,
  deleted_at        timestamptz
);

COMMENT ON TABLE file_conversions IS '格式转换任务记录（CDR/AI/EPS/PSD → PDF 中转链路），转换能力与采购结论挂钩';

-- 索引理由：任务队列取活（按状态+入队时间，SKIP LOCKED）
CREATE INDEX IF NOT EXISTS idx_file_conversions_queue
  ON file_conversions (status, created_at) WHERE status IN ('queued', 'running');
-- 索引理由：文件详情页展示转换历史
CREATE INDEX IF NOT EXISTS idx_file_conversions_file
  ON file_conversions (file_id, created_at DESC);

-- TABLE: file_derivatives
CREATE TABLE IF NOT EXISTS file_derivatives (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id      uuid        NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  file_id     uuid        NOT NULL REFERENCES files(id) ON DELETE CASCADE,
  kind        text        NOT NULL
              CHECK (kind IN ('thumb', 'preview', 'webp', 'blurhash', 'page_png', 'waveform')),
  width       integer,
  height      integer,
  storage_key text        NOT NULL,
  size_bytes  bigint      NOT NULL DEFAULT 0,
  params      jsonb       NOT NULL DEFAULT '{}'::jsonb,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid,
  deleted_at  timestamptz,
  CONSTRAINT uq_file_derivatives UNIQUE (file_id, kind, width, height)
);

COMMENT ON TABLE file_derivatives IS '派生图（缩略图/预览/webp），同一文件同规格只存一份，避免重复生成';

-- 索引理由：列表页批量取缩略图，按 file_id 集合 IN 查询
CREATE INDEX IF NOT EXISTS idx_file_derivatives_file ON file_derivatives (file_id, kind);

-- =============================================================================
-- 模块 6 · export（导出与印前）
-- =============================================================================

-- TABLE: export_jobs
CREATE TABLE IF NOT EXISTS export_jobs (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id         uuid        NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  design_id      uuid REFERENCES designs(id) ON DELETE SET NULL,
  version_id     uuid REFERENCES design_versions(id) ON DELETE SET NULL,
  output_file_id uuid REFERENCES files(id) ON DELETE SET NULL,
  format         text        NOT NULL CHECK (format IN ('pdf', 'svg', 'png', 'jpg', 'webp', 'zip')),
  preset         text        NOT NULL DEFAULT 'print'
                 CHECK (preset IN ('screen', 'print', 'print_cmyk', 'proof', 'custom')),
  status         text        NOT NULL DEFAULT 'queued'
                 CHECK (status IN ('queued', 'running', 'succeeded', 'failed', 'canceled', 'expired')),
  dpi            integer     NOT NULL DEFAULT 300,
  color_mode     text        NOT NULL DEFAULT 'rgb' CHECK (color_mode IN ('rgb', 'cmyk', 'gray')),
  page_range     text,
  with_bleed     boolean     NOT NULL DEFAULT true,
  with_crop_marks boolean    NOT NULL DEFAULT true,
  convert_fonts  boolean     NOT NULL DEFAULT false,   -- 字体转曲，二期随 Ghostscript 管道启用
  page_count     integer     NOT NULL DEFAULT 1,
  size_bytes     bigint      NOT NULL DEFAULT 0,
  params         jsonb       NOT NULL DEFAULT '{}'::jsonb,
  error_code     text,
  error_message  text,
  requested_by   uuid,
  started_at     timestamptz,
  finished_at    timestamptz,
  duration_ms    integer,
  expires_at     timestamptz,   -- 导出件临时保留期，到期由 worker 删对象
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  created_by     uuid,
  deleted_at     timestamptz,
  CONSTRAINT ck_export_jobs_dpi CHECK (dpi BETWEEN 72 AND 1200)
);

COMMENT ON TABLE export_jobs IS '导出任务；一期 RGB PDF（resvg→PDF），二期 CMYK（Ghostscript+ICC）同表复用';

-- 索引理由：BullMQ 消费者取活 + 超时回收
CREATE INDEX IF NOT EXISTS idx_export_jobs_queue
  ON export_jobs (status, created_at) WHERE status IN ('queued', 'running');
-- 索引理由：设计详情页“导出历史”按版本列出
CREATE INDEX IF NOT EXISTS idx_export_jobs_design
  ON export_jobs (design_id, created_at DESC);
-- 索引理由：临时导出件清理，只扫有保留期的成功任务
CREATE INDEX IF NOT EXISTS idx_export_jobs_expiry
  ON export_jobs (expires_at) WHERE status = 'succeeded' AND expires_at IS NOT NULL;

-- TABLE: preflight_runs
CREATE TABLE IF NOT EXISTS preflight_runs (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id         uuid        NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  design_id      uuid        NOT NULL REFERENCES designs(id) ON DELETE CASCADE,
  version_id     uuid REFERENCES design_versions(id) ON DELETE SET NULL,
  export_job_id  uuid REFERENCES export_jobs(id) ON DELETE SET NULL,
  status         text        NOT NULL DEFAULT 'running'
                 CHECK (status IN ('running', 'passed', 'warning', 'failed', 'error')),
  engine_version text        NOT NULL DEFAULT '1',
  score          integer     NOT NULL DEFAULT 100,
  error_count    integer     NOT NULL DEFAULT 0,
  warning_count  integer     NOT NULL DEFAULT 0,
  summary        jsonb       NOT NULL DEFAULT '{}'::jsonb,
  started_at     timestamptz NOT NULL DEFAULT now(),
  finished_at    timestamptz,
  duration_ms    integer,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  created_by     uuid,
  deleted_at     timestamptz,
  CONSTRAINT ck_preflight_runs_score CHECK (score BETWEEN 0 AND 100)
);

COMMENT ON TABLE preflight_runs IS '印前检查运行记录：出血/分辨率/字体/色彩/安全区，一次运行聚合一次结论';

-- 索引理由：设计详情页取最近一次检查结论
CREATE INDEX IF NOT EXISTS idx_preflight_runs_design
  ON preflight_runs (design_id, created_at DESC);
-- 索引理由：导出前置检查按 export_job 反查
CREATE INDEX IF NOT EXISTS idx_preflight_runs_export
  ON preflight_runs (export_job_id) WHERE export_job_id IS NOT NULL;

-- TABLE: preflight_issues
CREATE TABLE IF NOT EXISTS preflight_issues (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id     uuid        NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  run_id     uuid        NOT NULL REFERENCES preflight_runs(id) ON DELETE CASCADE,
  severity   text        NOT NULL CHECK (severity IN ('error', 'warning', 'info')),
  rule_code  text        NOT NULL,   -- 如 IMG_LOW_DPI / BLEED_MISSING / FONT_NOT_EMBEDDED
  category   text        NOT NULL
             CHECK (category IN ('resolution', 'bleed', 'safe_area', 'font', 'color', 'overflow', 'link', 'other')),
  page_no    integer,
  element_id text,                   -- 引用 DesignDocument 内的元素 id，字符串，不建外键
  message    text        NOT NULL,
  suggestion text,
  bbox       jsonb,                  -- {x,y,w,h} 画布坐标，前端画红框定位
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid,
  deleted_at timestamptz
);

COMMENT ON TABLE preflight_issues IS '印前问题条目；element_id 指向 JSONB 文档内的元素，故意不做外键（元素不落表）';

-- 索引理由：报告页按严重级分组展示
CREATE INDEX IF NOT EXISTS idx_preflight_issues_run
  ON preflight_issues (run_id, severity, rule_code);
-- 索引理由：统计高频问题类型，指导规则阈值调优
CREATE INDEX IF NOT EXISTS idx_preflight_issues_rule ON preflight_issues (rule_code, created_at DESC);

-- =============================================================================
-- 模块 7 · template（模板库）
-- =============================================================================

-- TABLE: template_categories
CREATE TABLE IF NOT EXISTS template_categories (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id     uuid REFERENCES organizations(id) ON DELETE CASCADE,  -- NULL = 平台公共分类
  parent_id  uuid REFERENCES template_categories(id) ON DELETE CASCADE,
  name       text        NOT NULL,
  slug       text        NOT NULL,
  icon       text,
  sort_order integer     NOT NULL DEFAULT 0,
  is_active  boolean     NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid,
  deleted_at timestamptz
);

COMMENT ON TABLE template_categories IS '模板分类（海报/易拉宝/门头/灯箱/名片/画册…），org_id 为 NULL 时是平台公共分类';

-- 索引理由：公共分类 slug 唯一
CREATE UNIQUE INDEX IF NOT EXISTS uq_template_categories_global
  ON template_categories (slug) WHERE org_id IS NULL AND deleted_at IS NULL;
-- 索引理由：租户自定义分类在组织内 slug 唯一
CREATE UNIQUE INDEX IF NOT EXISTS uq_template_categories_org
  ON template_categories (org_id, slug) WHERE org_id IS NOT NULL AND deleted_at IS NULL;
-- 索引理由：分类树按父节点展开
CREATE INDEX IF NOT EXISTS idx_template_categories_parent
  ON template_categories (coalesce(org_id, '00000000-0000-0000-0000-000000000000'::uuid), parent_id, sort_order);

-- TABLE: template_tags
CREATE TABLE IF NOT EXISTS template_tags (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id      uuid REFERENCES organizations(id) ON DELETE CASCADE,  -- NULL = 平台标签
  name        text        NOT NULL,
  slug        text        NOT NULL,
  usage_count integer     NOT NULL DEFAULT 0,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid,
  deleted_at  timestamptz
);

COMMENT ON TABLE template_tags IS '模板标签字典；usage_count 由 worker 异步回写，避免写热点';

-- 索引理由：标签去重（平台与租户两套命名空间）
CREATE UNIQUE INDEX IF NOT EXISTS uq_template_tags_global
  ON template_tags (slug) WHERE org_id IS NULL AND deleted_at IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_template_tags_org
  ON template_tags (org_id, slug) WHERE org_id IS NOT NULL AND deleted_at IS NULL;
-- 索引理由：热门标签按使用次数倒序
CREATE INDEX IF NOT EXISTS idx_template_tags_hot ON template_tags (usage_count DESC);

-- TABLE: templates
CREATE TABLE IF NOT EXISTS templates (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id             uuid        NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  category_id        uuid REFERENCES template_categories(id) ON DELETE SET NULL,
  current_version_id uuid,   -- 跨模块（循环），约束在文末补齐
  thumbnail_file_id  uuid REFERENCES files(id) ON DELETE SET NULL,
  preview_file_id    uuid REFERENCES files(id) ON DELETE SET NULL,
  name               text        NOT NULL,
  description        text,
  kind               text        NOT NULL DEFAULT 'poster'
                     CHECK (kind IN ('poster', 'flyer', 'banner', 'rollup', 'doorhead', 'lightbox',
                                     'billboard', 'card', 'brochure', 'social', 'label', 'other')),
  width_mm           numeric(10,2) NOT NULL DEFAULT 210.00,
  height_mm          numeric(10,2) NOT NULL DEFAULT 297.00,
  dpi                integer     NOT NULL DEFAULT 300,
  color_mode         text        NOT NULL DEFAULT 'cmyk' CHECK (color_mode IN ('rgb', 'cmyk', 'gray')),
  status             text        NOT NULL DEFAULT 'draft'
                     CHECK (status IN ('draft', 'pending_review', 'published', 'rejected', 'archived')),
  visibility         text        NOT NULL DEFAULT 'public'
                     CHECK (visibility IN ('public', 'org', 'private')),
  current_version_no integer     NOT NULL DEFAULT 0,
  field_schema       jsonb       NOT NULL DEFAULT '[]'::jsonb,  -- 批量替换字段定义（Excel 列映射依据）
  tags               text[]      NOT NULL DEFAULT ARRAY[]::text[],
  author_id          uuid REFERENCES users(id) ON DELETE SET NULL,
  price              numeric(12,2) NOT NULL DEFAULT 0,
  currency           char(3)     NOT NULL DEFAULT 'CNY',
  is_paid            boolean     NOT NULL DEFAULT false,
  license_type       text        NOT NULL DEFAULT 'standard'
                     CHECK (license_type IN ('standard', 'extended', 'exclusive', 'editorial')),
  use_count          integer     NOT NULL DEFAULT 0,
  favorite_count     integer     NOT NULL DEFAULT 0,
  rating_avg         numeric(3,2) NOT NULL DEFAULT 0,
  published_at       timestamptz,
  metadata           jsonb       NOT NULL DEFAULT '{}'::jsonb,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  created_by         uuid,
  deleted_at         timestamptz,
  CONSTRAINT ck_templates_price CHECK (price >= 0),
  CONSTRAINT ck_templates_rating CHECK (rating_avg BETWEEN 0 AND 5)
);

COMMENT ON TABLE templates IS '模板主表；field_schema 定义可变字段，批量设计按它做 Excel 列映射';

-- 索引理由：模板库主查询——已发布 + 公开，按热度/时间排序
CREATE INDEX IF NOT EXISTS idx_templates_published
  ON templates (status, published_at DESC) WHERE deleted_at IS NULL AND status = 'published';
-- 索引理由：按分类浏览，附带热度排序
CREATE INDEX IF NOT EXISTS idx_templates_category
  ON templates (category_id, use_count DESC) WHERE deleted_at IS NULL;
-- 索引理由：租户私有模板列表
CREATE INDEX IF NOT EXISTS idx_templates_org
  ON templates (org_id, status, updated_at DESC) WHERE deleted_at IS NULL;
-- 索引理由：模板名 + 描述模糊搜索（ILIKE '%门店%'）
CREATE INDEX IF NOT EXISTS idx_templates_name_trgm
  ON templates USING gin (name gin_trgm_ops) WHERE deleted_at IS NULL;
-- 索引理由：标签筛选
CREATE INDEX IF NOT EXISTS idx_templates_tags ON templates USING gin (tags);
-- 索引理由：按画布尺寸/行业等特征筛选，走 JSONB 路径
CREATE INDEX IF NOT EXISTS idx_templates_metadata
  ON templates USING gin (metadata jsonb_path_ops);

-- TABLE: template_tag_links
CREATE TABLE IF NOT EXISTS template_tag_links (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id      uuid REFERENCES organizations(id) ON DELETE CASCADE,
  template_id uuid        NOT NULL REFERENCES templates(id) ON DELETE CASCADE,
  tag_id      uuid        NOT NULL REFERENCES template_tags(id) ON DELETE CASCADE,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid,
  deleted_at  timestamptz,
  CONSTRAINT uq_template_tag_links UNIQUE (template_id, tag_id)
);

COMMENT ON TABLE template_tag_links IS '模板-标签关联；反向索引支撑“按标签找模板”，避免在 templates 上做大数组更新';

-- 索引理由：按标签反查模板（列表页主路径）
CREATE INDEX IF NOT EXISTS idx_template_tag_links_tag
  ON template_tag_links (tag_id, template_id);

-- TABLE: template_versions
CREATE TABLE IF NOT EXISTS template_versions (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id         uuid        NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  template_id    uuid        NOT NULL REFERENCES templates(id) ON DELETE CASCADE,
  version_no     integer     NOT NULL,
  document       jsonb       NOT NULL,   -- 模板的 DesignDocument 快照
  schema_version integer     NOT NULL DEFAULT 1,
  content_hash   text,
  change_note    text,
  is_published   boolean     NOT NULL DEFAULT false,
  published_at   timestamptz,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  created_by     uuid,
  deleted_at     timestamptz,
  CONSTRAINT uq_template_versions_no UNIQUE (template_id, version_no),
  CONSTRAINT ck_template_versions_doc CHECK (jsonb_typeof(document) = 'object')
);

COMMENT ON TABLE template_versions IS '模板版本；已发布版本不可改，改模板即出新版本，历史设计仍可回溯到引用时的那一版';

-- 索引理由：模板详情的版本历史
CREATE INDEX IF NOT EXISTS idx_template_versions_template
  ON template_versions (template_id, version_no DESC);
-- 索引理由：JSONB 路径查询（按元素类型/字体统计模板）
CREATE INDEX IF NOT EXISTS idx_template_versions_doc_gin
  ON template_versions USING gin (document jsonb_path_ops);

-- TABLE: template_usages
CREATE TABLE IF NOT EXISTS template_usages (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id              uuid        NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  template_id         uuid        NOT NULL REFERENCES templates(id) ON DELETE CASCADE,
  template_version_id uuid REFERENCES template_versions(id) ON DELETE SET NULL,
  design_id           uuid REFERENCES designs(id) ON DELETE SET NULL,
  user_id             uuid REFERENCES users(id) ON DELETE SET NULL,
  action              text        NOT NULL DEFAULT 'use'
                      CHECK (action IN ('preview', 'use', 'duplicate', 'favorite', 'unfavorite')),
  source              text        NOT NULL DEFAULT 'web' CHECK (source IN ('web', 'api', 'batch', 'ai')),
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  created_by          uuid,
  deleted_at          timestamptz
);

COMMENT ON TABLE template_usages IS '模板使用埋点：计费分成（交易市场）、热度排序、作者结算都以此表为原始凭证';

-- 索引理由：模板热度统计（近 30 天使用次数）与作者结算
CREATE INDEX IF NOT EXISTS idx_template_usages_template
  ON template_usages (template_id, created_at DESC);
-- 索引理由：租户用量对账
CREATE INDEX IF NOT EXISTS idx_template_usages_org
  ON template_usages (org_id, created_at DESC);

-- =============================================================================
-- 模块 8 · asset（素材库）
-- =============================================================================

-- TABLE: asset_categories
CREATE TABLE IF NOT EXISTS asset_categories (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id     uuid REFERENCES organizations(id) ON DELETE CASCADE,  -- NULL = 平台公共
  parent_id  uuid REFERENCES asset_categories(id) ON DELETE CASCADE,
  name       text        NOT NULL,
  slug       text        NOT NULL,
  sort_order integer     NOT NULL DEFAULT 0,
  is_active  boolean     NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid,
  deleted_at timestamptz
);

COMMENT ON TABLE asset_categories IS '素材分类树（背景/图标/人物/纹理/矢量图形…）';

-- 索引理由：公共/租户两套 slug 命名空间各自唯一
CREATE UNIQUE INDEX IF NOT EXISTS uq_asset_categories_global
  ON asset_categories (slug) WHERE org_id IS NULL AND deleted_at IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_asset_categories_org
  ON asset_categories (org_id, slug) WHERE org_id IS NOT NULL AND deleted_at IS NULL;
-- 索引理由：分类树展开
CREATE INDEX IF NOT EXISTS idx_asset_categories_parent
  ON asset_categories (coalesce(org_id, '00000000-0000-0000-0000-000000000000'::uuid), parent_id, sort_order);

-- TABLE: asset_tags
CREATE TABLE IF NOT EXISTS asset_tags (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id      uuid REFERENCES organizations(id) ON DELETE CASCADE,
  name        text        NOT NULL,
  slug        text        NOT NULL,
  usage_count integer     NOT NULL DEFAULT 0,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid,
  deleted_at  timestamptz
);

COMMENT ON TABLE asset_tags IS '素材标签字典（含 AI 自动打标结果），与模板标签分表以免检索时互相污染';

-- 索引理由：标签去重
CREATE UNIQUE INDEX IF NOT EXISTS uq_asset_tags_global
  ON asset_tags (slug) WHERE org_id IS NULL AND deleted_at IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_asset_tags_org
  ON asset_tags (org_id, slug) WHERE org_id IS NOT NULL AND deleted_at IS NULL;

-- TABLE: assets
CREATE TABLE IF NOT EXISTS assets (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id           uuid        NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  category_id      uuid REFERENCES asset_categories(id) ON DELETE SET NULL,
  storage_file_id  uuid REFERENCES files(id) ON DELETE SET NULL,
  thumbnail_file_id uuid REFERENCES files(id) ON DELETE SET NULL,
  name             text        NOT NULL,
  description      text,
  kind             text        NOT NULL DEFAULT 'image'
                   CHECK (kind IN ('image', 'vector', 'icon', 'background', 'texture', 'mockup', 'pattern', 'template_part')),
  source           text        NOT NULL DEFAULT 'upload'
                   CHECK (source IN ('upload', 'ai', 'stock', 'marketplace', 'brand')),
  status           text        NOT NULL DEFAULT 'draft'
                   CHECK (status IN ('draft', 'pending_review', 'published', 'rejected', 'archived')),
  visibility       text        NOT NULL DEFAULT 'org' CHECK (visibility IN ('public', 'org', 'private')),
  license_type     text        NOT NULL DEFAULT 'org_internal'
                   CHECK (license_type IN ('org_internal', 'personal', 'commercial', 'extended', 'editorial', 'cc0')),
  price            numeric(12,2) NOT NULL DEFAULT 0,
  currency         char(3)     NOT NULL DEFAULT 'CNY',
  width            integer,
  height           integer,
  dpi              integer,
  color_space      text        CHECK (color_space IS NULL OR color_space IN ('srgb', 'cmyk', 'gray')),
  has_transparency boolean     NOT NULL DEFAULT false,
  is_ai_generated  boolean     NOT NULL DEFAULT false,
  ai_model_code    text,
  dominant_color   char(7),          -- 主色 #RRGGBB，颜色筛选与配色推荐用
  palette          jsonb,            -- ["#RRGGBB", ...] 调色板
  tags             text[]      NOT NULL DEFAULT ARRAY[]::text[],
  author_id        uuid REFERENCES users(id) ON DELETE SET NULL,
  download_count   integer     NOT NULL DEFAULT 0,
  favorite_count   integer     NOT NULL DEFAULT 0,
  metadata         jsonb       NOT NULL DEFAULT '{}'::jsonb,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  created_by       uuid,
  deleted_at       timestamptz,
  CONSTRAINT ck_assets_price CHECK (price >= 0),
  CONSTRAINT ck_assets_color CHECK (dominant_color IS NULL OR dominant_color ~ '^#[0-9A-Fa-f]{6}$')
);

COMMENT ON TABLE assets IS '素材主表；dominant_color/palette 由入库流水线抽取，支撑按色系筛选';

-- 索引理由：素材库默认浏览——已发布 + 公开，按热度倒序
CREATE INDEX IF NOT EXISTS idx_assets_published
  ON assets (status, download_count DESC) WHERE deleted_at IS NULL AND status = 'published';
-- 索引理由：租户素材（品牌内部资产）列表
CREATE INDEX IF NOT EXISTS idx_assets_org
  ON assets (org_id, status, created_at DESC) WHERE deleted_at IS NULL;
-- 索引理由：按色系筛选（dominant_color = '#FF0000'）命中率高，B-tree 足够
CREATE INDEX IF NOT EXISTS idx_assets_color
  ON assets (dominant_color, status) WHERE deleted_at IS NULL;
-- 索引理由：分类浏览
CREATE INDEX IF NOT EXISTS idx_assets_category
  ON assets (category_id, created_at DESC) WHERE deleted_at IS NULL;
-- 索引理由：素材名/描述模糊搜索
CREATE INDEX IF NOT EXISTS idx_assets_name_trgm
  ON assets USING gin (name gin_trgm_ops) WHERE deleted_at IS NULL;
-- 索引理由：标签包含查询（tags @> ARRAY['促销']）
CREATE INDEX IF NOT EXISTS idx_assets_tags ON assets USING gin (tags);
-- 索引理由：AI 生成素材溯源与合规审计
CREATE INDEX IF NOT EXISTS idx_assets_ai_generated
  ON assets (is_ai_generated, created_at DESC) WHERE is_ai_generated = true;

-- TABLE: asset_tag_links
CREATE TABLE IF NOT EXISTS asset_tag_links (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id     uuid REFERENCES organizations(id) ON DELETE CASCADE,
  asset_id   uuid        NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
  tag_id     uuid        NOT NULL REFERENCES asset_tags(id) ON DELETE CASCADE,
  confidence numeric(3,2),      -- AI 自动打标置信度，人工标签为 NULL
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid,
  deleted_at timestamptz,
  CONSTRAINT uq_asset_tag_links UNIQUE (asset_id, tag_id)
);

COMMENT ON TABLE asset_tag_links IS '素材-标签关联，带 AI 置信度；低于阈值的人工复核队列按 confidence 扫';

-- 索引理由：按标签反查素材
CREATE INDEX IF NOT EXISTS idx_asset_tag_links_tag ON asset_tag_links (tag_id, asset_id);
-- 索引理由：低置信度打标复核
CREATE INDEX IF NOT EXISTS idx_asset_tag_links_confidence
  ON asset_tag_links (confidence) WHERE confidence IS NOT NULL AND confidence < 0.70;

-- TABLE: asset_licenses
CREATE TABLE IF NOT EXISTS asset_licenses (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id      uuid        NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  asset_id    uuid        NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
  order_id    uuid,   -- 跨模块，约束在文末补齐
  user_id     uuid REFERENCES users(id) ON DELETE SET NULL,
  license_type text       NOT NULL
               CHECK (license_type IN ('org_internal', 'personal', 'commercial', 'extended', 'editorial')),
  seats       integer     NOT NULL DEFAULT 1,
  status      text        NOT NULL DEFAULT 'active'
              CHECK (status IN ('active', 'expired', 'revoked')),
  granted_at  timestamptz NOT NULL DEFAULT now(),
  expires_at  timestamptz,          -- NULL = 永久授权
  terms       jsonb       NOT NULL DEFAULT '{}'::jsonb,   -- 授权范围/地域/媒介
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid,
  deleted_at  timestamptz,
  CONSTRAINT ck_asset_licenses_seats CHECK (seats > 0)
);

COMMENT ON TABLE asset_licenses IS '素材授权记录；交易市场与法务追溯的凭证，一次购买一行，可多席位';

-- 索引理由：下载鉴权：查该组织对该素材是否有有效授权
CREATE INDEX IF NOT EXISTS idx_asset_licenses_org_asset
  ON asset_licenses (org_id, asset_id, status);
-- 索引理由：到期提醒与自动失效
CREATE INDEX IF NOT EXISTS idx_asset_licenses_expiry
  ON asset_licenses (expires_at) WHERE status = 'active' AND expires_at IS NOT NULL;

-- TABLE: asset_downloads
CREATE TABLE IF NOT EXISTS asset_downloads (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id     uuid        NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  asset_id   uuid        NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
  license_id uuid REFERENCES asset_licenses(id) ON DELETE SET NULL,
  user_id    uuid REFERENCES users(id) ON DELETE SET NULL,
  format     text        NOT NULL DEFAULT 'original',
  ip         inet,
  user_agent text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid,
  deleted_at timestamptz
);

COMMENT ON TABLE asset_downloads IS '素材下载流水；作者分成与“是否已下载”状态都查这张表';

-- 索引理由：素材详情页展示下载数趋势
CREATE INDEX IF NOT EXISTS idx_asset_downloads_asset
  ON asset_downloads (asset_id, created_at DESC);
-- 索引理由：组织内下载记录与重复下载判断
CREATE INDEX IF NOT EXISTS idx_asset_downloads_org_user
  ON asset_downloads (org_id, user_id, created_at DESC);

-- TABLE: asset_embeddings
CREATE TABLE IF NOT EXISTS asset_embeddings (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id      uuid        NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  asset_id    uuid        NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
  model_code  text        NOT NULL DEFAULT 'text-embedding-3-large',
  source_text text        NOT NULL,           -- 被向量化的文本（标题+标签+描述拼接）
  source_hash text        NOT NULL,           -- 文本指纹，内容没变就不重算
  embedding   vector(1536),                   -- pgvector，维度与模型绑定
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid,
  deleted_at  timestamptz,
  CONSTRAINT uq_asset_embeddings UNIQUE (asset_id, model_code)
);

COMMENT ON TABLE asset_embeddings IS '素材语义向量；一素材一模型一行，换模型即新增行，便于灰度与回滚';

-- 索引理由：语义搜索主路径，余弦距离；HNSW 参数 m=16/ef_construction=64 是 1536 维下的性价比取值
CREATE INDEX IF NOT EXISTS idx_asset_embeddings_hnsw
  ON asset_embeddings USING hnsw (embedding vector_cosine_ops)
  WITH (m = 16, ef_construction = 64);
-- 索引理由：增量重建——只处理文本指纹变化的素材（source_hash IS DISTINCT FROM 新值）
CREATE INDEX IF NOT EXISTS idx_asset_embeddings_hash ON asset_embeddings (asset_id, source_hash);
-- 索引理由：按组织隔离的向量检索（先 org_id 过滤再排序）
CREATE INDEX IF NOT EXISTS idx_asset_embeddings_org ON asset_embeddings (org_id, model_code);

-- =============================================================================
-- 模块 9 · project（项目与客户）
-- =============================================================================

-- TABLE: customers
CREATE TABLE IF NOT EXISTS customers (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id     uuid        NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name       text        NOT NULL,
  short_name text,
  industry   text,
  level      char(1)     NOT NULL DEFAULT 'B' CHECK (level IN ('A', 'B', 'C', 'D')),
  status     text        NOT NULL DEFAULT 'active'
             CHECK (status IN ('active', 'paused', 'churned')),
  owner_id   uuid REFERENCES users(id) ON DELETE SET NULL,
  source     text,
  tags       text[]      NOT NULL DEFAULT ARRAY[]::text[],
  note       text,
  metadata   jsonb       NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid,
  deleted_at timestamptz
);

COMMENT ON TABLE customers IS '客户（广告主）主体，组织级共享；与 projects 一对多';

-- 索引理由：同组织客户重名提示与精确查找；软删后可重建同名客户
CREATE INDEX IF NOT EXISTS idx_customers_org_name
  ON customers (org_id, lower(name)) WHERE deleted_at IS NULL;
-- 索引理由：客户列表按等级+更新时间排序（A 类客户优先）
CREATE INDEX IF NOT EXISTS idx_customers_org_level
  ON customers (org_id, level, updated_at DESC) WHERE deleted_at IS NULL;

-- TABLE: customer_contacts
CREATE TABLE IF NOT EXISTS customer_contacts (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id      uuid        NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  customer_id uuid        NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  name        text        NOT NULL,
  title       text,
  phone       text,
  email       text,
  wechat      text,
  is_primary  boolean     NOT NULL DEFAULT false,
  note        text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid,
  deleted_at  timestamptz
);

COMMENT ON TABLE customer_contacts IS '客户联系人；分享链接、审批通知的收件人来源';

-- 索引理由：客户详情页列出联系人，主联系人排前
CREATE INDEX IF NOT EXISTS idx_customer_contacts_customer
  ON customer_contacts (customer_id, is_primary DESC, created_at) WHERE deleted_at IS NULL;
-- 索引理由：每个客户最多一个主联系人（partial unique 强制）
CREATE UNIQUE INDEX IF NOT EXISTS uq_customer_contacts_primary
  ON customer_contacts (customer_id) WHERE is_primary = true AND deleted_at IS NULL;

-- TABLE: projects
CREATE TABLE IF NOT EXISTS projects (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id       uuid        NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  customer_id  uuid REFERENCES customers(id) ON DELETE SET NULL,
  brand_id     uuid,   -- 跨模块，约束在文末补齐
  name         text        NOT NULL,
  code         text,
  description  text,
  status       text        NOT NULL DEFAULT 'planning'
               CHECK (status IN ('planning', 'active', 'paused', 'delivered', 'archived')),
  owner_id     uuid REFERENCES users(id) ON DELETE SET NULL,
  start_at     timestamptz,
  due_at       timestamptz,
  delivered_at timestamptz,
  archived_at  timestamptz,
  progress     integer     NOT NULL DEFAULT 0,
  design_count integer     NOT NULL DEFAULT 0,
  budget       numeric(12,2),
  currency     char(3)     NOT NULL DEFAULT 'CNY',
  metadata     jsonb       NOT NULL DEFAULT '{}'::jsonb,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  created_by   uuid,
  deleted_at   timestamptz,
  CONSTRAINT ck_projects_progress CHECK (progress BETWEEN 0 AND 100),
  CONSTRAINT ck_projects_dates CHECK (due_at IS NULL OR start_at IS NULL OR due_at >= start_at),
  CONSTRAINT ck_projects_budget CHECK (budget IS NULL OR budget >= 0)
);

COMMENT ON TABLE projects IS '项目：一次广告交付活动的容器，聚合设计、成员、交付物、审批';

-- 索引理由：项目列表默认按状态+更新时间；partial 排除归档以缩小索引
CREATE INDEX IF NOT EXISTS idx_projects_org_status
  ON projects (org_id, status, updated_at DESC) WHERE deleted_at IS NULL;
-- 索引理由：客户详情页反查其项目
CREATE INDEX IF NOT EXISTS idx_projects_customer
  ON projects (customer_id, status) WHERE deleted_at IS NULL;
-- 索引理由：项目编号在组织内唯一（人工可读单号）
CREATE UNIQUE INDEX IF NOT EXISTS uq_projects_code
  ON projects (org_id, code) WHERE code IS NOT NULL AND deleted_at IS NULL;
-- 索引理由：交付排期看板按截止时间排序
CREATE INDEX IF NOT EXISTS idx_projects_due
  ON projects (org_id, due_at) WHERE deleted_at IS NULL AND status IN ('planning', 'active');

-- TABLE: project_members
CREATE TABLE IF NOT EXISTS project_members (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id     uuid        NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  project_id uuid        NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  user_id    uuid        NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role       text        NOT NULL DEFAULT 'designer'
             CHECK (role IN ('owner', 'designer', 'reviewer', 'viewer')),
  joined_at  timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid,
  deleted_at timestamptz,
  CONSTRAINT uq_project_members UNIQUE (project_id, user_id)
);

COMMENT ON TABLE project_members IS '项目成员；权限是“组织角色 ∩ 项目角色”，项目级只能收窄不能放大';

-- 索引理由：进入项目时校验当前用户是否成员（高频点查）
CREATE INDEX IF NOT EXISTS idx_project_members_user
  ON project_members (user_id, project_id);
-- 索引理由：项目成员管理页
CREATE INDEX IF NOT EXISTS idx_project_members_project
  ON project_members (project_id, role);

-- TABLE: project_deliverables
CREATE TABLE IF NOT EXISTS project_deliverables (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id       uuid        NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  project_id   uuid        NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  design_id    uuid REFERENCES designs(id) ON DELETE SET NULL,
  file_id      uuid REFERENCES files(id) ON DELETE SET NULL,
  name         text        NOT NULL,
  kind         text        NOT NULL DEFAULT 'design'
               CHECK (kind IN ('design', 'file', 'export', 'package')),
  status       text        NOT NULL DEFAULT 'pending'
               CHECK (status IN ('pending', 'submitted', 'approved', 'rejected', 'superseded')),
  version_no   integer,
  submitted_by uuid REFERENCES users(id) ON DELETE SET NULL,
  submitted_at timestamptz,
  approved_at  timestamptz,
  note         text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  created_by   uuid,
  deleted_at   timestamptz
);

COMMENT ON TABLE project_deliverables IS '交付物清单：项目结项、客户确认的对照表，一设计可多次提交多状态';

-- 索引理由：项目结项页按状态汇总交付物
CREATE INDEX IF NOT EXISTS idx_project_deliverables_project
  ON project_deliverables (project_id, status, created_at DESC);
-- 索引理由：设计反查它被哪些项目列为交付物
CREATE INDEX IF NOT EXISTS idx_project_deliverables_design
  ON project_deliverables (design_id) WHERE design_id IS NOT NULL;

-- =============================================================================
-- 模块 10 · collab（协作、评论与审批）
-- =============================================================================

-- TABLE: comments
CREATE TABLE IF NOT EXISTS comments (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id      uuid        NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  design_id   uuid        NOT NULL REFERENCES designs(id) ON DELETE CASCADE,
  version_id  uuid REFERENCES design_versions(id) ON DELETE SET NULL,
  parent_id   uuid REFERENCES comments(id) ON DELETE CASCADE,
  thread_id   uuid,                     -- 根评论 id，二级回复归到同一线程
  author_id   uuid REFERENCES users(id) ON DELETE SET NULL,
  body        text        NOT NULL,
  body_html   text,
  mentions    uuid[]      NOT NULL DEFAULT ARRAY[]::uuid[],
  page_id     text,                     -- DesignDocument 页面 id，字符串引用
  element_id  text,                     -- DesignDocument 元素 id，字符串引用（不建外键）
  anchor      jsonb,                    -- {x,y,w,h,zoom}：画布锚点，随画布尺寸变化由前端换算
  status      text        NOT NULL DEFAULT 'open'
              CHECK (status IN ('open', 'resolved', 'wontfix')),
  resolved_by uuid REFERENCES users(id) ON DELETE SET NULL,
  resolved_at timestamptz,
  edited_at   timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid,
  deleted_at  timestamptz
);

COMMENT ON TABLE comments IS '评论/批注；element_id 与 page_id 是 JSONB 文档内的字符串 id，故意不建外键，元素不落表';

-- 索引理由：打开设计时取全部批注，按线程+时间排序（画布按 element_id 匹配后才渲染气泡）
CREATE INDEX IF NOT EXISTS idx_comments_design
  ON comments (design_id, status, created_at) WHERE deleted_at IS NULL;
-- 索引理由：右侧批注面板按元素高亮，element_id 是字符串等值查询
CREATE INDEX IF NOT EXISTS idx_comments_element
  ON comments (design_id, element_id) WHERE element_id IS NOT NULL AND deleted_at IS NULL;
-- 索引理由：线程回复展开
CREATE INDEX IF NOT EXISTS idx_comments_thread ON comments (thread_id, created_at) WHERE thread_id IS NOT NULL;
-- 索引理由：@我 的消息聚合
CREATE INDEX IF NOT EXISTS idx_comments_mentions ON comments USING gin (mentions);

-- TABLE: reviews
CREATE TABLE IF NOT EXISTS reviews (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id        uuid        NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  design_id     uuid REFERENCES designs(id) ON DELETE SET NULL,
  version_id    uuid REFERENCES design_versions(id) ON DELETE SET NULL,
  project_id    uuid REFERENCES projects(id) ON DELETE SET NULL,
  title         text        NOT NULL,
  status        text        NOT NULL DEFAULT 'pending'
                CHECK (status IN ('pending', 'in_review', 'approved', 'rejected', 'canceled')),
  round         integer     NOT NULL DEFAULT 1,
  reviewer_id   uuid REFERENCES users(id) ON DELETE SET NULL,
  due_at        timestamptz,
  decided_at    timestamptz,
  decision_note text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  created_by    uuid,
  deleted_at    timestamptz,
  CONSTRAINT ck_reviews_round CHECK (round > 0)
);

COMMENT ON TABLE reviews IS '评审单：一张设计可多轮评审（round 递增），每轮独立结论';

-- 索引理由：待我评审队列（reviewer + 状态 + 截止时间）
CREATE INDEX IF NOT EXISTS idx_reviews_reviewer
  ON reviews (reviewer_id, status, due_at) WHERE deleted_at IS NULL;
-- 索引理由：设计详情页的评审历史
CREATE INDEX IF NOT EXISTS idx_reviews_design
  ON reviews (design_id, round DESC) WHERE deleted_at IS NULL;
-- 索引理由：项目看板汇总评审中条目
CREATE INDEX IF NOT EXISTS idx_reviews_project
  ON reviews (project_id, status) WHERE project_id IS NOT NULL AND deleted_at IS NULL;

-- TABLE: review_items
CREATE TABLE IF NOT EXISTS review_items (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id      uuid        NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  review_id   uuid        NOT NULL REFERENCES reviews(id) ON DELETE CASCADE,
  comment_id  uuid REFERENCES comments(id) ON DELETE SET NULL,
  page_no     integer,
  element_id  text,        -- 字符串引用文档内元素
  title       text        NOT NULL,
  severity    text        NOT NULL DEFAULT 'normal'
              CHECK (severity IN ('blocker', 'normal', 'minor')),
  status      text        NOT NULL DEFAULT 'open'
              CHECK (status IN ('open', 'fixed', 'wontfix', 'verified')),
  assignee_id uuid REFERENCES users(id) ON DELETE SET NULL,
  order_no    integer     NOT NULL DEFAULT 0,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid,
  deleted_at  timestamptz
);

COMMENT ON TABLE review_items IS '评审意见条目：可绑定评论形成“问题-修改-复核”闭环，是改稿留痕的核心';

-- 索引理由：评审单详情按严重级+序号列出意见
CREATE INDEX IF NOT EXISTS idx_review_items_review
  ON review_items (review_id, status, order_no) WHERE deleted_at IS NULL;
-- 索引理由：改稿人“分配给我的意见”队列
CREATE INDEX IF NOT EXISTS idx_review_items_assignee
  ON review_items (assignee_id, status) WHERE assignee_id IS NOT NULL AND deleted_at IS NULL;

-- TABLE: approvals
CREATE TABLE IF NOT EXISTS approvals (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id      uuid        NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  review_id   uuid REFERENCES reviews(id) ON DELETE SET NULL,
  design_id   uuid REFERENCES designs(id) ON DELETE SET NULL,
  version_id  uuid REFERENCES design_versions(id) ON DELETE SET NULL,
  approver_id uuid REFERENCES users(id) ON DELETE SET NULL,
  decision    text        NOT NULL
              CHECK (decision IN ('approved', 'rejected', 'changes_requested')),
  comment     text,
  decided_at  timestamptz NOT NULL DEFAULT now(),
  ip          inet,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid,
  deleted_at  timestamptz
);

COMMENT ON TABLE approvals IS '审批决定流水（不可改，只追加）；同一版本可被多人审批，最终态由业务规则归并';

-- 索引理由：设计/版本的审批时间线
CREATE INDEX IF NOT EXISTS idx_approvals_design
  ON approvals (design_id, decided_at DESC) WHERE deleted_at IS NULL;
-- 索引理由：评审单下的审批记录
CREATE INDEX IF NOT EXISTS idx_approvals_review
  ON approvals (review_id, decided_at) WHERE review_id IS NOT NULL;

-- TABLE: share_links
CREATE TABLE IF NOT EXISTS share_links (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id        uuid        NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  resource_type text        NOT NULL
                CHECK (resource_type IN ('design', 'project', 'review', 'export', 'template')),
  resource_id   uuid        NOT NULL,     -- 多态引用，不建外键，由应用层按 resource_type 解析
  token         text        NOT NULL,
  password_hash text,
  permission    text        NOT NULL DEFAULT 'view'
                CHECK (permission IN ('view', 'comment', 'download', 'approve')),
  audience      text        NOT NULL DEFAULT 'client' CHECK (audience IN ('client', 'public', 'internal')),
  client_email  text,
  expires_at    timestamptz,
  max_views     integer,
  view_count    integer     NOT NULL DEFAULT 0,
  last_viewed_at timestamptz,
  created_by    uuid REFERENCES users(id) ON DELETE SET NULL,
  revoked_at    timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  deleted_at    timestamptz,
  CONSTRAINT ck_share_links_views CHECK (max_views IS NULL OR view_count <= max_views)
);

COMMENT ON TABLE share_links IS '客户分享链接；token 是唯一访问凭据（仅存哈希亦可，但要支持重置，故存原文并限制读权限）';

-- 索引理由：GET /share-links/:token 的高频点查，必须唯一
CREATE UNIQUE INDEX IF NOT EXISTS uq_share_links_token ON share_links (token) WHERE revoked_at IS NULL;
-- 索引理由：资源详情页列出其分享链接
CREATE INDEX IF NOT EXISTS idx_share_links_resource
  ON share_links (org_id, resource_type, resource_id) WHERE deleted_at IS NULL;
-- 索引理由：过期链接清理与到期提醒
CREATE INDEX IF NOT EXISTS idx_share_links_expiry
  ON share_links (expires_at) WHERE revoked_at IS NULL AND expires_at IS NOT NULL;

-- TABLE: activity_logs
CREATE TABLE IF NOT EXISTS activity_logs (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id      uuid        NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  actor_id    uuid,
  actor_type  text        NOT NULL DEFAULT 'user'
              CHECK (actor_type IN ('user', 'api_key', 'system', 'client')),
  verb        text        NOT NULL,   -- created / updated / commented / approved / shared ...
  object_type text        NOT NULL,   -- design / project / comment / review ...
  object_id   uuid,
  design_id   uuid REFERENCES designs(id) ON DELETE SET NULL,
  project_id  uuid REFERENCES projects(id) ON DELETE SET NULL,
  summary     text,
  metadata    jsonb       NOT NULL DEFAULT '{}'::jsonb,
  ip          inet,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid,
  deleted_at  timestamptz
);

COMMENT ON TABLE activity_logs IS '租户内活动流（设计/项目时间线），面向用户展示；与 audit_logs 的区别是偏业务叙事、可读、可裁剪';

-- 索引理由：项目/设计详情页的时间线，按时间倒序取一页
CREATE INDEX IF NOT EXISTS idx_activity_logs_object
  ON activity_logs (org_id, object_type, object_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_activity_logs_design
  ON activity_logs (design_id, created_at DESC) WHERE design_id IS NOT NULL;
-- 索引理由：工作台「最近动态」按组织时间倒序取一页，不带对象维度
CREATE INDEX IF NOT EXISTS idx_activity_logs_org_recent
  ON activity_logs (org_id, created_at DESC);

-- =============================================================================
-- 模块 11 · brand（品牌中心）
-- =============================================================================

-- TABLE: brands
CREATE TABLE IF NOT EXISTS brands (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id              uuid        NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name                text        NOT NULL,
  slug                text        NOT NULL,
  description         text,
  logo_file_id        uuid REFERENCES files(id) ON DELETE SET NULL,
  guidelines_file_id  uuid REFERENCES files(id) ON DELETE SET NULL,
  website             text,
  industry            text,
  tone_of_voice       text,
  is_default          boolean     NOT NULL DEFAULT false,
  status              text        NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
  metadata            jsonb       NOT NULL DEFAULT '{}'::jsonb,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  created_by          uuid,
  deleted_at          timestamptz
);

COMMENT ON TABLE brands IS '品牌档案；AI 生成与模板套用时按 brand 取色板/字体/规范做约束';

-- 索引理由：组织内品牌 slug 唯一
CREATE UNIQUE INDEX IF NOT EXISTS uq_brands_org_slug
  ON brands (org_id, slug) WHERE deleted_at IS NULL;
-- 索引理由：每个组织最多一个默认品牌
CREATE UNIQUE INDEX IF NOT EXISTS uq_brands_default
  ON brands (org_id) WHERE is_default = true AND deleted_at IS NULL;

-- TABLE: brand_colors
CREATE TABLE IF NOT EXISTS brand_colors (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id     uuid        NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  brand_id   uuid        NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
  name       text        NOT NULL,
  hex        char(7)     NOT NULL,
  rgb_r      smallint, rgb_g smallint, rgb_b smallint,
  cmyk_c     numeric(5,2), cmyk_m numeric(5,2), cmyk_y numeric(5,2), cmyk_k numeric(5,2),
  pantone    text,
  role       text        NOT NULL DEFAULT 'primary'
             CHECK (role IN ('primary', 'secondary', 'accent', 'neutral', 'background', 'text')),
  usage_note text,
  sort_order integer     NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid,
  deleted_at timestamptz,
  CONSTRAINT ck_brand_colors_hex CHECK (hex ~ '^#[0-9A-Fa-f]{6}$'),
  CONSTRAINT ck_brand_colors_rgb CHECK (
    (rgb_r IS NULL AND rgb_g IS NULL AND rgb_b IS NULL) OR
    (rgb_r BETWEEN 0 AND 255 AND rgb_g BETWEEN 0 AND 255 AND rgb_b BETWEEN 0 AND 255))
);

COMMENT ON TABLE brand_colors IS '品牌标准色；RGB 与 CMYK 分列存储，印前转换以 CMYK 列为准，避免运行时换算漂移';

-- 索引理由：品牌中心按角色排序展示色板
CREATE INDEX IF NOT EXISTS idx_brand_colors_brand
  ON brand_colors (brand_id, role, sort_order) WHERE deleted_at IS NULL;

-- TABLE: brand_fonts
CREATE TABLE IF NOT EXISTS brand_fonts (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id         uuid        NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  brand_id       uuid        NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
  name           text        NOT NULL,
  family         text        NOT NULL,
  weight         integer     NOT NULL DEFAULT 400,
  style          text        NOT NULL DEFAULT 'normal' CHECK (style IN ('normal', 'italic')),
  file_id        uuid REFERENCES files(id) ON DELETE SET NULL,
  role           text        NOT NULL DEFAULT 'body'
                 CHECK (role IN ('heading', 'subheading', 'body', 'accent', 'logo')),
  license_note   text,       -- 商用授权说明：字体版权是强合规项
  fallback_stack text,
  is_variable    boolean     NOT NULL DEFAULT false,
  sort_order     integer     NOT NULL DEFAULT 0,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  created_by     uuid,
  deleted_at     timestamptz,
  CONSTRAINT ck_brand_fonts_weight CHECK (weight BETWEEN 100 AND 900)
);

COMMENT ON TABLE brand_fonts IS '品牌字体；license_note 必填（商用授权范围），导出转曲前据此判断是否允许嵌入';

-- 索引理由：品牌字体选择器按角色分组
CREATE INDEX IF NOT EXISTS idx_brand_fonts_brand
  ON brand_fonts (brand_id, role, sort_order) WHERE deleted_at IS NULL;

-- TABLE: brand_assets
CREATE TABLE IF NOT EXISTS brand_assets (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id     uuid        NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  brand_id   uuid        NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
  asset_id   uuid REFERENCES assets(id) ON DELETE SET NULL,
  file_id    uuid REFERENCES files(id) ON DELETE SET NULL,
  kind       text        NOT NULL DEFAULT 'logo'
             CHECK (kind IN ('logo', 'icon', 'pattern', 'photo', 'auxiliary_graphic', 'guideline')),
  variant    text        NOT NULL DEFAULT 'primary'
             CHECK (variant IN ('primary', 'mono', 'reverse', 'white', 'black', 'horizontal', 'vertical')),
  usage_note text,
  min_width_px integer,
  clear_space_ratio numeric(4,2),
  sort_order integer     NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid,
  deleted_at timestamptz
);

COMMENT ON TABLE brand_assets IS '品牌资产（LOGO 各变体、辅助图形、品牌图库），带最小尺寸与安全边距等使用约束';

-- 索引理由：AI 排版时按 kind+variant 精确挑 LOGO
CREATE INDEX IF NOT EXISTS idx_brand_assets_brand
  ON brand_assets (brand_id, kind, variant) WHERE deleted_at IS NULL;

-- TABLE: brand_rules
CREATE TABLE IF NOT EXISTS brand_rules (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id     uuid        NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  brand_id   uuid        NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
  rule_type  text        NOT NULL
             CHECK (rule_type IN ('color', 'font', 'logo', 'layout', 'spacing', 'imagery', 'forbidden', 'copy')),
  code       text        NOT NULL,
  title      text        NOT NULL,
  spec       jsonb       NOT NULL DEFAULT '{}'::jsonb,   -- 机器可校验的规则参数
  description text,
  severity   text        NOT NULL DEFAULT 'should' CHECK (severity IN ('must', 'should', 'may')),
  is_active  boolean     NOT NULL DEFAULT true,
  version    integer     NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid,
  deleted_at timestamptz
);

COMMENT ON TABLE brand_rules IS '品牌规范规则：spec 为机器可校验 JSONB（如 {maxColors:3,minContrast:4.5}），供设计校验器与 AI 提示词共用';

-- 索引理由：设计校验时按品牌取全部启用规则
CREATE INDEX IF NOT EXISTS idx_brand_rules_brand
  ON brand_rules (brand_id, rule_type) WHERE is_active = true AND deleted_at IS NULL;
-- 索引理由：规则码在品牌内唯一，便于灰度发布新版本
CREATE UNIQUE INDEX IF NOT EXISTS uq_brand_rules_code
  ON brand_rules (brand_id, code, version) WHERE deleted_at IS NULL;
-- 索引理由：按规则类型做 JSONB 条件查询（spec @> '{"maxColors":3}'）
CREATE INDEX IF NOT EXISTS idx_brand_rules_spec
  ON brand_rules USING gin (spec jsonb_path_ops);

-- =============================================================================
-- 模块 12 · ai（AI 中枢）
-- =============================================================================

-- TABLE: ai_models
CREATE TABLE IF NOT EXISTS ai_models (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id         uuid REFERENCES organizations(id) ON DELETE CASCADE,  -- NULL = 平台接入的公共模型
  code           text        NOT NULL,
  provider       text        NOT NULL,
  kind           text        NOT NULL
                 CHECK (kind IN ('text', 'image', 'embedding', 'matting', 'vision', 'rerank')),
  display_name   text        NOT NULL,
  model_version  text,
  context_window integer,
  max_output     integer,
  price_input    numeric(12,6) NOT NULL DEFAULT 0,   -- 每 1K token / 每张图
  price_output   numeric(12,6) NOT NULL DEFAULT 0,
  price_unit     text        NOT NULL DEFAULT '1k_tokens'
                 CHECK (price_unit IN ('1k_tokens', 'image', 'request', 'second')),
  capabilities   jsonb       NOT NULL DEFAULT '{}'::jsonb,
  config         jsonb       NOT NULL DEFAULT '{}'::jsonb,   -- 温度/尺寸/超时等调用默认值
  is_active      boolean     NOT NULL DEFAULT true,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  created_by     uuid,
  deleted_at     timestamptz
);

COMMENT ON TABLE ai_models IS '模型注册表与单价：成本核算、限流分级、供应商切换的唯一配置来源';

-- 索引理由：模型 code 是业务侧引用的稳定标识（任务、用量都存 code）
CREATE UNIQUE INDEX IF NOT EXISTS uq_ai_models_code
  ON ai_models (code) WHERE deleted_at IS NULL;
-- 索引理由：按能力选模型（如“找所有 is_active 的 image 模型”）
CREATE INDEX IF NOT EXISTS idx_ai_models_kind ON ai_models (kind, is_active) WHERE deleted_at IS NULL;

-- TABLE: ai_conversations
CREATE TABLE IF NOT EXISTS ai_conversations (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id          uuid        NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  user_id         uuid REFERENCES users(id) ON DELETE SET NULL,
  design_id       uuid REFERENCES designs(id) ON DELETE SET NULL,
  project_id      uuid REFERENCES projects(id) ON DELETE SET NULL,
  title           text,
  kind            text        NOT NULL DEFAULT 'chat'
                  CHECK (kind IN ('chat', 'design', 'copywriting', 'image', 'agent')),
  message_count   integer     NOT NULL DEFAULT 0,
  total_tokens    bigint      NOT NULL DEFAULT 0,
  last_message_at timestamptz,
  status          text        NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
  metadata        jsonb       NOT NULL DEFAULT '{}'::jsonb,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  created_by      uuid,
  deleted_at      timestamptz
);

COMMENT ON TABLE ai_conversations IS 'AI 会话：一次连续交互的容器，可绑定到设计（“改这句文案”）或项目';

-- 索引理由：AI 助手侧栏按用户列会话，最近活跃优先
CREATE INDEX IF NOT EXISTS idx_ai_conversations_user
  ON ai_conversations (org_id, user_id, last_message_at DESC) WHERE deleted_at IS NULL;
-- 索引理由：设计详情页回看该设计的 AI 对话
CREATE INDEX IF NOT EXISTS idx_ai_conversations_design
  ON ai_conversations (design_id) WHERE design_id IS NOT NULL AND deleted_at IS NULL;

-- TABLE: ai_messages
CREATE TABLE IF NOT EXISTS ai_messages (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id          uuid        NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  conversation_id uuid        NOT NULL REFERENCES ai_conversations(id) ON DELETE CASCADE,
  task_id         uuid,   -- 跨模块，约束在文末补齐
  role            text        NOT NULL CHECK (role IN ('system', 'user', 'assistant', 'tool')),
  content         text,
  content_json    jsonb,      -- 结构化输出（DesignSpec / 工具调用参数）
  model_code      text,
  tokens_in       integer     NOT NULL DEFAULT 0,
  tokens_out      integer     NOT NULL DEFAULT 0,
  latency_ms      integer,
  finish_reason   text,
  attachments     jsonb       NOT NULL DEFAULT '[]'::jsonb,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  created_by      uuid,
  deleted_at      timestamptz
);

COMMENT ON TABLE ai_messages IS '消息明细；content_json 存结构化产物，避免再从文本里正则提取 JSON';

-- 索引理由：会话详情按时间正序分页（游标）
CREATE INDEX IF NOT EXISTS idx_ai_messages_conversation
  ON ai_messages (conversation_id, created_at) WHERE deleted_at IS NULL;
-- 索引理由：任务与消息对账（哪条消息触发了哪个任务）
CREATE INDEX IF NOT EXISTS idx_ai_messages_task
  ON ai_messages (task_id) WHERE task_id IS NOT NULL;

-- TABLE: ai_tasks
CREATE TABLE IF NOT EXISTS ai_tasks (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id          uuid        NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  user_id         uuid REFERENCES users(id) ON DELETE SET NULL,
  conversation_id uuid REFERENCES ai_conversations(id) ON DELETE SET NULL,
  type            text        NOT NULL
                  CHECK (type IN ('design_generate', 'design_modify', 'copywriting', 'image_generate',
                                  'matting', 'embedding', 'semantic_search', 'preflight_ai')),
  status          text        NOT NULL DEFAULT 'queued'
                  CHECK (status IN ('queued', 'running', 'succeeded', 'failed', 'canceled', 'timeout')),
  progress        numeric(3,2) NOT NULL DEFAULT 0,   -- 0.00 ~ 1.00，轮询直接读，免去聚合
  priority        integer     NOT NULL DEFAULT 5,
  queue           text        NOT NULL DEFAULT 'ai.default',
  model_code      text,
  input           jsonb       NOT NULL DEFAULT '{}'::jsonb,
  steps           jsonb       NOT NULL DEFAULT '[]'::jsonb,  -- 步骤进度快照，GET /tasks/:id 直接返回
  result          jsonb,                                     -- {"design_id":..., "file_id":..., "spec":...}
  error           jsonb,                                     -- {"code":..., "message":..., "retryable":...}
  attempts        integer     NOT NULL DEFAULT 0,
  max_attempts    integer     NOT NULL DEFAULT 3,
  tokens_in       bigint      NOT NULL DEFAULT 0,
  tokens_out      bigint      NOT NULL DEFAULT 0,
  cost            numeric(12,4) NOT NULL DEFAULT 0,
  currency        char(3)     NOT NULL DEFAULT 'CNY',
  duration_ms     integer,
  idempotency_key text,
  started_at      timestamptz,
  finished_at     timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  created_by      uuid,
  deleted_at      timestamptz,
  CONSTRAINT ck_ai_tasks_progress CHECK (progress >= 0 AND progress <= 1),
  CONSTRAINT ck_ai_tasks_attempts CHECK (attempts >= 0 AND max_attempts > 0)
);

COMMENT ON TABLE ai_tasks IS 'AI 任务（异步）：/tasks/:id 轮询与 Webhook 回调的统一载体；steps 为进度快照，明细在 ai_task_steps';

-- 索引理由：队列取活与任务列表共用——(org_id, type, status) 覆盖租户+类型+状态筛选，尾部 created_at 支撑排序分页
CREATE INDEX IF NOT EXISTS idx_ai_tasks_org_type_status
  ON ai_tasks (org_id, type, status, created_at DESC) WHERE deleted_at IS NULL;
-- 索引理由：跨租户 worker 取活：按 queue+status+priority，SKIP LOCKED 并发消费
CREATE INDEX IF NOT EXISTS idx_ai_tasks_queue
  ON ai_tasks (queue, status, priority, created_at) WHERE status IN ('queued', 'running');
-- 索引理由：幂等：同一 Idempotency-Key 只建一个任务
CREATE UNIQUE INDEX IF NOT EXISTS uq_ai_tasks_idempotency
  ON ai_tasks (org_id, idempotency_key) WHERE idempotency_key IS NOT NULL AND deleted_at IS NULL;
-- 索引理由：超时任务巡检（running 且 started_at 过久）
CREATE INDEX IF NOT EXISTS idx_ai_tasks_running
  ON ai_tasks (started_at) WHERE status = 'running';
-- 索引理由：按产物反查任务（result @> '{"design_id":"..."}'），支撑“这张图是哪次生成带来的”追溯
CREATE INDEX IF NOT EXISTS idx_ai_tasks_result
  ON ai_tasks USING gin (result jsonb_path_ops) WHERE result IS NOT NULL;

-- TABLE: ai_task_steps
CREATE TABLE IF NOT EXISTS ai_task_steps (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id        uuid        NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  task_id       uuid        NOT NULL REFERENCES ai_tasks(id) ON DELETE CASCADE,
  step_no       integer     NOT NULL,
  name          text        NOT NULL,     -- plan / retrieve / generate / validate / render / persist
  status        text        NOT NULL DEFAULT 'pending'
                CHECK (status IN ('pending', 'running', 'succeeded', 'failed', 'skipped')),
  model_code    text,
  input         jsonb       NOT NULL DEFAULT '{}'::jsonb,
  output        jsonb,
  tokens_in     bigint      NOT NULL DEFAULT 0,
  tokens_out    bigint      NOT NULL DEFAULT 0,
  cost          numeric(12,4) NOT NULL DEFAULT 0,
  duration_ms   integer,
  error_message text,
  started_at    timestamptz,
  finished_at   timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  created_by    uuid,
  deleted_at    timestamptz,
  CONSTRAINT uq_ai_task_steps UNIQUE (task_id, step_no)
);

COMMENT ON TABLE ai_task_steps IS '任务步骤链：把一次文生设计拆成可观测的 N 步，定位“慢在哪一步、贵在哪一步”';

-- 索引理由：任务详情页按步骤序展示
CREATE INDEX IF NOT EXISTS idx_ai_task_steps_task
  ON ai_task_steps (task_id, step_no) WHERE deleted_at IS NULL;

-- TABLE: ai_usage_records
-- 按月 RANGE(created_at) 分区，分区子表在第 7 节创建
CREATE TABLE IF NOT EXISTS ai_usage_records (
  id          uuid        NOT NULL DEFAULT gen_random_uuid(),
  org_id      uuid        NOT NULL,
  user_id     uuid,
  task_id     uuid,
  model_code  text        NOT NULL,
  kind        text        NOT NULL
              CHECK (kind IN ('text', 'image', 'embedding', 'matting', 'vision', 'rerank')),
  tokens_in   bigint      NOT NULL DEFAULT 0,
  tokens_out  bigint      NOT NULL DEFAULT 0,
  image_count integer     NOT NULL DEFAULT 0,
  cost        numeric(12,4) NOT NULL DEFAULT 0,
  currency    char(3)     NOT NULL DEFAULT 'CNY',
  status      text        NOT NULL DEFAULT 'succeeded'
              CHECK (status IN ('succeeded', 'failed', 'partial')),
  metadata    jsonb       NOT NULL DEFAULT '{}'::jsonb,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid,
  deleted_at  timestamptz,
  PRIMARY KEY (id, created_at)
) PARTITION BY RANGE (created_at);

COMMENT ON TABLE ai_usage_records IS 'AI 用量流水（按月分区）：计费、配额扣减、成本归集的唯一账本；不建外键以保写入吞吐';

-- 索引理由：按组织+月份对账（计费出账的主查询），BRIN 之外再建 B-tree 复合索引
CREATE INDEX IF NOT EXISTS idx_ai_usage_records_org_time
  ON ai_usage_records (org_id, created_at);
CREATE INDEX IF NOT EXISTS idx_ai_usage_records_task
  ON ai_usage_records (task_id) WHERE task_id IS NOT NULL;
-- 索引理由：时序扫描聚合（成本日报），BRIN 在只追加的分区表上体积约为 B-tree 的 1/100
CREATE INDEX IF NOT EXISTS idx_ai_usage_records_brin
  ON ai_usage_records USING brin (created_at) WITH (pages_per_range = 64);

-- =============================================================================
-- 模块 13 · batch（批量设计）
-- =============================================================================

-- TABLE: batch_datasets
CREATE TABLE IF NOT EXISTS batch_datasets (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id      uuid        NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  file_id     uuid REFERENCES files(id) ON DELETE SET NULL,
  name        text        NOT NULL,
  description text,
  source_type text        NOT NULL DEFAULT 'excel'
              CHECK (source_type IN ('excel', 'csv', 'manual', 'api')),
  row_count   integer     NOT NULL DEFAULT 0,
  columns     jsonb       NOT NULL DEFAULT '[]'::jsonb,  -- [{key,label,type,sample}]
  mapping     jsonb       NOT NULL DEFAULT '{}'::jsonb,  -- 模板字段 → 数据列
  status      text        NOT NULL DEFAULT 'ready'
              CHECK (status IN ('draft', 'parsing', 'ready', 'error')),
  parse_error text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid,
  deleted_at  timestamptz
);

COMMENT ON TABLE batch_datasets IS '批量数据源：一次 Excel 导入一行，columns/mapping 决定字段映射关系';

-- 索引理由：批量设计页的数据源列表
CREATE INDEX IF NOT EXISTS idx_batch_datasets_org
  ON batch_datasets (org_id, created_at DESC) WHERE deleted_at IS NULL;

-- TABLE: batch_jobs
CREATE TABLE IF NOT EXISTS batch_jobs (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id              uuid        NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  dataset_id          uuid REFERENCES batch_datasets(id) ON DELETE SET NULL,
  template_id         uuid REFERENCES templates(id) ON DELETE SET NULL,
  template_version_id uuid REFERENCES template_versions(id) ON DELETE SET NULL,
  project_id          uuid REFERENCES projects(id) ON DELETE SET NULL,
  folder_id           uuid REFERENCES design_folders(id) ON DELETE SET NULL,
  name                text        NOT NULL,
  status              text        NOT NULL DEFAULT 'draft'
                      CHECK (status IN ('draft', 'queued', 'running', 'paused', 'succeeded',
                                        'partial', 'failed', 'canceled')),
  total_count         integer     NOT NULL DEFAULT 0,
  success_count       integer     NOT NULL DEFAULT 0,
  failed_count        integer     NOT NULL DEFAULT 0,
  skipped_count       integer     NOT NULL DEFAULT 0,
  concurrency         integer     NOT NULL DEFAULT 2,
  output_format       text        NOT NULL DEFAULT 'pdf'
                      CHECK (output_format IN ('pdf', 'png', 'jpg', 'svg', 'design_only')),
  naming_rule         text,       -- 如 {门店名称}_{城市}
  auto_export         boolean     NOT NULL DEFAULT true,
  zip_file_id         uuid REFERENCES files(id) ON DELETE SET NULL,
  error_message       text,
  started_at          timestamptz,
  finished_at         timestamptz,
  requested_by        uuid,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  created_by          uuid,
  deleted_at          timestamptz,
  CONSTRAINT ck_batch_jobs_counts CHECK (total_count >= 0 AND success_count >= 0 AND failed_count >= 0),
  CONSTRAINT ck_batch_jobs_concurrency CHECK (concurrency BETWEEN 1 AND 16)
);

COMMENT ON TABLE batch_jobs IS '批量作业：模板 + 数据源 + 命名规则，产出 N 张设计与打包导出件';

-- 索引理由：队列取活与进度轮询
CREATE INDEX IF NOT EXISTS idx_batch_jobs_queue
  ON batch_jobs (status, created_at) WHERE status IN ('queued', 'running');
CREATE INDEX IF NOT EXISTS idx_batch_jobs_org
  ON batch_jobs (org_id, created_at DESC) WHERE deleted_at IS NULL;

-- TABLE: batch_items
CREATE TABLE IF NOT EXISTS batch_items (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id        uuid        NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  job_id        uuid        NOT NULL REFERENCES batch_jobs(id) ON DELETE CASCADE,
  row_no        integer     NOT NULL,
  row_data      jsonb       NOT NULL DEFAULT '{}'::jsonb,   -- 该行 Excel 原始值（含变量替换结果）
  status        text        NOT NULL DEFAULT 'pending'
                CHECK (status IN ('pending', 'running', 'succeeded', 'failed', 'skipped')),
  design_id     uuid REFERENCES designs(id) ON DELETE SET NULL,
  export_job_id uuid REFERENCES export_jobs(id) ON DELETE SET NULL,
  file_id       uuid REFERENCES files(id) ON DELETE SET NULL,
  attempts      integer     NOT NULL DEFAULT 0,
  duration_ms   integer,
  error_message text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  created_by    uuid,
  deleted_at    timestamptz,
  CONSTRAINT uq_batch_items UNIQUE (job_id, row_no),
  CONSTRAINT ck_batch_items_row CHECK (row_no > 0)
);

COMMENT ON TABLE batch_items IS '批量明细：一行一条，独立重试；失败不阻断整批，支持“仅重跑失败项”';

-- 索引理由：作业详情分页 + 按状态筛选失败项
CREATE INDEX IF NOT EXISTS idx_batch_items_job
  ON batch_items (job_id, status, row_no) WHERE deleted_at IS NULL;
-- 索引理由：批量产出的设计反查所属批次
CREATE INDEX IF NOT EXISTS idx_batch_items_design
  ON batch_items (design_id) WHERE design_id IS NOT NULL;

-- =============================================================================
-- 模块 14 · openapi（开放平台）
-- =============================================================================

-- TABLE: api_apps
CREATE TABLE IF NOT EXISTS api_apps (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id             uuid        NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name               text        NOT NULL,
  description        text,
  client_id          text        NOT NULL,
  client_secret_hash text        NOT NULL,
  scopes             text[]      NOT NULL DEFAULT ARRAY[]::text[],
  status             text        NOT NULL DEFAULT 'active'
                     CHECK (status IN ('active', 'suspended', 'disabled')),
  owner_id           uuid REFERENCES users(id) ON DELETE SET NULL,
  rate_limit_per_min integer     NOT NULL DEFAULT 600,
  ip_whitelist       inet[],
  webhook_url        text,
  metadata           jsonb       NOT NULL DEFAULT '{}'::jsonb,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  created_by         uuid,
  deleted_at         timestamptz,
  CONSTRAINT ck_api_apps_rate CHECK (rate_limit_per_min > 0)
);

COMMENT ON TABLE api_apps IS '第三方应用（OAuth client）；一个应用可签发多个 API Key，限流与 scope 在应用层设定';

-- 索引理由：鉴权时按 client_id 精确查找
CREATE UNIQUE INDEX IF NOT EXISTS uq_api_apps_client_id
  ON api_apps (client_id) WHERE deleted_at IS NULL;
-- 索引理由：开放平台控制台列出本组织应用
CREATE INDEX IF NOT EXISTS idx_api_apps_org
  ON api_apps (org_id, status) WHERE deleted_at IS NULL;

-- TABLE: api_keys
CREATE TABLE IF NOT EXISTS api_keys (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id             uuid        NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  app_id             uuid REFERENCES api_apps(id) ON DELETE CASCADE,
  name               text        NOT NULL,
  key_prefix         text        NOT NULL,     -- ak_live_xxx 前 12 字符，用于列表展示
  key_hash           text        NOT NULL,     -- SHA-256(完整 key)，原文只在创建时返回一次
  scopes             text[]      NOT NULL DEFAULT ARRAY[]::text[],
  rate_limit_per_min integer,
  status             text        NOT NULL DEFAULT 'active'
                     CHECK (status IN ('active', 'revoked', 'expired')),
  expires_at         timestamptz,
  last_used_at       timestamptz,
  revoked_at         timestamptz,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  created_by         uuid,
  deleted_at         timestamptz
);

COMMENT ON TABLE api_keys IS 'API Key：只存哈希，鉴权走 Redis 缓存（key_hash → org/app/scopes），回源率极低';

-- 索引理由：每个请求都按 key_hash 校验，必须唯一且命中缓存
CREATE UNIQUE INDEX IF NOT EXISTS uq_api_keys_hash ON api_keys (key_hash);
-- 索引理由：控制台按应用列出密钥
CREATE INDEX IF NOT EXISTS idx_api_keys_app
  ON api_keys (app_id, status) WHERE deleted_at IS NULL;
-- 索引理由：长期未使用的密钥巡检
CREATE INDEX IF NOT EXISTS idx_api_keys_last_used
  ON api_keys (last_used_at NULLS FIRST) WHERE status = 'active';

-- TABLE: api_logs
-- 按月 RANGE(created_at) 分区，分区子表在第 7 节创建
CREATE TABLE IF NOT EXISTS api_logs (
  id             uuid        NOT NULL DEFAULT gen_random_uuid(),
  org_id         uuid        NOT NULL,
  app_id         uuid,
  api_key_id     uuid,
  method         text        NOT NULL,
  path           text        NOT NULL,
  route_template text,                   -- /api/v1/designs/:id，聚合统计按它分组
  status_code    integer     NOT NULL,
  latency_ms     integer     NOT NULL DEFAULT 0,
  request_id     text,
  ip             inet,
  user_agent     text,
  request_bytes  integer     NOT NULL DEFAULT 0,
  response_bytes integer     NOT NULL DEFAULT 0,
  error_code     text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  created_by     uuid,
  deleted_at     timestamptz,
  PRIMARY KEY (id, created_at)
) PARTITION BY RANGE (created_at);

COMMENT ON TABLE api_logs IS '开放平台调用日志（按月分区）：限流统计、计费计量、故障排查；不建外键以保写入吞吐';

-- 索引理由：按应用查调用明细与错误率（控制台“调用日志”页）
CREATE INDEX IF NOT EXISTS idx_api_logs_app_time ON api_logs (app_id, created_at DESC);
-- 索引理由：按组织出账单与用量看板
CREATE INDEX IF NOT EXISTS idx_api_logs_org_time ON api_logs (org_id, created_at DESC);
-- 索引理由：慢请求与 5xx 排查，partial 让索引只覆盖异常行
CREATE INDEX IF NOT EXISTS idx_api_logs_errors
  ON api_logs (status_code, created_at DESC) WHERE status_code >= 400;
-- 索引理由：分布式追踪串联（request_id 精确查）
CREATE INDEX IF NOT EXISTS idx_api_logs_request_id
  ON api_logs (request_id) WHERE request_id IS NOT NULL;

-- TABLE: webhooks
CREATE TABLE IF NOT EXISTS webhooks (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id         uuid        NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  app_id         uuid REFERENCES api_apps(id) ON DELETE CASCADE,
  url            text        NOT NULL,
  description    text,
  secret_enc     text        NOT NULL,        -- 签名密钥密文，用于 X-Artverse-Signature
  events         text[]      NOT NULL DEFAULT ARRAY[]::text[],   -- design.created / export.succeeded ...
  status         text        NOT NULL DEFAULT 'active'
                 CHECK (status IN ('active', 'paused', 'disabled')),
  max_retries    integer     NOT NULL DEFAULT 8,
  failure_count  integer     NOT NULL DEFAULT 0,
  last_success_at timestamptz,
  last_failure_at timestamptz,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  created_by     uuid,
  deleted_at     timestamptz,
  CONSTRAINT ck_webhooks_url CHECK (url ~ '^https?://')
);

COMMENT ON TABLE webhooks IS 'Webhook 订阅；events 用 GIN 索引支撑“该事件要投递给谁”的反查';

-- 索引理由：事件分发时按 events 数组包含查询（events @> ARRAY['design.created']）
CREATE INDEX IF NOT EXISTS idx_webhooks_events
  ON webhooks USING gin (events) WHERE status = 'active' AND deleted_at IS NULL;
-- 索引理由：控制台按组织列出订阅
CREATE INDEX IF NOT EXISTS idx_webhooks_org
  ON webhooks (org_id, status) WHERE deleted_at IS NULL;
-- 索引理由：连续失败自动熔断的巡检
CREATE INDEX IF NOT EXISTS idx_webhooks_failing
  ON webhooks (failure_count DESC) WHERE status = 'active' AND failure_count > 0;

-- TABLE: webhook_deliveries
CREATE TABLE IF NOT EXISTS webhook_deliveries (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id          uuid        NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  webhook_id      uuid        NOT NULL REFERENCES webhooks(id) ON DELETE CASCADE,
  event_id        uuid        NOT NULL DEFAULT gen_random_uuid(),
  event           text        NOT NULL,
  payload         jsonb       NOT NULL DEFAULT '{}'::jsonb,
  status          text        NOT NULL DEFAULT 'pending'
                  CHECK (status IN ('pending', 'delivering', 'succeeded', 'failed', 'dlq')),
  attempts        integer     NOT NULL DEFAULT 0,
  max_attempts    integer     NOT NULL DEFAULT 8,
  response_status integer,
  response_body   text,
  error_message   text,
  duration_ms     integer,
  next_retry_at   timestamptz,
  delivered_at    timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  created_by      uuid,
  deleted_at      timestamptz,
  CONSTRAINT uq_webhook_deliveries UNIQUE (webhook_id, event_id)
);

COMMENT ON TABLE webhook_deliveries IS '投递记录：至少一次语义，event_id 幂等，重试走 next_retry_at 指数退避';

-- 索引理由：投递队列取活（到点重试），partial 只索引待投递行避免膨胀
CREATE INDEX IF NOT EXISTS idx_webhook_deliveries_pending
  ON webhook_deliveries (next_retry_at) WHERE status IN ('pending', 'failed');
-- 索引理由：订阅详情页查看投递历史与失败率
CREATE INDEX IF NOT EXISTS idx_webhook_deliveries_webhook
  ON webhook_deliveries (webhook_id, created_at DESC);
-- 索引理由：死信队列人工重放
CREATE INDEX IF NOT EXISTS idx_webhook_deliveries_dlq
  ON webhook_deliveries (created_at DESC) WHERE status = 'dlq';

-- =============================================================================
-- 模块 15 · billing（订阅、计费与配额）
-- =============================================================================

-- TABLE: plans
CREATE TABLE IF NOT EXISTS plans (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code          text        NOT NULL,
  name          text        NOT NULL,
  description   text,
  price_monthly numeric(12,2) NOT NULL DEFAULT 0,
  price_yearly  numeric(12,2) NOT NULL DEFAULT 0,
  currency      char(3)     NOT NULL DEFAULT 'CNY',
  seat_limit    integer     NOT NULL DEFAULT 3,
  storage_bytes bigint      NOT NULL DEFAULT 5368709120,
  ai_credits    bigint      NOT NULL DEFAULT 0,     -- 每账期 AI 点数
  export_limit  bigint      NOT NULL DEFAULT 0,     -- 每账期导出次数，0 = 不限
  features      jsonb       NOT NULL DEFAULT '{}'::jsonb,
  limits        jsonb       NOT NULL DEFAULT '{}'::jsonb,
  is_public     boolean     NOT NULL DEFAULT true,
  is_active     boolean     NOT NULL DEFAULT true,
  sort_order    integer     NOT NULL DEFAULT 0,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  created_by    uuid,
  deleted_at    timestamptz,
  CONSTRAINT ck_plans_price CHECK (price_monthly >= 0 AND price_yearly >= 0),
  CONSTRAINT ck_plans_seats CHECK (seat_limit > 0)
);

COMMENT ON TABLE plans IS '套餐（全局表）：free/pro/team/enterprise；配额单位统一 bigint，前端自行换算 GB/万次';

-- 索引理由：套餐按 code 引用，全局唯一
CREATE UNIQUE INDEX IF NOT EXISTS uq_plans_code ON plans (code) WHERE deleted_at IS NULL;
-- 索引理由：定价页按排序展示在售套餐
CREATE INDEX IF NOT EXISTS idx_plans_public
  ON plans (sort_order) WHERE is_public = true AND is_active = true;

-- TABLE: subscriptions
CREATE TABLE IF NOT EXISTS subscriptions (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id                 uuid        NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  plan_id                uuid        NOT NULL REFERENCES plans(id) ON DELETE RESTRICT,
  status                 text        NOT NULL DEFAULT 'trialing'
                         CHECK (status IN ('trialing', 'active', 'past_due', 'canceled', 'expired')),
  billing_cycle          text        NOT NULL DEFAULT 'monthly'
                         CHECK (billing_cycle IN ('monthly', 'yearly', 'none')),
  seats                  integer     NOT NULL DEFAULT 1,
  current_period_start   timestamptz NOT NULL DEFAULT now(),
  current_period_end     timestamptz NOT NULL DEFAULT (now() + interval '1 month'),
  trial_end              timestamptz,
  cancel_at_period_end   boolean     NOT NULL DEFAULT false,
  canceled_at            timestamptz,
  external_subscription_id text,      -- 支付渠道侧订阅号
  metadata               jsonb       NOT NULL DEFAULT '{}'::jsonb,
  created_at             timestamptz NOT NULL DEFAULT now(),
  updated_at             timestamptz NOT NULL DEFAULT now(),
  created_by             uuid,
  deleted_at             timestamptz,
  CONSTRAINT ck_subscriptions_seats CHECK (seats > 0),
  CONSTRAINT ck_subscriptions_period CHECK (current_period_end > current_period_start)
);

COMMENT ON TABLE subscriptions IS '组织订阅：一个组织同一时刻只有一条生效订阅（partial unique 强制），历史记录保留';

-- 索引理由：每个组织最多一条生效订阅，防止并发下单写出两条 active
CREATE UNIQUE INDEX IF NOT EXISTS uq_subscriptions_active
  ON subscriptions (org_id)
  WHERE status IN ('trialing', 'active', 'past_due') AND deleted_at IS NULL;
-- 索引理由：到期续费与宽限期降级扫描
CREATE INDEX IF NOT EXISTS idx_subscriptions_renewal
  ON subscriptions (current_period_end) WHERE status IN ('trialing', 'active');
-- 索引理由：渠道对账
CREATE INDEX IF NOT EXISTS idx_subscriptions_external
  ON subscriptions (external_subscription_id) WHERE external_subscription_id IS NOT NULL;

-- TABLE: orders
CREATE TABLE IF NOT EXISTS orders (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id          uuid        NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  subscription_id uuid REFERENCES subscriptions(id) ON DELETE SET NULL,
  plan_id         uuid REFERENCES plans(id) ON DELETE SET NULL,
  order_no        text        NOT NULL,
  type            text        NOT NULL DEFAULT 'subscription'
                  CHECK (type IN ('subscription', 'recharge', 'one_time', 'marketplace', 'refund')),
  amount          numeric(12,2) NOT NULL DEFAULT 0,
  discount_amount numeric(12,2) NOT NULL DEFAULT 0,
  tax_amount      numeric(12,2) NOT NULL DEFAULT 0,
  total_amount    numeric(12,2) NOT NULL DEFAULT 0,
  currency        char(3)     NOT NULL DEFAULT 'CNY',
  status          text        NOT NULL DEFAULT 'pending'
                  CHECK (status IN ('pending', 'paid', 'failed', 'refunded', 'partially_refunded', 'canceled')),
  payment_method  text,
  payment_channel text,
  external_trade_no text,
  paid_at         timestamptz,
  refunded_amount numeric(12,2) NOT NULL DEFAULT 0,
  invoice_url     text,
  metadata        jsonb       NOT NULL DEFAULT '{}'::jsonb,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  created_by      uuid,
  deleted_at      timestamptz,
  CONSTRAINT ck_orders_amount CHECK (amount >= 0 AND discount_amount >= 0 AND tax_amount >= 0),
  CONSTRAINT ck_orders_refund CHECK (refunded_amount >= 0 AND refunded_amount <= total_amount)
);

COMMENT ON TABLE orders IS '订单：金额拆四项（原价/折扣/税/应付），退款另记 refunded_amount，不改原始金额';

-- 索引理由：订单号对外可见（客服查单），全局唯一
CREATE UNIQUE INDEX IF NOT EXISTS uq_orders_no ON orders (order_no);
-- 索引理由：组织账单列表按时间倒序
CREATE INDEX IF NOT EXISTS idx_orders_org
  ON orders (org_id, created_at DESC) WHERE deleted_at IS NULL;
-- 索引理由：支付回调按渠道单号幂等落库
CREATE UNIQUE INDEX IF NOT EXISTS uq_orders_external_trade
  ON orders (payment_channel, external_trade_no) WHERE external_trade_no IS NOT NULL;
-- 索引理由：待支付订单超时关闭
CREATE INDEX IF NOT EXISTS idx_orders_pending
  ON orders (created_at) WHERE status = 'pending';

-- TABLE: usage_quotas
CREATE TABLE IF NOT EXISTS usage_quotas (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id       uuid        NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  plan_code    text        NOT NULL,       -- 账期开始时的套餐快照，升级不追溯已用额度
  resource     text        NOT NULL,       -- 如 ai.generate / export.pdf / storage.bytes / seat
  period_start date        NOT NULL,
  period_end   date        NOT NULL,
  limit_value  bigint      NOT NULL,       -- -1 表示不限
  used_value   bigint      NOT NULL DEFAULT 0,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  created_by   uuid,
  deleted_at   timestamptz,
  CONSTRAINT uq_usage_quotas UNIQUE (org_id, period_start, resource),
  CONSTRAINT ck_usage_quotas_values CHECK (limit_value >= -1 AND used_value >= 0),
  CONSTRAINT ck_usage_quotas_period CHECK (period_end >= period_start)
);

COMMENT ON TABLE usage_quotas IS '配额账期快照：limit_value 来自 plan_code 对应套餐（-1 为不限），used_value 由 usage_records 异步汇总回写';

-- 索引理由：每次 AI/导出请求都校验当前账期配额，(org_id, period_start, resource) 唯一约束即为点查索引
-- 索引理由：配额预警任务扫描接近上限的组织（used_value / limit_value > 80%）
CREATE INDEX IF NOT EXISTS idx_usage_quotas_warning
  ON usage_quotas (period_end, resource) WHERE used_value > 0;

-- TABLE: usage_records
CREATE TABLE IF NOT EXISTS usage_records (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id          uuid        NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  subscription_id uuid REFERENCES subscriptions(id) ON DELETE SET NULL,
  resource        text        NOT NULL,       -- 与 usage_quotas.resource 同构
  quantity        bigint      NOT NULL DEFAULT 0,
  unit            text        NOT NULL DEFAULT 'count',
  resource_type   text,
  resource_id     uuid,
  user_id         uuid,
  period_start    date        NOT NULL,
  cost            numeric(12,2) NOT NULL DEFAULT 0,
  metadata        jsonb       NOT NULL DEFAULT '{}'::jsonb,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  created_by      uuid,
  deleted_at      timestamptz,
  CONSTRAINT ck_usage_records_quantity CHECK (quantity >= 0)
);

COMMENT ON TABLE usage_records IS '用量流水（明细账）：先写流水再异步汇总到 usage_quotas，防止并发扣减丢更新';

-- 索引理由：账期汇总（SUM(quantity) GROUP BY resource），覆盖索引避免回表
CREATE INDEX IF NOT EXISTS idx_usage_records_org_resource
  ON usage_records (org_id, resource, period_start) INCLUDE (quantity);
-- 索引理由：用量明细页按时间倒序
CREATE INDEX IF NOT EXISTS idx_usage_records_org_time
  ON usage_records (org_id, created_at DESC) WHERE deleted_at IS NULL;

-- =============================================================================
-- 模块 16 · notify（通知与消息）
-- =============================================================================

-- TABLE: notifications
CREATE TABLE IF NOT EXISTS notifications (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id        uuid        NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  user_id       uuid REFERENCES users(id) ON DELETE CASCADE,
  type          text        NOT NULL
                CHECK (type IN ('comment', 'mention', 'review', 'approval', 'export_ready',
                                'batch_done', 'quota_warning', 'payment', 'system', 'invitation')),
  title         text        NOT NULL,
  body          text,
  level         text        NOT NULL DEFAULT 'info'
                CHECK (level IN ('info', 'success', 'warning', 'error')),
  channel       text        NOT NULL DEFAULT 'inbox'
                CHECK (channel IN ('inbox', 'email', 'sms', 'webhook', 'feishu', 'wechat_work')),
  resource_type text,
  resource_id   uuid,
  action_url    text,
  status        text        NOT NULL DEFAULT 'pending'
                CHECK (status IN ('pending', 'sent', 'failed', 'read', 'dismissed')),
  sent_at       timestamptz,
  read_at       timestamptz,
  error_message text,
  metadata      jsonb       NOT NULL DEFAULT '{}'::jsonb,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  created_by    uuid,
  deleted_at    timestamptz
);

COMMENT ON TABLE notifications IS '站内信与多通道下发记录；同一事件按 channel 拆多行，便于分别重试';

-- 索引理由：导航栏未读数（partial 只索引未读，通常占总量的 5% 以内）
CREATE INDEX IF NOT EXISTS idx_notifications_unread
  ON notifications (user_id, created_at DESC) WHERE read_at IS NULL AND deleted_at IS NULL;
-- 索引理由：通知中心按组织+类型筛选
CREATE INDEX IF NOT EXISTS idx_notifications_org_type
  ON notifications (org_id, type, created_at DESC) WHERE deleted_at IS NULL;
-- 索引理由：外发队列取活（pending 的邮件/短信）
CREATE INDEX IF NOT EXISTS idx_notifications_pending
  ON notifications (channel, created_at) WHERE status = 'pending';

-- TABLE: notification_channels
CREATE TABLE IF NOT EXISTS notification_channels (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id      uuid        NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  user_id     uuid REFERENCES users(id) ON DELETE CASCADE,   -- NULL = 组织级通道
  kind        text        NOT NULL
              CHECK (kind IN ('email', 'sms', 'webhook', 'feishu', 'wechat_work', 'dingtalk')),
  name        text        NOT NULL,
  target      text        NOT NULL,
  secret_enc  text,
  events      text[]      NOT NULL DEFAULT ARRAY[]::text[],
  is_verified boolean     NOT NULL DEFAULT false,
  is_enabled  boolean     NOT NULL DEFAULT true,
  last_error  text,
  last_sent_at timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid,
  deleted_at  timestamptz
);

COMMENT ON TABLE notification_channels IS '通知通道配置（组织级或用户级）；被邀请人未注册时只能走组织级邮件通道';

-- 索引理由：事件触发时按事件挑通道（events @> ARRAY['review.approved']）
CREATE INDEX IF NOT EXISTS idx_notification_channels_events
  ON notification_channels USING gin (events) WHERE is_enabled = true AND deleted_at IS NULL;
-- 索引理由：个人设置页列出我的通道
CREATE INDEX IF NOT EXISTS idx_notification_channels_user
  ON notification_channels (user_id, is_enabled);

-- =============================================================================
-- 模块 17 · admin（系统管理与审计）
-- =============================================================================

-- TABLE: audit_logs
-- 按月 RANGE(created_at) 分区，分区子表在第 7 节创建
CREATE TABLE IF NOT EXISTS audit_logs (
  id          uuid        NOT NULL DEFAULT gen_random_uuid(),
  org_id      uuid,
  actor_id    uuid,
  actor_type  text        NOT NULL DEFAULT 'user'
              CHECK (actor_type IN ('user', 'api_key', 'system', 'admin')),
  module      text        NOT NULL,
  action      text        NOT NULL,          -- design.delete / rbac.role.update / billing.plan.update
  object_type text        NOT NULL,
  object_id   uuid,
  before      jsonb,                          -- 变更前快照（仅差异字段）
  after       jsonb,                          -- 变更后快照
  result      text        NOT NULL DEFAULT 'success' CHECK (result IN ('success', 'failure', 'denied')),
  request_id  text,
  ip          inet,
  user_agent  text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid,
  deleted_at  timestamptz,
  PRIMARY KEY (id, created_at)
) PARTITION BY RANGE (created_at);

COMMENT ON TABLE audit_logs IS '安全审计日志（按月分区，只追加）：等保与合规追溯用，before/after 存差异字段即可';

-- 索引理由：按对象追溯“谁改过这张设计/这个角色”
CREATE INDEX IF NOT EXISTS idx_audit_logs_object
  ON audit_logs (object_type, object_id, created_at DESC);
-- 索引理由：按操作人审计（离职员工操作复核）
CREATE INDEX IF NOT EXISTS idx_audit_logs_actor
  ON audit_logs (actor_id, created_at DESC);
-- 索引理由：租户侧审计视图
CREATE INDEX IF NOT EXISTS idx_audit_logs_org
  ON audit_logs (org_id, created_at DESC);
-- 索引理由：时序扫描（按天导出审计报表），BRIN 极省空间
CREATE INDEX IF NOT EXISTS idx_audit_logs_brin
  ON audit_logs USING brin (created_at) WITH (pages_per_range = 32);

-- TABLE: system_configs
CREATE TABLE IF NOT EXISTS system_configs (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  key         text        NOT NULL,
  value       jsonb       NOT NULL DEFAULT '{}'::jsonb,
  value_type  text        NOT NULL DEFAULT 'json' CHECK (value_type IN ('json', 'string', 'number', 'boolean')),
  scope       text        NOT NULL DEFAULT 'global' CHECK (scope IN ('global', 'org')),
  description text,
  is_secret   boolean     NOT NULL DEFAULT false,
  updated_by  uuid,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid,
  deleted_at  timestamptz
);

COMMENT ON TABLE system_configs IS '系统参数（全局表）：发信、限流、默认尺寸/DPI、存储配额等，读取走 Redis 缓存并带版本号';

-- 索引理由：按 key 读取配置，全局唯一
CREATE UNIQUE INDEX IF NOT EXISTS uq_system_configs_key ON system_configs (key);

-- TABLE: feature_flags
CREATE TABLE IF NOT EXISTS feature_flags (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  key             text        NOT NULL,
  description     text,
  is_enabled      boolean     NOT NULL DEFAULT false,
  rollout_percent integer     NOT NULL DEFAULT 0,
  org_allowlist   uuid[]      NOT NULL DEFAULT ARRAY[]::uuid[],
  user_allowlist  uuid[]      NOT NULL DEFAULT ARRAY[]::uuid[],
  variants        jsonb       NOT NULL DEFAULT '{}'::jsonb,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  created_by      uuid,
  deleted_at      timestamptz,
  CONSTRAINT ck_feature_flags_rollout CHECK (rollout_percent BETWEEN 0 AND 100)
);

COMMENT ON TABLE feature_flags IS '功能开关（全局表）：灰度发布用，按组织/用户白名单 + 百分比放量，读取方缓存 30s';

-- 索引理由：按 key 判断开关，全局唯一
CREATE UNIQUE INDEX IF NOT EXISTS uq_feature_flags_key ON feature_flags (key) WHERE deleted_at IS NULL;
-- 索引理由：按组织查灰度命中，GIN 支撑 uuid[] 包含查询
CREATE INDEX IF NOT EXISTS idx_feature_flags_orgs ON feature_flags USING gin (org_allowlist);

-- =============================================================================
-- 跨模块外键补齐
-- -----------------------------------------------------------------------------
-- 以下引用在文件顺序上属于“后面的表”，故集中在此处补约束。
-- 每条先 DROP IF EXISTS 再 ADD，保证脚本可重复执行。
-- =============================================================================

-- designs → projects（设计可选挂项目）
ALTER TABLE designs DROP CONSTRAINT IF EXISTS fk_designs_project;
ALTER TABLE designs ADD CONSTRAINT fk_designs_project
  FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE SET NULL;

-- designs → templates（记录设计源自哪个模板，模板下架不影响已有设计）
ALTER TABLE designs DROP CONSTRAINT IF EXISTS fk_designs_template;
ALTER TABLE designs ADD CONSTRAINT fk_designs_template
  FOREIGN KEY (template_id) REFERENCES templates(id) ON DELETE SET NULL;

-- designs → brands（设计绑定品牌规范）
ALTER TABLE designs DROP CONSTRAINT IF EXISTS fk_designs_brand;
ALTER TABLE designs ADD CONSTRAINT fk_designs_brand
  FOREIGN KEY (brand_id) REFERENCES brands(id) ON DELETE SET NULL;

-- designs → design_versions（指针列，循环引用：先建表后补约束）
ALTER TABLE designs DROP CONSTRAINT IF EXISTS fk_designs_current_version;
ALTER TABLE designs ADD CONSTRAINT fk_designs_current_version
  FOREIGN KEY (current_version_id) REFERENCES design_versions(id) ON DELETE SET NULL;

-- design_folders → projects（目录可挂在项目下，项目归档时目录降级为组织级）
ALTER TABLE design_folders DROP CONSTRAINT IF EXISTS fk_design_folders_project;
ALTER TABLE design_folders ADD CONSTRAINT fk_design_folders_project
  FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE SET NULL;

-- templates → template_versions（同上，指针列）
ALTER TABLE templates DROP CONSTRAINT IF EXISTS fk_templates_current_version;
ALTER TABLE templates ADD CONSTRAINT fk_templates_current_version
  FOREIGN KEY (current_version_id) REFERENCES template_versions(id) ON DELETE SET NULL;

-- projects → brands
ALTER TABLE projects DROP CONSTRAINT IF EXISTS fk_projects_brand;
ALTER TABLE projects ADD CONSTRAINT fk_projects_brand
  FOREIGN KEY (brand_id) REFERENCES brands(id) ON DELETE SET NULL;

-- invitations → roles（rbac 定义在 org 之后）
ALTER TABLE invitations DROP CONSTRAINT IF EXISTS fk_invitations_role;
ALTER TABLE invitations ADD CONSTRAINT fk_invitations_role
  FOREIGN KEY (role_id) REFERENCES roles(id) ON DELETE SET NULL;

-- ai_messages → ai_tasks（tasks 定义在 messages 之后）
ALTER TABLE ai_messages DROP CONSTRAINT IF EXISTS fk_ai_messages_task;
ALTER TABLE ai_messages ADD CONSTRAINT fk_ai_messages_task
  FOREIGN KEY (task_id) REFERENCES ai_tasks(id) ON DELETE SET NULL;

-- asset_licenses → orders（billing 定义在 asset 之后，交易市场授权挂订单）
ALTER TABLE asset_licenses DROP CONSTRAINT IF EXISTS fk_asset_licenses_order;
ALTER TABLE asset_licenses ADD CONSTRAINT fk_asset_licenses_order
  FOREIGN KEY (order_id) REFERENCES orders(id) ON DELETE SET NULL;

-- =============================================================================
-- 7. 分区落地（monthly RANGE）
-- -----------------------------------------------------------------------------
-- 分区表：api_logs / audit_logs / ai_usage_records
-- 边界按东八区自然月切分（'YYYY-MM-01 00:00:00+08'），与财务账期一致；
-- 显式带时区偏移，避免不同会话 timezone 造成边界漂移与空洞。
-- 运维：每月 25 日由定时任务预先建下月分区；历史分区按保留策略 DETACH + 归档到
--       冷存储（对象存储 Parquet），再 DROP。若已部署 pg_partman 可直接替代本函数。
-- =============================================================================

CREATE OR REPLACE FUNCTION create_month_range_partition(p_parent regclass, p_month date)
RETURNS text
LANGUAGE plpgsql AS $$
DECLARE
  v_start date := date_trunc('month', p_month)::date;
  v_end   date := (date_trunc('month', p_month) + interval '1 month')::date;
  v_lo    text := to_char(v_start, 'YYYY-MM-DD') || ' 00:00:00+08';
  v_hi    text := to_char(v_end,   'YYYY-MM-DD') || ' 00:00:00+08';
  v_name  text := format('%s_%s', p_parent::text, to_char(v_start, 'YYYY_MM'));
BEGIN
  IF to_regclass(v_name) IS NULL THEN
    EXECUTE format('CREATE TABLE %I PARTITION OF %s FOR VALUES FROM (%L) TO (%L)',
                   v_name, p_parent, v_lo, v_hi);
  END IF;
  RETURN v_name;
END;
$$;

COMMENT ON FUNCTION create_month_range_partition(regclass, date)
  IS '为指定分区表创建某自然月的分区（幂等）；运维定时任务调用';

-- 显式示例：手工建分区的等价写法（与函数生成结果一致）
CREATE TABLE IF NOT EXISTS api_logs_2026_12 PARTITION OF api_logs
  FOR VALUES FROM ('2026-12-01 00:00:00+08') TO ('2027-01-01 00:00:00+08');
CREATE TABLE IF NOT EXISTS audit_logs_2026_12 PARTITION OF audit_logs
  FOR VALUES FROM ('2026-12-01 00:00:00+08') TO ('2027-01-01 00:00:00+08');
CREATE TABLE IF NOT EXISTS ai_usage_records_2026_12 PARTITION OF ai_usage_records
  FOR VALUES FROM ('2026-12-01 00:00:00+08') TO ('2027-01-01 00:00:00+08');

-- 预建 2026-12 ~ 2027-12 共 13 个月（覆盖 W1 起到上线后一年）
DO $$
DECLARE
  m date;
BEGIN
  FOR i IN 0..12 LOOP
    m := (date '2026-12-01' + (i || ' month')::interval)::date;
    PERFORM create_month_range_partition('api_logs'::regclass, m);
    PERFORM create_month_range_partition('audit_logs'::regclass, m);
    PERFORM create_month_range_partition('ai_usage_records'::regclass, m);
  END LOOP;
END $$;

-- 兜底分区：写入落在未预建的月份时不至于报错（会触发告警，运维需补建并搬数据）
CREATE TABLE IF NOT EXISTS api_logs_default PARTITION OF api_logs DEFAULT;
CREATE TABLE IF NOT EXISTS audit_logs_default PARTITION OF audit_logs DEFAULT;
CREATE TABLE IF NOT EXISTS ai_usage_records_default PARTITION OF ai_usage_records DEFAULT;

-- =============================================================================
-- 8. 行级安全（RLS）
-- -----------------------------------------------------------------------------
-- 结论：多租户隔离以「应用层 Prisma 中间件强制注入 org_id」为主，RLS 作为第二道闸，
-- 只覆盖最敏感的三张表（designs / design_versions / comments），不全量开启。
-- 理由见 docs/03-数据库设计.md 1.2。
--
-- 使用约定：
--   1) 应用连接必须是非超级用户、非 BYPASSRLS 角色，否则 RLS 形同虚设。
--   2) 每个请求在同一事务内：SET LOCAL app.current_org_id = '<uuid>';
--   3) 迁移/运维任务：SET LOCAL app.bypass_rls = 'on';
--   4) 即使开了 RLS，SQL 仍必须显式写 org_id 条件——否则规划器无法用 org_id 索引，
--      会退化为“全租户行过滤后丢弃”。
-- =============================================================================

-- CREATE ROLE artverse_app LOGIN PASSWORD '***';
-- GRANT USAGE ON SCHEMA public TO artverse_app;
-- GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO artverse_app;

ALTER TABLE designs ENABLE ROW LEVEL SECURITY;
ALTER TABLE designs FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS designs_tenant_isolation ON designs;
CREATE POLICY designs_tenant_isolation ON designs
  USING (app_rls_bypass() OR org_id = app_current_org())
  WITH CHECK (app_rls_bypass() OR org_id = app_current_org());

ALTER TABLE design_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE design_versions FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS design_versions_tenant_isolation ON design_versions;
CREATE POLICY design_versions_tenant_isolation ON design_versions
  USING (app_rls_bypass() OR org_id = app_current_org())
  WITH CHECK (app_rls_bypass() OR org_id = app_current_org());

ALTER TABLE comments ENABLE ROW LEVEL SECURITY;
ALTER TABLE comments FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS comments_tenant_isolation ON comments;
CREATE POLICY comments_tenant_isolation ON comments
  USING (app_rls_bypass() OR org_id = app_current_org())
  WITH CHECK (app_rls_bypass() OR org_id = app_current_org());

-- 客户分享链接的匿名访问不走 RLS，而是由服务端以独立角色读取 views（见 03 文档 5.5 节）

-- =============================================================================
-- 9. updated_at 自动维护
-- -----------------------------------------------------------------------------
-- 三类日志表（api_logs / audit_logs / ai_usage_records）只追加，不挂触发器。
-- =============================================================================
DO $$
DECLARE
  t text;
  tables text[] := ARRAY[
    'users', 'user_credentials', 'sessions', 'oauth_accounts',
    'organizations', 'org_members', 'invitations',
    'roles', 'permissions', 'role_permissions', 'member_roles',
    'design_folders', 'designs', 'design_versions', 'design_snapshots',
    'files', 'file_versions', 'file_conversions', 'file_derivatives',
    'export_jobs', 'preflight_runs', 'preflight_issues',
    'template_categories', 'template_tags', 'templates', 'template_tag_links',
    'template_versions', 'template_usages',
    'asset_categories', 'asset_tags', 'assets', 'asset_tag_links', 'asset_licenses',
    'asset_downloads', 'asset_embeddings',
    'customers', 'customer_contacts', 'projects', 'project_members', 'project_deliverables',
    'comments', 'reviews', 'review_items', 'approvals', 'share_links', 'activity_logs',
    'brands', 'brand_colors', 'brand_fonts', 'brand_assets', 'brand_rules',
    'ai_models', 'ai_conversations', 'ai_messages', 'ai_tasks', 'ai_task_steps',
    'batch_datasets', 'batch_jobs', 'batch_items',
    'api_apps', 'api_keys', 'webhooks', 'webhook_deliveries',
    'plans', 'subscriptions', 'orders', 'usage_quotas', 'usage_records',
    'notifications', 'notification_channels',
    'system_configs', 'feature_flags'
  ];
BEGIN
  FOREACH t IN ARRAY tables LOOP
    IF to_regclass(t) IS NULL THEN
      RAISE EXCEPTION '触发器挂载失败：表 % 不存在', t;
    END IF;
    EXECUTE format('DROP TRIGGER IF EXISTS trg_%s_updated_at ON %I', t, t);
    EXECUTE format('CREATE TRIGGER trg_%s_updated_at BEFORE UPDATE ON %I
                    FOR EACH ROW EXECUTE FUNCTION set_updated_at()', t, t);
  END LOOP;
END $$;

-- =============================================================================
-- 10. 种子数据
-- =============================================================================

-- 10.1 权限码（52 个，覆盖基线 17 个模块）
INSERT INTO permissions (code, module, action, name, sort_order) VALUES
  ('identity:read',            'identity', 'read',   '查看个人资料',            10),
  ('design:read',              'design',   'read',   '查看设计',                20),
  ('design:write',             'design',   'write',  '创建设计/编辑画布',        21),
  ('design:delete',            'design',   'delete', '删除设计',                22),
  ('design:export',            'design',   'export', '导出设计',                23),
  ('design:version:restore',   'design',   'restore','回滚设计版本',            24),
  ('file:read',                'file',     'read',   '查看文件',                30),
  ('file:upload',              'file',     'upload', '上传文件',                31),
  ('file:convert',             'file',     'convert','发起格式转换',            32),
  ('export:read',              'export',   'read',   '查看导出记录',            40),
  ('export:run',               'export',   'run',    '执行导出与印前检查',      41),
  ('template:read',            'template', 'read',   '浏览模板',                50),
  ('template:write',           'template', 'write',  '创建/编辑模板',           51),
  ('template:publish',         'template', 'publish','发布模板到市场',          52),
  ('template:purchase',        'template', 'purchase','购买模板',               53),
  ('asset:read',               'asset',    'read',   '浏览素材',                60),
  ('asset:write',              'asset',    'write',  '上传/编辑素材',           61),
  ('asset:download',           'asset',    'download','下载素材',               62),
  ('asset:license:manage',     'asset',    'license','管理素材授权',            63),
  ('project:read',             'project',  'read',   '查看项目',                70),
  ('project:write',            'project',  'write',  '创建/编辑项目',           71),
  ('project:archive',          'project',  'archive','归档项目',                72),
  ('project:deliverable:approve','project','approve','确认交付物',              73),
  ('collab:comment',           'collab',   'comment','发表评论与批注',          80),
  ('collab:review:create',     'collab',   'create', '发起评审',                81),
  ('collab:approve',           'collab',   'approve','审批设计',                82),
  ('collab:share',             'collab',   'share',  '创建客户分享链接',        83),
  ('brand:read',               'brand',    'read',   '查看品牌资产',            90),
  ('brand:write',              'brand',    'write',  '维护品牌档案',            91),
  ('brand:rule:manage',        'brand',    'manage', '维护品牌规范规则',        92),
  ('ai:generate',              'ai',       'generate','AI 文生设计',            100),
  ('ai:modify',                'ai',       'modify', 'AI 改稿',                 101),
  ('ai:image',                 'ai',       'image',  'AI 生图/抠图',            102),
  ('ai:usage:read',            'ai',       'read',   '查看 AI 用量',            103),
  ('batch:read',               'batch',    'read',   '查看批量任务',            110),
  ('batch:run',                'batch',    'run',    '发起批量设计',            111),
  ('org:read',                 'org',      'read',   '查看组织信息',            120),
  ('org:write',                'org',      'write',  '修改组织设置',            121),
  ('org:member:manage',        'org',      'manage', '管理成员与移除',          122),
  ('org:invite',               'org',      'invite', '邀请成员',                123),
  ('rbac:read',                'rbac',     'read',   '查看角色权限',            130),
  ('rbac:manage',              'rbac',     'manage', '管理角色权限',            131),
  ('openapi:read',             'openapi',  'read',   '查看应用与密钥',          140),
  ('openapi:manage',           'openapi',  'manage', '管理应用/密钥/Webhook',   141),
  ('billing:read',             'billing',  'read',   '查看账单与用量',          150),
  ('billing:manage',           'billing',  'manage', '管理订阅与支付',          151),
  ('billing:order:refund',     'billing',  'refund', '订单退款',                152),
  ('notify:read',              'notify',   'read',   '查看通知',                160),
  ('notify:manage',            'notify',   'manage', '配置通知通道',            161),
  ('admin:audit:read',         'admin',    'read',   '查看审计日志',            170),
  ('admin:config:manage',      'admin',    'manage', '管理系统参数',            171),
  ('admin:user:manage',        'admin',    'manage', '平台用户管理',            172)
ON CONFLICT DO NOTHING;

-- 10.2 内置角色（org_id 为 NULL，全平台共享；租户可复制后改写）
INSERT INTO roles (org_id, code, name, description, is_system, is_default, level) VALUES
  (NULL, 'owner',         '所有者',     '组织最高权限，含计费与退款；组织内唯一', true, true,  100),
  (NULL, 'admin',         '管理员',     '除退款外的全部管理权限',                 true, false,  80),
  (NULL, 'designer',      '设计师',     '设计、素材、模板使用、AI 生成、批量',     true, true,   60),
  (NULL, 'reviewer',      '审核人',     '审阅、批注、审批，不可改设计内容',       true, false,  40),
  (NULL, 'client_viewer', '客户访客',   '分享链接下的只读+评论，最小权限',        true, false,  20)
ON CONFLICT DO NOTHING;

-- 10.3 角色-权限映射
-- owner 取全量权限
INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM roles r
CROSS JOIN permissions p
WHERE r.code = 'owner' AND r.org_id IS NULL AND r.deleted_at IS NULL
ON CONFLICT DO NOTHING;

-- admin 取全量，除退款（资金动作只给 owner）
INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM roles r
CROSS JOIN permissions p
WHERE r.code = 'admin' AND r.org_id IS NULL AND r.deleted_at IS NULL
  AND p.code <> 'billing:order:refund'
ON CONFLICT DO NOTHING;

-- designer / reviewer / client_viewer 按清单授予
INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM (VALUES
  ('designer', ARRAY[
    'identity:read',
    'design:read', 'design:write', 'design:delete', 'design:export', 'design:version:restore',
    'file:read', 'file:upload', 'file:convert',
    'export:read', 'export:run',
    'template:read', 'template:write', 'template:purchase',
    'asset:read', 'asset:write', 'asset:download',
    'project:read', 'project:write',
    'collab:comment', 'collab:review:create', 'collab:share',
    'brand:read', 'brand:write',
    'ai:generate', 'ai:modify', 'ai:image', 'ai:usage:read',
    'batch:read', 'batch:run',
    'org:read', 'notify:read'
  ]),
  ('reviewer', ARRAY[
    'identity:read',
    'design:read', 'design:export',
    'file:read', 'export:read',
    'template:read', 'asset:read', 'asset:download',
    'project:read',
    'collab:comment', 'collab:review:create', 'collab:approve',
    'brand:read', 'org:read', 'notify:read'
  ]),
  ('client_viewer', ARRAY[
    'design:read', 'template:read', 'asset:read',
    'project:read', 'collab:comment', 'notify:read'
  ])
) AS g(role_code, perm_codes)
JOIN roles r ON r.code = g.role_code AND r.org_id IS NULL AND r.deleted_at IS NULL
JOIN permissions p ON p.code = ANY (g.perm_codes)
ON CONFLICT DO NOTHING;

-- 10.4 套餐（free / pro / team / enterprise）
INSERT INTO plans (
  code, name, description, price_monthly, price_yearly, currency,
  seat_limit, storage_bytes, ai_credits, export_limit, features, limits, sort_order
) VALUES
  ('free', '免费版', '个人试用：单项目、基础模板与有限 AI 点数',
   0.00,     0.00,    'CNY',  3,   5368709120,    100,   50,
   '{"watermark": true,  "cmyk_pdf": false, "batch": false, "openapi": false, "brand_center": false}'::jsonb,
   '{"max_pages": 10, "max_elements": 1000, "max_file_mb": 50, "share_links": 3}'::jsonb, 10),
  ('pro', '专业版', '独立设计师与小型工作室：CMYK 导出、无水印、AI 额度提升',
   99.00,    990.00,  'CNY', 10,  53687091200,   5000,  1000,
   '{"watermark": false, "cmyk_pdf": true,  "batch": false, "openapi": false, "brand_center": true}'::jsonb,
   '{"max_pages": 30, "max_elements": 3000, "max_file_mb": 200, "share_links": 20}'::jsonb, 20),
  ('team', '团队版', '设计团队协作：批量设计、审批流、项目与客户管理',
   299.00,   2990.00, 'CNY', 30,  214748364800,  20000, 5000,
   '{"watermark": false, "cmyk_pdf": true,  "batch": true,  "openapi": true,  "brand_center": true}'::jsonb,
   '{"max_pages": 50, "max_elements": 5000, "max_file_mb": 500, "share_links": 100}'::jsonb, 30),
  ('enterprise', '企业版', '连锁品牌与代理公司：专属算力、SLA、私有部署可选',
   999.00,   9990.00, 'CNY', 100, 1099511627776, 100000, 0,
   '{"watermark": false, "cmyk_pdf": true,  "batch": true,  "openapi": true,  "brand_center": true, "sso": true, "sla": "99.9"}'::jsonb,
   '{"max_pages": 50, "max_elements": 5000, "max_file_mb": 1024, "share_links": 0}'::jsonb, 40)
ON CONFLICT DO NOTHING;

-- =============================================================================
-- 11. 执行后自检（手工执行，不参与建库）
-- -----------------------------------------------------------------------------
-- 基线表数量（应为 75，不含分区子表）：
--   SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
--    WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relispartition = false
--      AND c.relname <> 'spatial_ref_sys';
-- 分区子表数量（应为 13*3 + 3 兜底 = 42）：
--   SELECT count(*) FROM pg_class WHERE relispartition = true;
-- 未挂 updated_at 触发器的业务表（应为 0）：
--   SELECT relname FROM pg_class c WHERE relkind = 'r' AND relispartition = false
--     AND relname NOT IN ('api_logs','audit_logs','ai_usage_records')
--     AND NOT EXISTS (SELECT 1 FROM pg_trigger t WHERE t.tgrelid = c.oid
--                     AND t.tgname LIKE 'trg_%_updated_at');
-- 权限与角色授予数量（owner 52 / admin 51 / designer 32 / reviewer 15 / client_viewer 6）：
--   SELECT r.code, count(*) FROM role_permissions rp JOIN roles r ON r.id = rp.role_id
--    GROUP BY r.code ORDER BY 2 DESC;
-- =============================================================================
