# 05 · API v1 契约

> 基线版本 `BASELINE-2026.12.01-v1`｜对应方案：《AI广告设计平台建设方案》第四节
> 完整机器可读契约见 `api/openapi.yaml`（OpenAPI 3.1），本文是它的说明与决策依据。

---

## 1. 设计原则

| 原则 | 落地方式 |
|---|---|
| 一个前缀 | 全部走 `/api/v1`，跨大版本才升 `/api/v2` |
| 资源化 | 路径用复数名词，动作用子路径（`/designs/:id/export`），不用 `?action=` |
| 同一份契约 | 同一套 v1 接口同时服务自研前端与第三方，**不给前端开后门** |
| 公开即承诺 | 一旦标记 `@public`（开放平台可见），改动需走弃用流程 |
| 异步优先 | 超过 3s 的动作一律异步（导出、生图、批量、转换） |
| 幂等 | 所有写操作支持 `Idempotency-Key` |
| 无隐藏状态 | 不依赖会话 cookie，只认 `Authorization` |

**为什么"不给前端开后门"**：方案第四节要求第三方能做的事，自研前端也必须能通过同一套 API 做到。否则会出现"前端能实现、API 做不到"的功能，开放平台永远补不齐。

---

## 2. 认证

三种主体，三种凭据，互不混用。

### 2.1 用户（JWT）

```
POST /api/v1/auth/login
Content-Type: application/json

{ "email": "designer@example.com", "password": "********", "org_id": "optional" }

200 OK
{
  "data": {
    "access_token": "eyJhbGciOi...",
    "refresh_token": "rt_01HZ...",
    "token_type": "Bearer",
    "expires_in": 900,
    "user": { "id": "u_01HZ...", "email": "...", "name": "..." },
    "orgs": [ { "id": "og_01HZ...", "name": "某某广告", "role": "owner" } ]
  }
}
```

- `access_token` 有效期 15 分钟；`refresh_token` 30 天，**每次刷新轮转并作废旧 token**。
- 多组织用户通过 `X-Org-Id` 头切换上下文；缺失时用 `user.default_org_id`。
- 头 `Authorization: Bearer <access_token>`。

### 2.2 第三方应用（API Key）

```
POST /api/v1/designs
Authorization: Bearer ak_live_01HZ8K3M2Q_9f2c8b...
X-Org-Id: og_01HZ...
```

Key 格式：`ak_{env}_{prefix}_{secret}`，其中 `prefix` 入库可查、`secret` 只存 hash（bcrypt）。
服务端按 prefix 定位记录后比对 hash。**日志中永远只打印 prefix。**

作用域声明在 Key 上，例如 `["design:read","design:write","export:write","ai:generate"]`。
越权调用返回 `403 SCOPE_INSUFFICIENT`，并在 `details.missing` 给出缺失权限码。

### 2.3 分享链接（匿名 token）

```
GET /api/v1/share-links/{token}
```

- 只返回该 token 授权的**单个资源**，不带组织语义。
- 越权与不存在统一返回 `404`。
- 支持 `view` / `comment` 两种权限，`comment` 需额外 `X-Guest-Name`。

---

## 3. 统一约定

### 3.1 响应包络

成功：
```json
{ "data": { }, "meta": { } }
```

列表：
```json
{
  "data": [],
  "meta": {
    "pagination": { "page": 1, "page_size": 20, "total": 137, "total_pages": 7 }
  }
}
```

错误：
```json
{
  "error": {
    "code": "VALIDATION_FAILED",
    "message": "标题长度不能超过 120 个字符",
    "details": { "field": "title", "max": 120, "actual": 148 },
    "request_id": "req_01HZ8K3M2Q",
    "trace_id": "4bf92f3577b34da6"
  }
}
```

**约定**：`error.code` 是机器消费的（稳定、不翻译），`error.message` 是给人看的（可中英切换）。

### 3.2 分页 / 排序 / 过滤

