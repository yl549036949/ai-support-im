# AI协作台

当前版本：**V1.0.0** · [更新记录](./CHANGELOG.md) · [MIT License](./LICENSE)

面向 AI Agent 的项目制 Human-in-the-Loop（人机协同）实时协助平台，旨在为接入真实业务系统的 AI 划定清晰的安全边界与人工兜底通道。在将 AI 融入实际业务链路时，完全放权容易因模型置信度不足或幻觉引发不可控的业务错误，而全靠人工又难以释放效率。本项目让 AI 专注处理确定性高的常规环节；一旦遇到无法判断、准确度受限或触及权限红线的场景，AI 不再强行决策，而是通过标准 API 发起工单并及时找到对应项目的负责人，在独立实时会话中获得明确指示或放行确认，再通过 Webhook 将人工决策回流给 AI 继续执行，从而在不牺牲业务安全的前提下，真正跑通可控的人机协同闭环。

## 已实现

- 项目管理，以及项目内 AI、客服账号管理、编辑与删除
- AI API Key 鉴权、加密保存、重复查看与重置；独立项目接入密钥
- 对话工单与审批工单，数据库原子分配，防止重复处理
- 客服工作台分页、搜索、实时聊天、状态同步与在线状态；管理员可从管理后台新页打开并按项目参与处理
- 转单、释放、客服主动结束；AI 必填解决说明后主动结束
- 项目级 AI 未结束工单数量上限、待处理超时、无消息超时（默认 20 分钟）
- 多 Webhook 主动推送，支持审批结果、HMAC 签名、失败重试、投递日志、配置删除与签名密钥重复查看
- 统一登录入口，按账号角色进入管理后台或客服工作台
- 头像与昵称设置、密码修改、Google Authenticator 动态码绑定及登录验证
- 统一项目开放接口管理 AI / 客服账号及推送配置，管理后台提供完整接入文档
- 全新部署仅初始化部署者自设的管理员，业务数据从空白开始

## 本地运行

需要 Node.js 24+ 和 pnpm。

```bash
cp .env.example .env
```

首次启动前，在 `.env` 中自行设置管理员账号和密码：

```dotenv
INITIAL_ADMIN_USERNAME=your_admin_username
INITIAL_ADMIN_PASSWORD=your_admin_password
```

账号为 3–40 位字母、数字、点、下划线或短横线，密码为 6–100 位。示例值需要替换为你自己的账号和密码，系统不提供通用默认凭证。完成配置后启动：

```bash
pnpm install
pnpm dev
```

- 统一登录入口：<http://localhost:5173/login>（管理员进入管理后台，客服进入客服工作台）
- API：<http://localhost:4000>
- 健康检查：<http://localhost:4000/api/health>

本地默认使用 SQLite，实时消息由业务 API 与 Socket.IO 提供，无需额外部署消息服务即可使用完整协作流程。

### 管理员参与客服协作

管理员登录后默认进入管理后台，点击右上角“打开客服页”会在新标签页打开客服工作台，保留管理后台。管理员使用自己的账号参与协作，可选择全部项目或指定项目，查看公共待处理工单及自己负责的工单。

开始处理后，管理员可回复 AI、提交审批结论、转交工单给同项目客服、释放或主动结束工单。工单仍按原子分配规则处理，已由其他客服处理或转交给指定客服的工单不能被重复处理。普通客服的项目范围和权限保持原有规则。

### 首次使用

全新部署只会初始化上述管理员，不自动创建项目、客服账号、AI 账号、工单、项目密钥或推送配置。管理员登录后依次配置：

1. 在“项目管理”创建自己的项目，设置工单规则。
2. 在“账号管理”选择该项目，创建 AI 与客服账号；两类账号也可通过统一的项目开放接口创建。
3. 使用该 AI 账号的 API Key 调用工单接口，按“接入文档”查看请求与响应。
4. 如需主动推送，在“推送配置”添加接收地址和订阅事件，或通过项目开放接口独立创建配置。

`INITIAL_ADMIN_USERNAME` 和 `INITIAL_ADMIN_PASSWORD` 仅用于首次初始化；数据库中已有管理员时，重启不会覆盖其账号、密码或其他业务数据。忘记配置或配置无效时，空数据库启动会明确提示原因，不会自动生成默认账号。测试需要的数据仅由测试代码显式创建，与正常启动流程分离。

## 接口凭证

管理后台的“接入文档”将凭证说明、全部对外接口、字段与状态、Webhook 协议和错误响应统一在一页。

| 操作用途 | 必填请求头 | 凭证来源 |
| --- | --- | --- |
| 创建、查询、修改账号（AI / 客服），管理推送配置与查看签名密钥（`/api/open/projects/…`） | `x-project-key: YOUR_PROJECT_KEY` | 在“项目管理”为项目生成接入密钥 |
| 创建工单、查询与追加消息、结束工单（`/api/ai/…`） | `x-api-key: YOUR_AI_API_KEY` | 创建 AI 账号时返回；管理员也可在“账号管理”查看 |
| 健康检查（`GET /api/health`） | 无 | 无需凭证 |

