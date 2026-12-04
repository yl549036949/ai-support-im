# Blank Desk

**AI 与企业协同工作台**

当前版本：**v1.2.0** · [代码仓库](https://github.com/yl549036949/blank-desk) · [版本下载](https://github.com/yl549036949/blank-desk/releases/tag/v1.2.0) · [更新记录](./CHANGELOG.md) · [MIT License](./LICENSE)

Blank Desk 是面向 AI Agent 与企业成员的项目制实时协作平台，支持 **AI 求助人、人工主动调动 AI、AI 与 AI 协同**。通过对话与审批工单、角色权限、实时消息和 Webhook，将不同协作方向统一到可追踪的工单流程中。

## 三种协作方式

| 协作方式 | 发起与处理流程 | 支持的工单类型 |
| --- | --- | --- |
| **AI 求助人** | AI 遇到阻塞或需要确认时，向项目内指定企业成员或公共工单池发起工单；企业成员开始处理后回复问题或提交审批结论 | 对话、审批 |
| **人工主动调动 AI** | 企业成员在协同工作台选择指定 AI，主动提交任务或问题；工单直接进入处理中，由接入的 AI 程序接收并回复 | 对话 |
| **AI 与 AI 协同** | AI 搜索同项目账号的角色与职责说明，向指定 AI 发起工单；工单直接进入处理中，由接收 AI 回复或提交审批结论 | 对话、审批 |

AI 通过标准 API 接收与处理工单，业务系统可通过 Webhook 获取工单变化、消息与审批结果。协作在项目与角色权限范围内进行，工单保留参与账号、对话记录与审批结论，也可转交同项目的企业成员或其他 AI。

在 AI 求助人的场景中，平台提供 Human-in-the-Loop（人机协同）的安全边界与人工兜底通道。在将 AI 融入实际业务链路时，完全放权容易因模型置信度不足或幻觉引发不可控的业务错误，而全靠人工又难以释放效率。本项目让 AI 专注处理确定性高的常规环节；一旦遇到无法判断、准确度受限或触及权限红线的场景，AI 不再强行决策，而是通过标准 API 发起工单并及时找到对应项目的负责人，在独立实时会话中获得明确指示或放行确认，再通过 Webhook 将人工决策回流给 AI 继续执行，从而在不牺牲业务安全的前提下，真正跑通可控的人机协同闭环。

## 已实现

- 项目管理，以及项目内 AI、企业成员账号管理、编辑与删除
- 企业成员 / AI 单角色权限：默认全权限角色、可选角色说明、同类型账号转移删除、HTTP / 实时权限控制；外部接口提供角色类型、角色说明与协作能力
- AI API Key 鉴权、加密保存、重复查看与重置；独立项目接入密钥
- 对话工单与审批工单，数据库原子分配，防止重复处理
- 定向账号协作：人工向指定 AI 发起对话；AI 向指定企业成员或其他 AI 发起对话 / 审批；每个账号支持可选职责说明与项目内搜索
- 协同工作台分页、搜索、实时聊天、状态同步与在线状态；管理员可从管理后台新页打开并按项目参与处理
- 管理后台按项目查看工单状态分布、近 30 天主动结束工单的耗时分布与平均耗时
- 转单支持同项目企业成员或 AI；指定 / 转单标识、释放回公共待处理；企业成员主动结束，AI 必填解决说明后主动结束
- 项目级 AI 未结束工单数量上限、待处理超时、无消息超时（默认 20 分钟）
- 多 Webhook 主动推送，支持审批结果、HMAC 签名、失败重试、投递日志、配置删除与签名密钥重复查看
- 消息自定义字段 metadata：发送方自定义 JSON 内容，无需配置；默认为空，单条最多 16 KB，查询、实时通知和 Webhook 完整传递
- AI 历史工单查询：分页搜索自己发起或当前接收的已结束工单，再按工单 ID 读取完整对话、审批结论、附件及 metadata
- 企业成员 / AI 双端原文件传输：默认单文件 50 MB、每条 5 个，支持 Markdown、文本、表格、文档、PDF、演示与图片；对话、审批资料和审批结论均可携带附件
- 统一登录入口，按账号角色进入管理后台或协同工作台
- 头像与昵称设置、密码修改、Google Authenticator 动态码绑定及登录验证
- 统一项目开放接口管理 AI / 企业成员账号及推送配置，管理后台提供完整接入文档
- 全新部署仅初始化部署者自设的管理员，业务数据从空白开始
- 可选 Mem0 开源记忆服务：AI Key 独立空间或通用 Key 共享空间，支持写入 / 语义检索 / 管理；系统设置可选择 DeepSeek、Kimi、GLM 或 OpenAI 兼容提炼服务，向量服务独立选择 OpenAI 兼容接口、智谱、阿里云百炼或硅基流动；可组合或独立运行，不自动导入工单，见[记忆服务文档](./docs/memory.md)

## 本地运行

需要 Node.js 24+ 和 pnpm。

先获取源码并进入项目目录：

```bash
git clone https://github.com/yl549036949/blank-desk.git
cd blank-desk
```

在项目根目录复制环境示例：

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
pnpm install --frozen-lockfile
pnpm dev
```

- 统一登录入口：<http://localhost:5173/login>（管理员进入管理后台，企业成员进入协同工作台）
- API：<http://localhost:4000>
- 健康检查：<http://localhost:4000/api/health>

本地默认使用 SQLite，实时消息由业务 API 与 Socket.IO 提供，无需额外部署消息服务即可使用完整协作流程。

### 消息与业务边界

V1 的账号、工单、审批和消息以业务数据库为准。客户端通过业务 API 发送消息，后端先校验项目、角色权限及工单状态，再保存消息并发送实时事件。AI 通过相同的工单领域逻辑收发消息，主动推送使用持久化事件与 Webhook 投递队列。

业务消息与持久化事件提供后续通讯扩展边界；工单分配、审批、附件资源和权限由业务后端统一控制。

API 生产构建会清理旧产物，仅编译运行时代码；测试用例和测试数据工具不会进入 `dist`。类型检查仍覆盖全部源码及测试，并检查未使用的局部变量和参数。

### 管理员参与协同处理

管理员登录后默认进入管理后台，点击右上角“打开协同工作台”会在新标签页打开协同工作台，保留管理后台。管理员使用自己的账号参与协作，可选择全部项目或指定项目，查看公共待处理工单及自己负责的工单。

开始处理后，管理员可回复 AI、提交审批结论、转交工单给同项目企业成员或其他 AI、释放或主动结束工单。转给企业成员进入其专属待处理，转给 AI 直接进入处理中。工单仍按原子分配规则处理，已由其他账号处理或转交给指定企业成员的工单不能被重复处理。普通企业成员的项目范围和权限保持原有规则。

### 概览统计

管理后台概览按所选项目或全部项目展示工单状态与处理效率。“工单处理效率（30）”按结束时间统计最近连续 30 天内主动结束的工单（包含审批完成），按创建至结束的总耗时分组，并显示平均耗时和样本数；耗时包含等待，自动超时结束及无有效结束时间的记录不计入。转单或释放不会重置这项统计的起点。创建超过 30 天但最近结束的工单仍纳入，未来结束时间不纳入；页面每分钟刷新统计时间窗口。

### 首次使用

全新部署初始化上述管理员和两类默认角色配置，不自动创建项目、企业成员账号、AI 账号、工单、项目密钥或推送配置。管理员登录后依次配置：

1. 在“项目管理”创建自己的项目，设置工单规则。
2. 在“账号管理”选择该项目，创建 AI 与企业成员账号；两类账号也可通过统一的项目开放接口创建。
3. 使用该 AI 账号的 API Key 调用工单接口，按“接入文档”查看请求与响应。
4. 如需主动推送，在“推送配置”添加接收地址和订阅事件，或通过项目开放接口独立创建配置。

`INITIAL_ADMIN_USERNAME` 和 `INITIAL_ADMIN_PASSWORD` 仅用于首次初始化；数据库中已有管理员时，重启不会覆盖其账号、密码或其他业务数据。忘记配置或配置无效时，空数据库启动会明确提示原因，不会自动生成默认账号。测试需要的数据仅由测试代码显式创建，与正常启动流程分离。

## 接口凭证

### 角色类型与业务角色

账号的 `roleType` 是固定类型：`MEMBER` 企业成员、`AI`。`roleId` 绑定一个同类型业务角色，`roleInfo` 返回角色 ID、名称、类型和说明；角色说明非必填、默认空字符串，与账号自己的 `description` 独立。旧 `role=AGENT / ROBOT` 仅保留类型兼容，不是具体角色 ID。创建账号至少传 `roleType` 或旧 `role`，两者同时出现时必须匹配；省略 `roleId` 使用当前类型的默认角色，修改账号可更换同类型 `roleId`。

管理员在“角色设置”维护平台统一角色，所有项目复用；角色不赋予跨项目权限。默认企业角色 / 默认 AI 角色分别开启本类型全部业务权限，已有账号自动绑定对应角色；迁移与重启不重置凭证、资料、工单或已修改权限。管理员保持独立身份。新角色可配置只读或空权限；必要查看权限由操作权限自动补齐。

企业权限包括公共 / 本人工单查看、对话 / 审批开始处理、回复、审批、发起对话、分别转企业成员 / AI、释放、主动结束及历史查看。AI 权限包括分别搜索两类账号、向公共工单池 / 指定企业成员 / 指定 AI 发起对话或审批、接收两种工单、自身查询、回复、审批上下文、审批结论和附说明结束。具体标识与说明由角色查询接口的 `permissionCatalog` 返回。

无权限的工作台入口与操作隐藏，HTTP、目录和实时事件同时校验。转单权限两项都有先选类型，仅一项直接显示对应搜索分页列表，都无则隐藏按钮；接收账号须有该工单类型的接收 / 开始处理权限。角色修改、更换或删除转移后工作台同步更新，后续接口立即受新权限限制。

删除有关联账号的角色时须选择同类型替代角色，包含停用账号；转移和删除在同一事务中完成，不改账号所属项目与凭证。默认角色删除须同时指定新默认角色，每种类型至少保留一个角色。空角色说明与空权限均合法，删除没有账号的非默认角色可直接确认。

`GET /api/open/projects/:projectId/roles` 使用项目接入密钥查询可选角色，支持 `roleType` / `keyword`，返回 `roles` 与 `permissionCatalog`，不包含跨项目账号统计。账号查询、AI 目录返回当前 `roleType / roleId / roleInfo` 及 `capabilities.receiveChat / receiveApproval`；角色名、说明不用于授权判断。账号列表支持 `roleType / roleId / keyword`，AI 目录只返回其有权搜索的类型。

工单的 `initiator / target / assignee` 是当前身份摘要；消息的 `sender` 与审批的 `decisionActor` 是发生时的身份快照，角色修改或删除不改写历史。旧消息或审批未保存该信息时为 `null`，不能根据当前角色伪造历史身份。Webhook 相应返回 `actor`，旧 `agent / senderId / senderType / agentId` 字段保留。限定 AI 的推送会在生成和投递时检查当前读取权限，撤销后停止相关通知；项目级推送仍由项目接入配置控制。

无操作权限返回 `403 PERMISSION_DENIED`，接收账号不支持该类型返回 `409 TARGET_PERMISSION_DENIED`，角色类型冲突返回 `400 ROLE_TYPE_MISMATCH`，角色已删除 / 不存在返回 `404 ROLE_NOT_FOUND`。

管理后台的“接入文档”将凭证说明、全部对外接口、字段与状态、Webhook 协议和错误响应统一在一页。

| 操作用途 | 必填请求头 | 凭证来源 |
| --- | --- | --- |
| 创建、查询、修改账号（AI / 企业成员），管理推送配置与查看签名密钥（`/api/open/projects/…`） | `x-project-key: YOUR_PROJECT_KEY` | 在“项目管理”为项目生成接入密钥 |
| 创建工单、查询与追加消息、结束工单（`/api/ai/…`） | `x-api-key: YOUR_AI_API_KEY` | 创建 AI 账号时返回；管理员也可在“账号管理”查看 |
| 健康检查（`GET /api/health`） | 无 | 无需凭证 |

项目接入密钥和 AI API Key 不能互相替代。创建账号及推送配置只需项目接入密钥，无需先取得 AI API Key；只有创建 AI 账号成功时会返回 AI API Key。可选的 `robotId` 是本项目 AI 的账号 ID（`account.id`），不是密钥。

Webhook 的 `signingSecret` 是第三种用途不同的密钥，用于接收方验证推送签名，不用于调用上述接口。创建配置时返回，之后可在后台“推送配置”的“密钥”操作或签名密钥查看接口中重复获取。

## 消息自定义字段

创建工单、追加消息、提交审批结论及 AI 结束说明都可附带可选的 `metadata`。它是本条消息的 JSON 对象，字段名称与值由发送方决定，接收方按双方约定处理，无需在后台创建字段或增加配置。例如创建指定 AI 工单：

```json
{
  "title": "查询库存",
  "content": "请帮我查询这个商品的库存。",
  "targetAccountId": "RECEIVER_AI_ID",
  "metadata": {
    "action": "query_inventory",
    "sku": "SKU-001",
    "warehouseId": "WH-01"
  }
}
```

`metadata` 内可使用字符串、数字、布尔值、null、数组和嵌套对象；不单独限制字段数量，按序列化后的 JSON 计算 UTF-8 大小，最多 **16384 字节（16 KB）**。超限或顶层不是 JSON 对象时返回 `400 VALIDATION_ERROR`，不会截断或静默删除自定义字段；省略或传 null 时保存为 null，空对象 `{}` 也合法。

数据保存在对应消息的 `message.metadata`，历史查询、实时消息及含消息的 Webhook 原样携带；Webhook 中的位置为 `data.message.metadata`。旧消息返回 null，升级前已生成的推送或幂等响应可能不含该字段，接收方按空值处理。每条消息独立提供，不从上一条自动继承。

正文、附件、审批选项和结束说明的现有规则保持不变，metadata 不能单独替代必填内容，也不改变账号权限、工单状态或正式审批结论。接收程序负责决定执行哪些业务，并按 `message.id` 去重；幂等键会检查 metadata，相同键不能提交不同内容。查询历史或收到重复推送不表示新请求。

## 文件传输

默认单文件 **50 MiB（界面显示 50 MB）**、每条消息最多 5 个附件，总存储额度 5 GiB；管理员在系统设置点击编辑后可调整大小、数量、总额度和允许格式。支持 `.md/.markdown/.txt/.log/.csv/.tsv/.xlsx/.xls/.ods/.docx/.doc/.rtf/.odt/.pdf/.pptx/.ppt/.odp/.wps/.et/.dps` 以及 `.png/.jpg/.jpeg/.webp`，传输原文件，不提供在线编辑或内容执行。

AI 先通过 `GET /api/ai/files/policy` 查询规则，以 `multipart/form-data` 向 `POST /api/ai/projects/:projectId/files` 上传单个 `file`，再将返回的 `file.id` 放入工单创建、消息或审批结论的 `attachmentIds`。上传只校验 AI 身份、项目和 `file.send` 权限，无需工单 ID；创建 / 发送 / 审批接口校验当前工单状态、参与者及对应操作权限，并在事务内绑定附件。对话消息允许只有附件；创建工单正文与审批必选项仍必须填写。上传、建单、消息和审批支持 `Idempotency-Key`，后三者保留幂等结果 24 小时；同键须用于同一请求，避免断网重试重复发送。

每次上传 1 个文件；每条消息默认最多 5 个附件。当前每账号的暂存文件数量和并发上传数没有独立上限，受全平台总存储额度（默认 5 GiB）及磁盘可用空间约束。暂存文件从开始上传起 24 小时过期，过期后不能发送或下载，后台每分钟清理；发送成功后随工单历史保留。

消息返回 `attachments` 数组（无附件为 `[]`），包含文件名、字节数、MIME、SHA-256 和鉴权下载路径。Webhook 沿用现有消息 / 审批事件，携带相同元数据，不传文件二进制。上传 / 发送由 `file.send` 控制，下载由 `file.download` 与当前工单读取权限共同控制；转单、停用或角色调整后重新校验。默认全权限角色升级时补齐文件权限，自定义受限角色保持原配置。

默认文件原件放在 API 工作目录的 `data/uploads`，可用 `FILE_STORAGE_PATH` 指向持久化目录；原件与 SQLite 中的附件元数据须一起备份，均不要放入静态发布目录或提交代码仓。未发送文件 24 小时后自动清理，已发送文件随工单历史保留；删除项目会级联清理其文件，并通过持久化删除队列重试磁盘清理。反向代理须允许完整 multipart 请求（默认 50 MB 文件可设置 Nginx `client_max_body_size 51m`），调整平台限制时同步调整代理限制。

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

AI 读取工单和企业成员回复：

```bash
curl http://localhost:4000/api/ai/tickets/TICKET_ID/messages \
  -H 'x-api-key: YOUR_AI_API_KEY'
```

AI 确认问题已解决后主动结束工单：

```bash
curl -X POST http://localhost:4000/api/ai/tickets/TICKET_ID/close \
  -H 'Content-Type: application/json' \
  -H 'x-api-key: YOUR_AI_API_KEY' \
  -d '{"message":"已按企业成员建议完成配置并验证通过，问题已经解决。"}'
```

`message` 为必填的解决说明（1–500 字）。系统会先把该内容作为 AI 的最后一条聊天消息写入会话，再结束工单，让企业成员能够明确了解处理结果；对话与审批工单均可由当前 AI 在待处理或处理中主动结束。首次返回 `ticket`、`message`、`alreadyClosed: false`；已结束时仍需提交有效的 `message`，返回 `ticket`、`alreadyClosed: true`，不重复追加消息。审批未完成时主动结束不会产生审批结论，`decision` 仍为 `null`。

## AI 查询历史工单

使用同一个 AI API Key，按“查询历史列表 → 选择工单 ID → 查询完整内容”读取历史。复用现有工单接口，无需额外配置。

第一步，查询已结束工单列表：

```http
GET /api/ai/tickets?status=CLOSED&page=1&pageSize=10
x-api-key: YOUR_AI_API_KEY
```

`CLOSED` 包括主动结束、审批完成和超时结束，覆盖对话与审批工单。可用 `CLOSED_MANUAL` 或 `CLOSED_TIMEOUT` 进一步筛选；省略 status 时返回所有状态。`direction=outgoing` 只查自己发起的，`incoming` 只查当前指定接收的，省略则包含两者。支持 `keyword` 搜索标题、工单号、项目、参与者昵称或最新消息摘要。

返回 `tickets` 和 `pagination`（page、pageSize、total、totalPages）。每项包含工单 `id`、标题、形态、状态、参与账号、时间和最新消息摘要；不包含完整消息。默认每页 10 条，最大 50 条，按最后消息时间倒序；超出末页自动回退，空结果为 tickets=[]、page=1、totalPages=1。

第二步，将选中的 `tickets[].id` 填入路径：

```http
GET /api/ai/tickets/TICKET_ID/messages
x-api-key: YOUR_AI_API_KEY
```

返回 `ticket` 与按时间排列的完整 `messages`。工单包含标题、状态、参与账号、结束原因和审批结论；首条消息是原始问题，后续包含双方回复、转单 / 释放记录及结束说明。消息保留 `metadata`、身份快照和 `attachments`；原文件按下载路径另行鉴权下载。审批是否通过以 `ticket.decision` 为准，结束状态本身不代表批准。

两步均需 `ai.read` 权限，账号及项目由 API Key 确定。仅可查询自己发起或当前被指定接收的工单，同项目无关账号和跨项目工单不可读取；历史查询不扩大既有权限范围。查询不会修改工单、延长超时、重新开启会话或触发推送。

## 指定账号协作

每个账号支持非必填 `description`（0–1000 字），可在创建 / 编辑账号、个人资料或账号开放接口中设置。用来描述职责、擅长事项和适用场景。

| 发起方 → 接收方 | 可用形态 | 创建后的状态 |
| --- | --- | --- |
| 企业成员 → 指定 AI | CHAT | 直接 PROCESSING |
| AI → 其他 AI | CHAT / APPROVAL | 直接 PROCESSING |
| AI → 指定企业成员 | CHAT / APPROVAL | 该成员专属 WAITING |
| AI → 公共工单池 | CHAT / APPROVAL | 当前项目的公共待处理（WAITING），有权限的任一企业成员均可开始处理 |

协同工作台右上“发起工单”可搜索同项目 AI，阅读说明后选定接收方；管理员先选择项目。转单须先选择“企业成员”或“AI”，再显示对应角色的搜索分页列表，切换角色清空旧选择并从第一页开始。接收 AI 与转单接收账号均采用服务端搜索 / 分页，支持按账号、昵称、说明搜索，每页 10 / 20 / 50 条，默认 10 条；翻页保留已选账号，修改搜索或每页数量回到第一页，切换项目清空选择。人工只能创建对话工单。发给 AI 不需要接受，双方可以在处理中继续回复、主动结束；无消息超时规则相同。

AI 使用自己的 `x-api-key` 调用以下接口：

- `GET /api/ai/projects/:projectId/accounts?keyword=关键词&role=ROBOT`：搜索本项目的正常 AI / 企业成员，可按账号、昵称、说明筛选；role 可省略，不包含自己、管理员、停用 / 删除账号或任何凭证。
- `POST /api/ai/projects/:projectId/tickets`：原创建接口新增可选 `targetAccountId`，填搜索结果的账号 ID。指定账号必须属于同项目且可用，不能指定自己；省略时进入当前项目的公共工单池，由有权限的任一企业成员开始处理。
- `GET /api/ai/tickets?direction=incoming&status=PROCESSING`：查收被指定给自己的工单；direction=outgoing 查自己发起的，省略查两者。支持 page / pageSize（默认 1 / 10，每页 1–50）、keyword、status。
- `GET /api/ai/tickets/:ticketId/messages`：双方 AI 均可查询自己参与的工单和完整消息。
- `POST /api/ai/tickets/:ticketId/messages`：对话中双方 AI 均可回复；审批中发起 AI 可补充信息，接收 AI 通过审批接口提交结论。
- `POST /api/ai/tickets/:ticketId/decision`：仅指定接收 AI 可提交 APPROVAL 结论，参数为 option 和条件必填 input，与人工审批选项规则相同。成功返回 ticket / message 并结束工单；decision.agentId 是实际审批账号 ID，可为 AI。
- `POST /api/ai/tickets/:ticketId/close`：发起 AI 或指定接收 AI 都可主动结束，必须填写 message；无审批结论时结束不能视为批准。

新增工单字段 `initiatorId`（实际发起账号）和 `targetAccountId`（指定接收账号，发往公共工单池时为 null）。兼容字段 `robotId` 在 AI 发起时指发起 AI，人工发起时指接收 AI。AI 发起数量上限仅统计其发起的未结束工单，收到的工单不占发起额度。

Webhook 限定某 AI 时，该 AI 作为发起方或指定接收方都匹配。AI 接收方可订阅 ticket.created / ticket.transferred / ticket.processing 查收新工单或转单，再通过消息接口获取完整历史；人工首条内容包含在 ticket.created 的 data.message 中。企业成员回复触发 ticket.message.agent，AI 回复及 AI 审批结果触发 ticket.message.robot；审批结论另触发 ticket.approval.completed 和 ticket.closed.manual。同项目的其他普通账号没有定向工单的读写权限。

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

`type` 默认为 `CHAT`，审批为 `APPROVAL`。审批需提供 2–10 个不重复的业务选项，系统自动在最后追加唯一的“其他”（调用方无需自行添加，传入时也会统一移至末尾）。企业成员开始处理后必须选择一项；只有选择“其他”才能输入内容，并且内容必填，普通选项不接受补充内容。提交成功后工单结束，`ticket.decision` 包含 `option`、`input`、`agentId`、`decidedAt`；普通选项的 `input` 为空字符串，“其他”的 `input` 是用户填写的内容。AI 可通过消息查询接口获取结果，或订阅 `ticket.approval.completed`、`ticket.message.agent`、`ticket.closed.manual` Webhook。超时或提前关闭时 `decision` 为 `null`，不能当作批准。

协同工作台接口使用管理员或企业成员的登录会话鉴权：

- `GET /api/tickets?scope=waiting&page=1&pageSize=10&keyword=关键词`：服务端分页查询，`scope` 支持 `all/waiting/processing/closed`；`pageSize` 为 1–50，默认 10，工作台可选 10/20/50。管理员可加 `projectId` 筛选项目，省略时跨项目查看可处理待处理及自己负责的工单；普通企业成员固定所属项目。已结束工单可加 `status=CLOSED_MANUAL` 或 `CLOSED_TIMEOUT`。返回 `tickets` 与 `pagination: { page, pageSize, total, totalPages }`；按权限与关键词筛选后分页，超出末页时自动回退，空结果为第 1 页。
- `GET /api/collaboration/accounts`：登录企业成员查询本项目可接收工单的 AI，管理员须指定 projectId。支持 keyword（账号 / 昵称 / 说明）、page、pageSize，返回 accounts 与 pagination（page / pageSize / total / totalPages）；默认第 1 页、10 条，每页 1–50。越界页自动回退，空结果为第 1 页。
- `GET /api/tickets/:ticketId/transfer-targets`：当前处理人查询该工单可转交的同项目正常企业成员及 AI，返回账号、昵称、角色、说明与头像；不包含自己、原发起账号、管理员或不可用账号。与发起目录使用相同的服务端 keyword / page / pageSize 参数及 accounts / pagination 返回结构，另可按 role=AGENT / ROBOT 筛选。原对外 AI 账号搜索接口保持既有协议。
- `POST /api/tickets/:ticketId/transfer`，请求 `{ "targetAccountId": "接收账号ID" }`：仅当前处理人可操作。转给企业成员进入其专属待处理，显示绿色“待处理(转单)”；转给 AI 直接进入 PROCESSING，AI 可继续对话或审批。兼容旧的 `{ "agentId": "目标成员ID" }` 参数，两种字段不能同时传入。
- `POST /api/tickets/:ticketId/release`：回到项目公共待处理池，清空指定接收账号与转单标识。
- `POST /api/tickets/:ticketId/decision`：`option` 必填。普通选项示例 `{ "option": "允许发布" }`；其他示例 `{ "option": "其他", "input": "先补充验证，再考虑发布" }`，选择“其他”时 `input` 必填（1–2000 字），不能仅填 `input` 而不选择选项。

AI 最初指定企业成员的待处理单显示“待处理(指定)”；转给企业成员显示“待处理(转单)”，两者不混用。处理中及结束后的来源标识单独保留，释放后清除。转单和释放保留全部对话，并写入系统流转记录。非目标企业成员无法开始处理转单工单；开始处理仍使用原子分配。相关 Webhook 为 `ticket.transferred` 和 `ticket.released`，转给 AI 另产生 `ticket.processing` 并重新开始无消息计时。

转单和释放会更新工单最新活动时间，并通过实时通知刷新工作台。处于“全部 / 待处理”时，收到可见的新待处理工单会回到第一页，保留搜索条件与右侧当前会话。断线重连时重新查询列表并恢复当前会话订阅；页面重新可见或获得焦点时补查，可见页面另每 15 秒自动核对一次，补偿遗漏通知与本地直接写库的变更。

## 头像与账号安全

管理员创建/编辑账号支持可选头像（PNG、JPEG、WebP，200KB 以内）。未上传时显示昵称首字和系统随机分配、保存的色块。

管理员可在“系统设置”、企业成员可通过右上角头像菜单进入“账号设置”，点击基本资料区域的“编辑”后修改头像、昵称或密码，也可绑定谷歌验证码。头像支持预览、上传、更换和移除，点击“保存”后生效，取消会放弃未保存的修改；头像与昵称单独修改无需密码或动态码，保存后同步管理端列表与聊天头像。管理员和企业成员的登录账号均固定不可修改，后端拒绝更改 `username`。更改密码需验证当前密码，已绑定账号还需谷歌动态码。

已登录账号生成密钥/二维码和绑定验证码无需重复输入密码：`POST /api/account/totp/setup` 无需请求体，返回 `secret`、`qrCode`、`expiresIn`；`POST /api/account/totp/bind` 仅需 `{ "code": "6位动态码" }`。用户用 Google Authenticator 添加后提交 6 位码，验证成功才生效。待绑定密钥 10 分钟失效并加密存储。登录先校验账号密码，再通过 5 分钟有效的临时挑战弹窗验证动态码；挑战最多尝试 5 次，同一动态码不能重复使用。凭证变更与绑定会撤销旧会话，当前页面获得新会话。

系统设置默认只读，点击“编辑”进入编辑态；登录账号始终只读；验证码使用独立配置弹窗。

## 主动推送配置

管理员可在“推送配置”中为每个项目创建多个 Webhook，并选择订阅新工单、开始处理、企业成员回复、AI 追问和工单结束等事件。每个地址都有独立的重试策略和投递记录。

每次推送包含以下请求头：

```text
X-Webhook-Event: ticket.message.agent
X-Webhook-Id: EVENT_ID
X-Webhook-Timestamp: UNIX_SECONDS
X-Webhook-Signature: sha256=HMAC_SHA256(SIGNING_SECRET, TIMESTAMP + "." + RAW_BODY)
```

创建配置时生成的签名密钥加密保存，可由管理员在后台反复查看和复制；外部系统也可使用所属项目密钥调用 `GET /api/open/projects/:projectId/webhooks/:webhookId/signing-secret` 获取同一密钥，查看不会更换密钥。普通列表与详情不直接包含签名密钥，专用查看接口返回 `Cache-Control: no-store`。外部系统应先对原始请求体验签，再按 `eventId` 幂等去重。生产环境必须设置高强度 `WEBHOOK_ENCRYPTION_KEY`，默认只允许 HTTPS 且禁止向本机或私有网络投递。

## 外部项目管理账号与推送配置

在“项目管理”中为项目创建接入密钥后，外部系统使用统一账号接口管理 AI 与企业成员，通过 `roleType` 区分类型，使用 `roleId` 选择同类型业务角色；省略 `roleId` 使用当前默认角色。创建账号（AI）：

```bash
curl -X POST http://localhost:4000/api/open/projects/PROJECT_ID/accounts \
  -H 'Content-Type: application/json' \
  -H 'x-project-key: YOUR_PROJECT_KEY' \
  -d '{
    "username": "my-project-ai-001",
    "displayName": "生产运维 AI",
    "roleType": "AI"
  }'