| 项 | 规则 |
|---|---|
| 分页 | `?page=1&page_size=20`，`page_size` 上限 100，超出按 100 处理并回 warning |
| 大表 | 日志类接口用游标：`?cursor=xxx&limit=50`，响应 `meta.next_cursor` |
| 排序 | `?sort=-created_at,name`（`-` 前缀降序），白名单字段 |
| 过滤 | 平铺参数：`?status=draft&project_id=...&tag=海报&created_from=2026-12-01` |
| 搜索 | `?q=奶茶` |

### 3.3 时间、ID、数值

| 项 | 约定 |
|---|---|
| 时间 | RFC3339 UTC，`2026-12-20T10:00:00Z`，**不接受本地时间** |
| 资源 ID | UUIDv7（时间有序，索引友好） |
| 节点 ID | `n_` + ULID（见 04 文档） |
| 金额 | 字符串形式的定点数 `"19.90"`，避免浮点误差 |
| 尺寸 | 一律带单位：`{ "width": 600, "height": 900, "unit": "mm" }` |
| 布尔 | 真布尔，不用 `"true"` / `1` |

### 3.4 幂等

写操作接受 `Idempotency-Key: <uuid>`。
- 相同 key + 相同路径 → 24 小时内返回首次结果（含 `200`），不重复执行。
- 相同 key + 不同 body → `409 IDEMPOTENCY_KEY_REUSED`。

### 3.5 乐观锁

设计版本类资源带 `base_version_id`：

```json
POST /api/v1/designs/{id}/versions
{ "base_version_id": "dv_01HZ...", "document": { }, "message": "调整标题" }
```

当前版本已变 → `409 VERSION_CONFLICT`，`details.current_version_id` 告知最新版本，前端弹冲突对话框。

---

## 4. 错误码表

| HTTP | code | 含义 | 客户端应对 |
|---|---|---|---|
| 400 | `VALIDATION_FAILED` | 参数校验失败 | 按 `details.field` 定位 |
| 400 | `SCHEMA_INVALID` | `DesignDocument` 结构非法 | 不应发生，前端 bug；上报 |
| 400 | `UNSUPPORTED_FORMAT` | 文件格式不支持 | 提示换格式 |
| 401 | `AUTH_REQUIRED` | 无凭据 | 跳登录 |
| 401 | `TOKEN_EXPIRED` | access 过期 | 用 refresh 换 |
| 401 | `INVALID_CREDENTIALS` | 账号密码错 | 提示 |
| 403 | `FORBIDDEN` | 无权限 | 提示 |
| 403 | `SCOPE_INSUFFICIENT` | API Key 缺作用域 | 看 `details.missing` |
| 403 | `QUOTA_EXCEEDED` | 配额耗尽 | 提示升级 / 等重置 |
| 404 | `NOT_FOUND` | 资源不存在或越权 | 提示 |
| 410 | `SHARE_LINK_EXPIRED` | 分享链接已过期或已撤销 | 请对方重新分享 |
| 409 | `VERSION_CONFLICT` | 版本冲突 | 弹冲突合并 |
| 409 | `IDEMPOTENCY_KEY_REUSED` | 幂等键复用于不同请求 | 换 key |
| 413 | `PAYLOAD_TOO_LARGE` | 超出限制 | 压缩/拆分 |
| 422 | `PREFLIGHT_FAILED` | 印前检查不通过 | 展示 `details.issues` |
| 429 | `RATE_LIMITED` | 限流 | 按 `Retry-After` 退避 |
| 500 | `INTERNAL_ERROR` | 服务端错误 | 带 `request_id` 上报 |
| 502 | `PROVIDER_UNAVAILABLE` | 模型供应商不可用 | 重试或降级 |
| 503 | `MAINTENANCE` | 维护中 | 稍后 |

---

## 5. 限流与配额

两层，别混：