项目接入密钥和 AI API Key 不能互相替代。创建账号及推送配置只需项目接入密钥，无需先取得 AI API Key；只有创建 AI 账号成功时会返回 AI API Key。可选的 `robotId` 是本项目 AI 的账号 ID（`account.id`），不是密钥。

Webhook 的 `signingSecret` 是第三种用途不同的密钥，用于接收方验证推送签名，不用于调用上述接口。创建配置时返回，之后可在后台“推送配置”的“密钥”操作或签名密钥查看接口中重复获取。

## AI 发起工单

先登录管理后台创建项目和 AI 账号，从“项目管理”复制项目 ID，从“账号管理”查看 AI 的 API Key；将下方 `PROJECT_ID` 和 `YOUR_AI_API_KEY` 替换为实际值。

```bash
curl -X POST http://localhost:4000/api/ai/projects/PROJECT_ID/tickets \
  -H 'Content-Type: application/json' \
  -H 'x-api-key: YOUR_AI_API_KEY' \
  -d '{
    "title": "生产发布需要确认",
    "content": "是否允许继续发布？"
  }'
```

AI 在工单为 `PROCESSING`（处理中）时追加消息，对话与审批工单均支持；待处理或已结束时返回 `409 TICKET_CLOSED`：

```bash
curl -X POST http://localhost:4000/api/ai/tickets/TICKET_ID/messages \
  -H 'Content-Type: application/json' \
  -H 'x-api-key: YOUR_AI_API_KEY' \
  -d '{"content":"补充信息：本次只修改了静态资源。"}'
```

AI 读取工单和客服回复：

```bash
curl http://localhost:4000/api/ai/tickets/TICKET_ID/messages \
  -H 'x-api-key: YOUR_AI_API_KEY'
```

AI 确认问题已解决后主动结束工单：

```bash
curl -X POST http://localhost:4000/api/ai/tickets/TICKET_ID/close \
  -H 'Content-Type: application/json' \
  -H 'x-api-key: YOUR_AI_API_KEY' \
  -d '{"message":"已按客服建议完成配置并验证通过，问题已经解决。"}'
```

`message` 为必填的解决说明（1–500 字）。系统会先把该内容作为 AI 的最后一条聊天消息写入会话，再结束工单，让客服能够明确了解处理结果；对话与审批工单均可由当前 AI 在待处理或处理中主动结束。首次返回 `ticket`、`message`、`alreadyClosed: false`；已结束时仍需提交有效的 `message`，返回 `ticket`、`alreadyClosed: true`，不重复追加消息。审批未完成时主动结束不会产生审批结论，`decision` 仍为 `null`。

## 项目工单规则与审批

项目创建/编辑可配置：`maxOpenTicketsPerAi`（每个 AI 待处理与处理中工单数合计，0 表示不限制）、`waitingTimeoutMinutes`（每次进入待处理状态后的超时分钟数，0 表示不限制）、`idleTimeoutMinutes`（开始处理后的无消息超时分钟数）。降低上限不会关闭已有工单；待处理时限用于新建、转单和释放后的工单。

审批与对话共用创建接口。审批请求示例：

```json
{
  "title": "是否允许发布？",
  "content": "测试已通过，备份已完成，请确认下一步。",
  "type": "APPROVAL",
  "options": ["允许发布", "暂不发布", "需要更多信息"]
}
```

`type` 默认为 `CHAT`，审批为 `APPROVAL`。审批需提供 2–10 个不重复的业务选项，系统自动在最后追加唯一的“其他”（调用方无需自行添加，传入时也会统一移至末尾）。客服开始处理后必须选择一项；只有选择“其他”才能输入内容，并且内容必填，普通选项不接受补充内容。提交成功后工单结束，`ticket.decision` 包含 `option`、`input`、`agentId`、`decidedAt`；普通选项的 `input` 为空字符串，“其他”的 `input` 是用户填写的内容。AI 可通过消息查询接口获取结果，或订阅 `ticket.approval.completed`、`ticket.message.agent`、`ticket.closed.manual` Webhook。超时或提前关闭时 `decision` 为 `null`，不能当作批准。

客服工作台接口使用管理员或客服的登录会话鉴权：