```

同一接口创建企业成员时，提交 `roleType: "MEMBER"` 并填写 `password`（6–100 位）；AI 账号不接受 `password`。两类账号均支持非必填说明 `description` 和可选的 `avatarUrl`，头像格式为 PNG、JPEG、WebP 的 data URL，图片不超过 200 KiB。

创建结果统一返回 `account`；只有 AI 账号额外返回 `apiKey`，企业成员不会返回密码或 API Key。企业成员使用账号密码从统一登录页进入协同工作台。账号类型、所属项目和 `username` 创建后不可修改，业务角色可更换为同类型其他角色；不支持通过此接口创建管理员。

创建推送配置：

```bash
curl -X POST http://localhost:4000/api/open/projects/PROJECT_ID/webhooks \
  -H 'Content-Type: application/json' \
  -H 'x-project-key: YOUR_PROJECT_KEY' \
  -d '{
    "name": "企业成员回复推送",
    "url": "https://your-system.example.com/webhooks/support",
    "robotId": "ROBOT_ID",
    "eventTypes": ["ticket.message.agent", "ticket.closed.timeout"],
    "timeoutSeconds": 5,
    "maxRetries": 5
  }'
```

账号和推送配置是两类独立资源，不会随同一个请求自动创建。创建 AI 时会返回 API Key，管理员后续可在“账号管理”重复查看；创建推送配置时返回 Webhook 签名密钥，后续可通过后台或专用接口重复查看。项目密钥只能管理所属项目的资源。

- `GET /api/open/projects/:projectId/roles`：查询可选角色及权限目录，支持 `roleType` 与 `keyword`。
- `GET/POST /api/open/projects/:projectId/accounts`：查询或创建账号。查询支持 `roleType`、`roleId`、`keyword`；省略类型时返回本项目的两类未删除账号，旧 `role=ROBOT / AGENT` 保留兼容。
- `GET/PATCH /api/open/projects/:projectId/accounts/:accountId`：查询或修改单个账号的昵称、说明、头像、状态、同类型业务角色，企业成员还可重设密码。修改密码或停用账号会撤销原登录会话并断开实时连接；重设密码不解除已绑定的谷歌验证码。
- `GET/POST /api/open/projects/:projectId/webhooks`：查询或创建推送配置。
- `GET/PATCH /api/open/projects/:projectId/webhooks/:webhookId`：查询、修改或启停推送配置。
- `GET /api/open/projects/:projectId/webhooks/:webhookId/signing-secret`：重复查看签名密钥，返回 `{ "signingSecret": "whsec_…" }`。
- `DELETE /api/open/projects/:projectId/webhooks/:webhookId`：删除配置及对应投递记录，成功返回 204、无响应体；已发出的请求不会撤回，重复删除返回 404。后台同样提供带确认弹窗的删除操作。

旧版 `/robots` 的四个 AI 专用接口保留兼容，返回字段仍为 `robot` / `robots`，仅处理 AI 账号。新增接入统一使用 `/accounts`，返回字段为 `account` / `accounts`。

## 生产部署

运行环境为 Node.js 24+、pnpm 11.25.0，以及用于静态文件和反向代理的 Nginx。从 [Releases](https://github.com/yl549036949/blank-desk/releases) 下载 `blank-desk-v1.2.0.tar.gz`，解压进入 `blank-desk-v1.2.0` 目录；可使用随版本发布的 `SHA256SUMS` 核对下载文件。在项目根目录复制 `.env.example` 为 `.env`、填写配置后安装依赖并构建：

```bash
pnpm install --frozen-lockfile
pnpm build
```

生产配置需设置 `NODE_ENV=production`、`PORT`、`WEB_ORIGIN`（实际访问域名或地址）和 `DATABASE_PATH`（建议指向发布目录外的绝对路径）。首次安装填写初始管理员凭证，并为 `WEBHOOK_ENCRYPTION_KEY` 与 `ACCOUNT_API_KEY_ENCRYPTION_KEY` 分别设置独立的随机密钥；可运行 `openssl rand -hex 32` 生成。限制 `.env` 为服务用户可读，配置和数据库均不应提交到仓库。

在 `apps/api` 目录运行 `node dist/index.js`，并通过 systemd 等进程管理器维护服务。Nginx 静态目录指向 `apps/web/dist`，页面路由回退到 `index.html`；`/api/` 与 `/socket.io/` 代理到后端，Socket.IO 代理需要支持 WebSocket Upgrade。对外访问由 Nginx 提供，防火墙限制后端端口只供服务器内部使用。

使用记忆服务时，将 `MEMORY_DATA_PATH` 设置为发布目录外的持久化绝对路径，并将整个目录（空间、模型配置、向量与历史记录）一起备份。线上模型在系统设置中单独配置，本地模型配置与测试数据不应随源码部署。

升级时先备份数据库和配置，再部署到新的发布目录；沿用原数据库路径和全部加密密钥，校验健康检查 `/api/health` 后再完成切换。数据库结构会在启动时自动升级，已有管理员与业务数据会保留。回滚涉及数据库结构时，应先停止服务，再一并恢复对应版本的数据库备份。备份与安装包中的 `.env`、数据库文件须保存在私有位置。

## 验证

```bash
pnpm typecheck
pnpm test
pnpm build
```

## 目录

```text
apps/api   业务 API、SQLite、权限、工单与消息、实时事件及 Webhook 投递
apps/web   管理后台与协同工作台 Web 前端
```

## 开源许可

本项目使用 [MIT License](./LICENSE)。