| 层 | 目的 | 实现 | 超限 |
|---|---|---|---|
| **限流 Rate Limit** | 防滥用、防雪崩 | Redis 滑动窗口，按 Key/用户/IP | `429` + `Retry-After` |
| **配额 Quota** | 商业计费 | `usage_quotas` 表，按套餐/组织/周期 | `403 QUOTA_EXCEEDED` |

默认限流（一期）：

| 主体 | 读接口 | 写接口 | AI 生成 |
|---|---|---|---|
| 免费用户 | 120/min | 30/min | 5/日 |
| 付费用户 | 600/min | 120/min | 按点数 |
| API Key | 按套餐 | 按套餐 | 单独点数池 |

响应头统一返回：
```
X-RateLimit-Limit: 120
X-RateLimit-Remaining: 87
X-RateLimit-Reset: 1766000000
X-Quota-Remaining: 42
```

---

## 6. 异步任务协议

这是全平台最需要统一的地方。导出、生图、抠图、批量、格式转换、向量索引，全部走同一套。

### 6.1 提交

```json
POST /api/v1/designs/{id}/export
Idempotency-Key: 7b2c...

{ "format": "pdf", "page_ids": ["p_01"], "options": { "with_bleed": true, "crop_marks": true, "outline_text": false, "color_space": "rgb", "dpi": 300 } }

202 Accepted
{
  "data": {
    "task_id": "tk_01HZ8K3M2Q",
    "status": "queued",
    "poll_url": "/api/v1/tasks/tk_01HZ8K3M2Q",
    "estimated_seconds": 8
  }
}
```

### 6.2 轮询

```json
GET /api/v1/tasks/{task_id}

200 OK
{
  "data": {
    "id": "tk_01HZ8K3M2Q",
    "type": "export.pdf",
    "status": "running",
    "progress": 0.6,
    "steps": [
      { "name": "resolve_assets", "status": "succeeded", "ms": 320 },
      { "name": "render_svg",     "status": "succeeded", "ms": 410 },
      { "name": "build_pdf",      "status": "running",   "ms": null },
      { "name": "upload",         "status": "pending",   "ms": null }
    ],
    "result": null,
    "error": null,
    "created_at": "2026-12-20T10:00:00Z",
    "updated_at": "2026-12-20T10:00:04Z"
  }
}
```

成功：
```json
{
  "data": {
    "id": "tk_01HZ8K3M2Q",
    "status": "succeeded",
    "progress": 1,
    "result": {
      "file_id": "f_01HZ8K3M2R",
      "download_url": "https://.../pre-signed?...",
      "expires_at": "2026-12-20T11:00:00Z",
      "size_bytes": 4823104,
      "pages": 1
    },
    "warnings": [{ "code": "LOW_RESOLUTION_IMAGE", "message": "1 张图片有效分辨率低于 300dpi", "element_id": "n_01HZ..." }]
  }
}
```

### 6.3 状态机

```
queued → running → succeeded
              └──→ failed（重试耗尽）
queued/running → canceled
```

### 6.4 约定

- `progress` 为 0~1 浮点，**单调不减**。
- `steps` 用于前端展示进度条细节，第三方可忽略。
- 任务结果保留 7 天，过期后 `GET` 返回 `404`，但 `result.file_id` 对应的文件按存储策略保留。
- 轮询建议间隔 ≥ 500ms，服务端对单任务轮询做 30 次/分钟限制。
- 批量类任务（`batch.*`）额外提供 `GET /batch/jobs/{id}/items` 分页查看每一项。

---

## 7. 核心端点契约

### 7.1 设计

#### 创建设计

```json
POST /api/v1/designs
{
  "name": "奶茶店开业海报",
  "canvas": { "width": 600, "height": 900, "unit": "mm", "dpi": 300 },
  "project_id": "pj_01HZ...",
  "folder_id": null,
  "template_id": null,
  "document": null
}

201 Created
{
  "data": {
    "id": "d_01HZ8K3M2Q",
    "name": "奶茶店开业海报",
    "canvas": { "width": 600, "height": 900, "unit": "mm" },
    "status": "draft",
    "current_version_id": "dv_01HZ...",
    "thumbnail_url": "https://...",
    "created_at": "2026-12-20T10:00:00Z",
    "updated_at": "2026-12-20T10:00:00Z"
  }
}
```