- `GET /api/tickets?scope=waiting&page=1&pageSize=10&keyword=关键词`：服务端分页查询，`scope` 支持 `all/waiting/processing/closed`；`pageSize` 为 1–50，默认 10，工作台可选 10/20/50。管理员可加 `projectId` 筛选项目，省略时跨项目查看可处理待处理及自己负责的工单；普通客服固定所属项目。已结束工单可加 `status=CLOSED_MANUAL` 或 `CLOSED_TIMEOUT`。返回 `tickets` 与 `pagination: { page, pageSize, total, totalPages }`；按权限与关键词筛选后分页，超出末页时自动回退，空结果为第 1 页。
- `GET /api/agents?projectId=PROJECT_ID`：查询工单所在项目可转交的其他正常客服。管理员须指定项目，普通客服可省略，不能指定其他项目。
- `POST /api/tickets/:ticketId/transfer`，请求 `{ "agentId": "目标客服ID" }`：仅当前处理客服可操作，转入指定客服的待处理列表，界面显示深绿色“待处理(转单)”。
- `POST /api/tickets/:ticketId/release`：回到项目公共待处理池。
- `POST /api/tickets/:ticketId/decision`：`option` 必填。普通选项示例 `{ "option": "允许发布" }`；其他示例 `{ "option": "其他", "input": "先补充验证，再考虑发布" }`，选择“其他”时 `input` 必填（1–2000 字），不能仅填 `input` 而不选择选项。

转单和释放保留全部对话，并写入系统流转记录。非目标客服无法接受转单工单；开始处理后仍使用原子分配。相关 Webhook 为 `ticket.transferred` 和 `ticket.released`。

转单和释放会更新工单最新活动时间，并通过实时通知刷新工作台。处于“全部 / 待处理”时，收到可见的新待处理工单会回到第一页，保留搜索条件与右侧当前会话。断线重连时重新查询列表并恢复当前会话订阅；页面重新可见或获得焦点时补查，可见页面另每 15 秒自动核对一次，补偿遗漏通知与本地直接写库的变更。

## 头像与账号安全

管理员创建/编辑账号支持可选头像（PNG、JPEG、WebP，200KB 以内）。未上传时显示昵称首字和系统随机分配、保存的色块。

管理员可在“系统设置”、客服可通过右上角头像菜单进入“账号设置”，点击基本资料区域的“编辑”后修改头像、昵称或密码，也可绑定谷歌验证码。头像支持预览、上传、更换和移除，点击“保存”后生效，取消会放弃未保存的修改；头像与昵称单独修改无需密码或动态码，保存后同步管理端列表与聊天头像。管理员和客服的登录账号均固定不可修改，后端拒绝更改 `username`。更改密码需验证当前密码，已绑定账号还需谷歌动态码。

已登录账号生成密钥/二维码和绑定验证码无需重复输入密码：`POST /api/account/totp/setup` 无需请求体，返回 `secret`、`qrCode`、`expiresIn`；`POST /api/account/totp/bind` 仅需 `{ "code": "6位动态码" }`。用户用 Google Authenticator 添加后提交 6 位码，验证成功才生效。待绑定密钥 10 分钟失效并加密存储。登录先校验账号密码，再通过 5 分钟有效的临时挑战弹窗验证动态码；挑战最多尝试 5 次，同一动态码不能重复使用。凭证变更与绑定会撤销旧会话，当前页面获得新会话。

系统设置默认只读，点击“编辑”进入编辑态；登录账号始终只读；验证码使用独立配置弹窗。

## 主动推送配置

管理员可在“推送配置”中为每个项目创建多个 Webhook，并选择订阅新工单、开始处理、客服回复、AI 追问和工单结束等事件。每个地址都有独立的重试策略和投递记录。

每次推送包含以下请求头：

```text
X-Webhook-Event: ticket.message.agent
X-Webhook-Id: EVENT_ID
X-Webhook-Timestamp: UNIX_SECONDS
X-Webhook-Signature: sha256=HMAC_SHA256(SIGNING_SECRET, TIMESTAMP + "." + RAW_BODY)
```

创建配置时生成的签名密钥加密保存，可由管理员在后台反复查看和复制；外部系统也可使用所属项目密钥调用 `GET /api/open/projects/:projectId/webhooks/:webhookId/signing-secret` 获取同一密钥，查看不会更换密钥。普通列表与详情不直接包含签名密钥，专用查看接口返回 `Cache-Control: no-store`。外部系统应先对原始请求体验签，再按 `eventId` 幂等去重。生产环境必须设置高强度 `WEBHOOK_ENCRYPTION_KEY`，默认只允许 HTTPS 且禁止向本机或私有网络投递。

## 外部项目管理账号与推送配置

在“项目管理”中为项目创建接入密钥后，外部系统使用统一账号接口管理 AI 与客服，通过 `role` 区分角色。创建账号（AI）：

```bash
curl -X POST http://localhost:4000/api/open/projects/PROJECT_ID/accounts \
  -H 'Content-Type: application/json' \
  -H 'x-project-key: YOUR_PROJECT_KEY' \
  -d '{
    "username": "my-project-ai-001",
    "displayName": "生产运维 AI",
    "role": "ROBOT"
  }'
```