`document: null` 时服务端按 `canvas` 生成空白文档（1 页、无节点）。

#### 读取（含文档）

```json
GET /api/v1/designs/{id}?include=document&version=latest

200 OK
{
  "data": {
    "id": "d_01HZ8K3M2Q",
    "name": "奶茶店开业海报",
    "status": "draft",
    "current_version_id": "dv_01HZ...",
    "document": { "schema": "artverse.design", "schemaVersion": 1, "...": "..." },
    "permissions": { "can_edit": true, "can_export": true, "can_share": true }
  }
}
```

**注意**：`document` 可能很大（5000 元素约 3~8MB）。约定：
- 默认不返回 `document`，必须显式 `?include=document`；
- 响应启用 `gzip`/`br`；
- 客户端应带 `If-None-Match`（ETag = document 的 sha256），命中返回 `304`。

#### 保存新版本

```json
POST /api/v1/designs/{id}/versions
{
  "base_version_id": "dv_01HZAAA",
  "document": { },
  "message": "调整标题颜色",
  "create_checkpoint": false
}

201 Created
{
  "data": {
    "id": "dv_01HZBBB",
    "version_no": 7,
    "parent_version_id": "dv_01HZAAA",
    "message": "调整标题颜色",
    "created_by": "u_01HZ...",
    "created_at": "2026-12-20T10:05:00Z",
    "size_bytes": 128411
  }
}
```

`create_checkpoint: true` 时额外生成一份不可删的里程碑快照（用于"最终稿"）。

#### 自动保存（不产生正式版本）

```json
POST /api/v1/designs/{id}/autosave
{ "base_version_id": "dv_01HZAAA", "document": { }, "client_seq": 42 }

200 OK
{ "data": { "saved_at": "2026-12-20T10:03:00Z", "snapshot_id": "ds_01HZ...", "client_seq": 42 } }
```

- 每设计每人保留最近 20 份快照，滚动覆盖。
- **不写 `design_versions`**，不参与版本历史。

#### 恢复版本

```json
POST /api/v1/designs/{id}/restore
{ "version_id": "dv_01HZAAA" }
```

恢复 = 以目标版本的 document 创建一个**新版本**（不销毁历史）。

#### 复制设计

```json
POST /api/v1/designs/{id}/duplicate
{ "name": "奶茶店开业海报（副本）", "project_id": null, "copy_assets": false }
```

### 7.2 AI

#### 文生设计

```json
POST /api/v1/ai/designs:generate
{
  "prompt": "设计一张奶茶店开业宣传海报，尺寸60×90cm，主色调粉色，突出第二杯半价，风格年轻时尚",
  "canvas": { "width": 600, "height": 900, "unit": "mm" },
  "project_id": "pj_01HZ...",
  "template_id": null,
  "brand_id": "bd_01HZ...",
  "options": { "generate_images": true, "language": "zh-CN", "max_nodes": 40 }
}

202 Accepted
{ "data": { "task_id": "tk_01HZ8K3M2Q", "status": "queued", "estimated_seconds": 35 } }
```

任务成功后 `result`：

```json
{
  "design_id": "d_01HZ8K3M2Q",
  "version_id": "dv_01HZ...",
  "thumbnail_url": "https://...",
  "summary": {
    "archetype": "hero-top",
    "template_id": "tp_01HZ...",
    "palette": ["#D81B60", "#F8BBD0", "#FFFFFF"],
    "nodes": 14,
    "images_generated": 1,
    "images_matted": 1
  },
  "warnings": [{ "code": "TEXT_SHRUNK", "message": "主标题字号自动下调至 56pt 以适应版面" }],
  "cost": { "points": 8, "llm_tokens": 3820, "images": 1 }
}
```

要点：
- `options.generate_images: false` 时跳过生图，只做版式与文案（用于省点数）。
- `template_id` 指定时走模板骨架路径（见 04 文档 5.3）。
- `brand_id` 指定时强制品牌规范，违反则 `422`。

#### 自然语言修改

```json
POST /api/v1/ai/designs:modify
{
  "design_id": "d_01HZ8K3M2Q",
  "base_version_id": "dv_01HZAAA",
  "instruction": "标题再大一点，换成深蓝色，右下角加一个二维码",
  "selection": ["n_01HZ8K3M2S"],
  "mode": "patch",
  "preview": true
}

200 OK
{
  "data": {
    "mode": "patch",
    "patch": [
      { "op": "replace", "path": "/pages/0/nodes/1/style/fontSize", "value": 72 },
      { "op": "replace", "path": "/pages/0/nodes/1/fill", "value": { "kind": "solid", "color": "#0D47A1" } },
      { "op": "add", "path": "/pages/0/nodes/-", "value": { "id": "n_01HZNEW", "type": "qr", "x": 460, "y": 760, "width": 80, "height": 80, "content": "https://example.com" } }
    ],
    "preview_url": "https://.../preview.png",
    "explanation": "已将主标题字号 64→72，填充改为深蓝 #0D47A1，并在右下角增加二维码",
    "validation": { "valid": true, "warnings": [] }
  }
}
```

- `mode: "patch"`（默认）返回 RFC 6902 JSON Patch，**不落库**；用户确认后调 `POST /designs/{id}/versions` 提交。
- `mode: "regenerate"` 走重编译，返回新 `version_id`。
- `patch` 返回前必须已在服务端对临时文档做过校验与应用（不能返回应用不了的补丁）。
- `preview: true` 返回预览图 URL（异步生成，可能为 null，前端可轮询）。

#### 文案生成 / 生图 / 抠图

```json
POST /api/v1/ai/copywriting
{
  "category": "poster", "industry": "餐饮/茶饮",
  "key_message": "第二杯半价",
  "audience": "18-28 岁学生与白领",
  "tone": "年轻、活泼",
  "count": 5,
  "max_chars": { "headline": 8, "subheadline": 16 }
}
```
返回 `data.items[]`，每项含 `role` / `text` / `chars`。

```json
POST /api/v1/ai/images
{ "prompt": "粉色系奶茶店开业海报背景，扁平插画风，留白充足", "size": { "width": 1024, "height": 1536 }, "style": "flat-illustration", "seed": 42, "count": 2 }
```

```json
POST /api/v1/ai/matting
{ "file_id": "f_01HZ...", "output_format": "png", "feather": 2, "refine": true }
```

生图与抠图均为 `202 + task_id`。

### 7.3 模板

```json
GET /api/v1/templates?category=海报&industry=餐饮&q=奶茶&sort=-usage_count&page=1&page_size=20

200 OK
{
  "data": [{
    "id": "tp_01HZ...",
    "name": "奶茶店开业·粉色系",
    "category": { "id": "tc_01", "name": "海报" },
    "tags": ["开业", "促销", "茶饮"],
    "cover_url": "https://...",
    "canvas": { "width": 600, "height": 900, "unit": "mm" },
    "is_premium": false,
    "usage_count": 1284,
    "variables": [
      { "key": "store_name", "label": "店铺名称", "type": "text", "required": true, "constraints": { "maxChars": 8 } }
    ]
  }]
}
```

```json
POST /api/v1/templates/{id}/use
{ "project_id": "pj_01HZ...", "name": "我的海报", "variables": { "store_name": "茶小满", "phone": "400-800-8888" } }

201 Created
{ "data": { "design_id": "d_01HZ..." } }
```

### 7.4 素材