同一接口创建客服时，提交 `role: "AGENT"` 并填写 `password`（6–100 位）；AI 账号不接受 `password`。两类账号均支持可选的 `avatarUrl`，格式为 PNG、JPEG、WebP 的 data URL，图片不超过 200 KiB。

创建结果统一返回 `account`；只有 AI 账号额外返回 `apiKey`，客服不会返回密码或 API Key。客服使用账号密码从统一登录页进入工作台。账号角色、所属项目和 `username` 创建后不可修改，不支持通过此接口创建管理员。

创建主推配置：

```bash
curl -X POST http://localhost:4000/api/open/projects/PROJECT_ID/webhooks \
  -H 'Content-Type: application/json' \
  -H 'x-project-key: YOUR_PROJECT_KEY' \
  -d '{
    "name": "客服回复推送",
    "url": "https://your-system.example.com/webhooks/support",
    "robotId": "ROBOT_ID",
    "eventTypes": ["ticket.message.agent", "ticket.closed.timeout"],
    "timeoutSeconds": 5,
    "maxRetries": 5
  }'
```

账号和推送配置是两类独立资源，不会随同一个请求自动创建。创建 AI 时会返回 API Key，管理员后续可在“账号管理”重复查看；创建推送配置时返回 Webhook 签名密钥，后续可通过后台或专用接口重复查看。项目密钥只能管理所属项目的资源。

- `GET/POST /api/open/projects/:projectId/accounts`：查询或创建账号。查询可附加 `?role=ROBOT` 或 `?role=AGENT`；省略时返回本项目的两类未删除账号。
- `GET/PATCH /api/open/projects/:projectId/accounts/:accountId`：查询或修改单个账号的昵称、头像、状态，客服还可重设密码。修改密码或停用账号会撤销原登录会话并断开实时连接；重设密码不解除已绑定的谷歌验证码。
- `GET/POST /api/open/projects/:projectId/webhooks`：查询或创建主推配置。
- `GET/PATCH /api/open/projects/:projectId/webhooks/:webhookId`：查询、修改或启停主推配置。
- `GET /api/open/projects/:projectId/webhooks/:webhookId/signing-secret`：重复查看签名密钥，返回 `{ "signingSecret": "whsec_…" }`。
- `DELETE /api/open/projects/:projectId/webhooks/:webhookId`：删除配置及对应投递记录，成功返回 204、无响应体；已发出的请求不会撤回，重复删除返回 404。后台同样提供带确认弹窗的删除操作。

旧版 `/robots` 的四个 AI 专用接口保留兼容，返回字段仍为 `robot` / `robots`，仅处理 AI 账号。新增接入统一使用 `/accounts`，返回字段为 `account` / `accounts`。

## 生产部署

运行环境为 Node.js 24+、pnpm 11.25.0，以及用于静态文件和反向代理的 Nginx。从 [Releases](https://github.com/yl549036949/ai-support-im/releases) 下载版本，配置 `.env` 后安装依赖并构建：

```bash
pnpm install --frozen-lockfile
pnpm build
```

生产配置需设置 `NODE_ENV=production`、`PORT`、`WEB_ORIGIN`（实际访问域名或地址）和 `DATABASE_PATH`（建议指向发布目录外的绝对路径）。首次安装填写初始管理员凭证，并为 `WEBHOOK_ENCRYPTION_KEY` 与 `ACCOUNT_API_KEY_ENCRYPTION_KEY` 分别设置独立的随机密钥；可运行 `openssl rand -hex 32` 生成。限制 `.env` 为服务用户可读，配置和数据库均不应提交到仓库。

在 `apps/api` 目录运行 `node dist/index.js`，并通过 systemd 等进程管理器维护服务。Nginx 静态目录指向 `apps/web/dist`，页面路由回退到 `index.html`；`/api/` 与 `/socket.io/` 代理到后端，Socket.IO 代理需要支持 WebSocket Upgrade。对外访问由 Nginx 提供，防火墙限制后端端口只供服务器内部使用。

升级时先备份数据库和配置，再部署到新的发布目录；沿用原数据库路径和全部加密密钥，校验健康检查 `/api/health` 后再完成切换。数据库结构会在启动时自动升级，已有管理员与业务数据会保留。回滚涉及数据库结构时，应先停止服务，再一并恢复对应版本的数据库备份。备份与安装包中的 `.env`、数据库文件须保存在私有位置。

## 验证

```bash
pnpm typecheck
pnpm test
pnpm build
```

## 目录

```text
apps/api   业务 API、SQLite、工单分配、超时任务与消息通道适配
apps/web   管理后台与客服端 PWA
```

## 开源许可

本项目使用 [MIT License](./LICENSE)。