```json
GET /api/v1/assets/search
    ?q=奶茶杯白底
    &mode=semantic
    &colors=F8BBD0,D81B60
    &type=image
    &license=platform
    &page=1&page_size=24

200 OK
{
  "data": [{
    "id": "a_01HZ...",
    "kind": "image",
    "thumb_url": "https://...",
    "width": 2048, "height": 2048,
    "dominant_colors": ["#F8BBD0", "#FFFFFF"],
    "score": 0.87,
    "license": { "type": "platform", "commercial_use": true }
  }],
  "meta": { "pagination": { "page": 1, "page_size": 24, "total": 62, "total_pages": 3 } }
}
```

`mode` 支持 `keyword`（pg_trgm）/ `semantic`（pgvector）/ `similar`（以图搜图，需传 `seed_asset_id`）/ `color`。

### 7.5 批量设计

```json
POST /api/v1/batch/datasets
Content-Type: multipart/form-data
file=@门店列表.xlsx

201 Created
{ "data": { "id": "bd_01HZ...", "columns": ["店名", "地址", "电话"], "row_count": 100 } }
```

```json
POST /api/v1/batch/jobs
{
  "template_id": "tp_01HZ...",
  "dataset_id": "bd_01HZ...",
  "mapping": { "store_name": "店名", "address": "地址", "phone": "电话" },
  "output": { "format": "pdf", "dpi": 300 },
  "options": { "stop_on_error": false, "max_concurrency": 4 }
}

202 Accepted
{ "data": { "task_id": "tk_01HZ...", "estimated_seconds": 240, "estimated_points": 0 } }
```

```json
GET /api/v1/batch/jobs/{id}/items?status=failed&page=1&page_size=50

200 OK
{
  "data": [{
    "row_no": 17,
    "values": { "店名": "茶小满（万达店）", "地址": "", "电话": "400-800-8888" },
    "status": "failed",
    "error": { "code": "VARIABLE_MISSING", "message": "必填变量 address 为空" }
  }]
}
```

```json
POST /api/v1/batch/jobs/{id}/retry-failed
{ "row_nos": [17, 23] }
```

### 7.6 项目与协作

```json
GET /api/v1/projects/{id}/deliverables
```
返回项目下所有交付物（含版本、导出文件、客户确认状态）。

```json
POST /api/v1/share-links
{
  "resource_type": "design_version",
  "resource_id": "dv_01HZ...",
  "permissions": ["view", "comment"],
  "expires_in_hours": 168,
  "watermark": false
}

201 Created
{ "data": { "id": "sl_01HZ...", "url": "https://app.artverse.cn/s/8Kf2mQx7Lp", "expires_at": "2026-12-27T10:00:00Z" } }
```

```json
GET /api/v1/share-links/{token}          # 匿名可访问
GET /api/v1/share-links/{token}/comments # 匿名可读
POST /api/v1/share-links/{token}/comments
{ "page_id": "p_01", "anchor": { "x": 320, "y": 180, "element_id": "n_01HZ..." }, "content": "标题再大一点" }
```

### 7.7 开放平台自管理

```json
POST /api/v1/apps
{ "name": "某某 ERP 集成", "scopes": ["design:read","design:write","export:write"] }

POST /api/v1/apps/{id}/keys
{ "name": "生产环境", "env": "live", "scopes": ["design:read","design:write","export:write"] }

201 Created
{
  "data": {
    "id": "ak_01HZ...",
    "prefix": "ak_live_01HZ8K3M2Q",
    "secret": "9f2c8b...",
    "warning": "secret 仅此一次返回，请立即保存"
  }
}
```

---

## 8. Webhook 契约

### 8.1 事件类型

| 事件 | 触发时机 | 主要负载 |
|---|---|---|
| `task.succeeded` | 任意异步任务成功 | `task_id` `type` `result` |
| `task.failed` | 任意异步任务失败 | `task_id` `type` `error` |
| `design.version.created` | 新版本落库 | `design_id` `version_no` |
| `review.approved` | 审核通过 | `review_id` `design_id` |
| `review.rejected` | 审核驳回 | `review_id` `comment` |
| `batch.completed` | 批量任务完成 | `batch_job_id` `succeeded` `failed` |
| `export.ready` | 导出文件可用 | `file_id` `download_url`（5 分钟内有效） |

### 8.2 投递格式

```json
POST {你的回调地址}
Content-Type: application/json
X-Artverse-Event: task.succeeded
X-Artverse-Delivery: dlv_01HZ8K3M2Q
X-Artverse-Timestamp: 1766217600
X-Artverse-Signature: t=1766217600,v1=6f3a9c...

{
  "id": "evt_01HZ8K3M2Q",
  "type": "task.succeeded",
  "created_at": "2026-12-20T10:00:00Z",
  "org_id": "og_01HZ...",
  "data": { "task_id": "tk_01HZ8K3M2Q", "type": "export.pdf", "result": { } }
}
```

### 8.3 签名校验

```
signed_payload = f"{timestamp}.{raw_body}"
signature = HMAC_SHA256(webhook_secret, signed_payload) → hex
```

接收方必须：
1. 校验 `X-Artverse-Signature` 与自算结果一致（**用常量时间比较**）；
2. 校验 `timestamp` 与当前时间差 < 300s（防重放）；
3. 用 `X-Artverse-Delivery` 做幂等去重。

### 8.4 重试策略

指数退避：`10s → 30s → 2m → 10m → 30m → 2h → 6h → 24h`，共 8 次。
连续 20 次失败自动禁用并邮件通知。接收方须在 **5 秒内**返回 2xx，否则视为超时。

---

## 9. 版本演进与弃用

| 变更 | 是否破坏兼容 | 流程 |
|---|---|---|
| 新增可选字段 / 新端点 / 新枚举值 | 否 | 直接发布，文档标注 `since` |
| 新增必填字段 | 是 | 先设为可选 + 服务端默认值，下个大版本再转必填 |
| 修改字段语义 / 删除字段 | 是 | 走弃用流程 |
| 修改错误码 | 是 | 新增码并存，旧码映射一年 |

**弃用流程**：
1. 响应头加 `Deprecation: true`、`Sunset: <RFC1123 date>`、`Link: <替代方案>; rel="successor-version"`；
2. 文档标红，开发者后台站内信通知所有受影响应用；
3. 至少保留 **6 个月**；
4. 删除前 30 天二次通知。

---

## 10. SDK 规划

| 语言 | 包名 | 范围 |
|---|---|---|
| TypeScript | `@artverse/sdk` | 全量，一期必做（自研前端就是第一个用户） |
| Java | `cn.artverse.sdk` | 全量，面向 ERP/OA 客户，二期 |
| Python | `artverse` | AI 场景为主，二期 |

SDK 必须内建：自动刷新 token、指数退避重试、幂等键生成、任务轮询封装（`await client.exportPdf(...)` 内部自动轮询）、Webhook 签名校验工具。

---

## 11. 评审需要拍板

| # | 问题 | 建议 |
|---|---|---|
| 1 | 一期是否开放 `/api/v1` 给第三方？ | **架构预留、功能可用，但先内部灰度**。开放就意味着契约冻结，14 周内不宜背这个包袱 |
| 2 | `designs:generate` 用 `:generate` 还是 `/generate`？ | 用 `:generate`。避免与资源 ID 路径冲突，且能明确是动作而非子资源 |
| 3 | `document` 是否提供增量同步接口？ | 一期不做。整份 ETag + gzip 已够用；二期接 CRDT 时再设计 |
| 4 | Webhook 是否支持批量聚合？ | 一期不做。批量任务的 `batch.completed` 已能覆盖主要场景 |
| 5 | 是否提供 GraphQL？ | **不做**。REST + 少量复合端点（如 `/projects/:id/workspace` 一次返回工作台所需数据）已能覆盖 |
