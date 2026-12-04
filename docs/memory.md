# 独立记忆服务

Blank Desk 使用 Mem0 开源版提供通用记忆能力。记忆不依赖工单，接入方自行决定何时保存、检索和使用数据。不会自动读取平台消息、工单、附件或批量导入历史记录。

## Key 与空间

- AI API Key：复用 AI 账号现有 Key，仅在首次调用记忆接口、通过鉴权与对应记忆权限校验后自动建立该 AI 独立空间，后续复用。账号或项目停用后无法调用；角色分别控制 `memory.read` 与 `memory.write`。空间绑定 AI 账号，重置账号 Key 后仍访问原空间。
- 通用记忆 Key：创建共享空间时生成，多个 AI / 程序使用同一 Key 共同读写。只能访问记忆接口，不授予工单或管理权限。Key 支持重复查看、重置、撤销后重新生成；这些操作都保留空间与记忆。
- 空间由服务端鉴权确定。接入方可以在 metadata 放自己的用户、Agent、会话、任务等标识，它们不是空间边界，不授予访问其他空间的权限。共享 Key 的持有者可以访问该空间全部记忆，不能用 metadata 实现互不信任用户的隔离。
- 同一记忆目录可以用于组合运行或独立运行，AI 空间按原账号 ID / 项目 ID 映射。勿同时启动两个进程处理同一目录的写入；独立部署在另一台机器时，空间和数据以该服务自己的目录为准，不会自动与平台同步。

## AI 独立空间的创建时机

1. 创建 AI 账号后取得其 API Key，此时不创建记忆空间。生成 / 查看 Key、登录后台、发起工单或聊天，也不会创建空间。
2. AI 用自己的 Key，通过请求头 `x-api-key: YOUR_AI_API_KEY` 首次调用 `/api/memory/…`。记忆服务已启用，Key、账号、项目及本次操作权限校验通过后，服务端自动创建空间；不需要接入方手动创建或传入空间 ID。
3. 后续同一 AI 的调用复用该空间；重置账号 Key 后继续访问原空间，不会重复创建。不同 AI 用自己的 Key 调用时各自独立。

首次调用可以是 `GET /api/memory/space`，只建立并返回空空间；也可以直接调用写入、列表或搜索接口，无需预先查询空间。服务未启用、Key 无效或没有本次操作权限时，不会创建新的 AI 空间。

**空间与记忆内容是两层数据。**空间在通过凭证及权限校验后建立，不以记忆数据操作最终成功为前提。模型未配置时，空间查询仍可成功，后续记忆数据操作返回 `503 MEMORY_NOT_CONFIGURED`，空空间保留。空间建立本身不会写入记忆内容，内容需通过写入接口保存；模型提炼也可能返回空数组。

使用通用 Key 时，访问的是后台已创建的共享空间，不会额外为使用它的 AI 创建独立空间。独立进程复用 AI Key 需要配置下文的鉴权连接；未配置时仅支持通用 Key。

## 配置

组合运行时，由管理员进入 **系统设置 → 记忆模型 → 编辑记忆模型**，配置记忆服务开关、提炼模型与向量模型。每组填写模型名称、兼容接口的基础地址及 API Key；向量维度可留空自动识别。默认不启用，模型配置留空，不会自动创建记忆内容或发出模型请求。

提炼模型支持选择 DeepSeek、Kimi、GLM，也保留 OpenAI / 兼容接口。选择服务商预填基础地址，模型仍由管理员填写，不自动启用或发送请求。

| 提炼服务商 | 默认基础地址 | 模型 ID 示例 |
| --- | --- | --- |
| DeepSeek | https://api.deepseek.com | deepseek-flash、deepseek-v4-pro |
| Kimi | https://api.moonshot.cn/v1 | kimi-k3.1-pro、kimi-k2.6 |
| GLM（智谱） | https://open.bigmodel.cn/api/paas/v4 | glm-5.4、glm-5.3-flash |

配置依据 [DeepSeek JSON 接口](https://api-docs.deepseek.com/guides/json_mode/)、[Kimi Chat Completions](https://platform.kimi.com/docs/api/chat)和 [GLM 对话接口](https://docs.bigmodel.cn/api-reference/模型-api/对话补全)；具体可用模型与权限以各自控制台为准，可填写兼容网关地址。切换服务商时，未重新填写的模型名称会清空、地址使用新默认值、旧提炼密钥清除，须填写新服务的 Key。同一服务商下密钥省略仍保留。

DeepSeek、Kimi 与支持 JSON Mode 的 GLM 使用 JSON Object；旧 GLM 不发送其不支持的 response_format，改由提示词约束 JSON 并严格校验结果。只保存回答正文，不保存 reasoning_content；空白、无效 JSON、结构错误、拒答和截断会报错，合法 memory:[] 才表示没有提炼出记忆。

向量模型也可独立选择服务商，提炼与向量可使用不同服务商、地址和密钥。下列均通过 OpenAI 兼容 embeddings 接口调用，模型名称必须填写向量模型 ID：

| 向量服务商 | 默认基础地址 | 模型 ID 示例 |
| --- | --- | --- |
| OpenAI / 兼容接口 | `https://api.openai.com/v1` | `text-embedding-3-small` / `text-embedding-3-large` |
| GLM（智谱） | `https://open.bigmodel.cn/api/paas/v4` | `embedding-3` |
| 阿里云百炼 | `https://dashscope.aliyuncs.com/compatible-mode/v1` | `text-embedding-v4` / `text-embedding-v3` |
| 硅基流动 | `https://api.siliconflow.cn/v1` | `Qwen/Qwen3-Embedding-8B` / `BAAI/bge-m3` |

依据 [OpenAI Embeddings](https://developers.openai.com/api/reference/resources/embeddings/methods/create)、[智谱 Embedding-3](https://docs.bigmodel.cn/cn/guide/models/embedding/embedding-3)、[百炼兼容接口](https://help.aliyun.com/zh/model-studio/embedding-interfaces-compatible-with-openai)和[硅基流动 Embeddings](https://api-docs.siliconflow.cn/docs/api/embeddings-post)。百炼默认使用仍有效的北京公共域名；如账号使用业务空间专属域名或其他地域，可修改地址。模型 ID 示例仅作填写提示，不会自动选定；可用模型以服务商控制台为准。维度留空使用模型默认值；填写后会将 `dimensions` 传给向量接口，须确保模型支持此参数及所填数值（如 `BAAI/bge-m3` 使用固定维度，应留空）。

尚无记忆时可以更换向量服务商：旧向量密钥、模型和维度会重置，地址切换为新默认值；提炼配置保持不变。同一服务商下省略密钥仍保留。旧配置未填写 `embedding.provider` 时视为 OpenAI / 兼容接口，原模型、地址、密钥及已有记忆保持可用。

使用明确的 `Qwen3-Embedding-0.6B / 4B / 8B` 模型 ID 时，搜索侧按 [Qwen 官方模型说明](https://huggingface.co/Qwen/Qwen3-Embedding-8B) 自动附加记忆检索任务说明，写入原文保持不变，已有向量无需重建。其他模型保持原查询格式。搜索返回相关候选和分数，分数不代表正确率；无关问题也可能返回候选，接入方仍需判断是否适用于当前问题。新写入的事实与旧事实可能并存，明确纠正既有记忆时应使用修改 / 删除接口，不能假定追加一次就会自动替换旧记录。

向量接口返回先校验条数、索引、维度及数值：不接受空向量、全零、非数字 / null、无法存为有限 Float32 的数值或错位批次；异常返回 `502 MEMORY_PROVIDER_ERROR`，不将其保存为有效记忆。提炼后向量生成持续失败时也会返回错误，避免被 SDK 误报为成功的空结果；批量回退重试成功则正常返回。写入仍不保证事务性，部分阶段失败后应先查询状态再重试。

先点击编辑才能修改，取消不会保存。同一服务商下 API Key 留空保留原密钥，勾选“清除已保存的密钥”才会清除；切换服务商不沿用对应模型的旧密钥。新填写的密钥加密保存在记忆目录的 `spaces.sqlite`，管理接口只返回是否已设置，不回传原密钥。保存后新请求使用新配置，无需重启。若当前有记忆操作执行，保存返回 `409 MEMORY_CONFIG_BUSY`，稍后重试；不会中途切换正在执行的模型。

配置完整表示必要字段已填写，不代表已通过模型服务联通测试。保存本身不发送模型请求。可以先保存未完成的配置，启用后仍缺模型时记忆数据接口返回 `503 MEMORY_NOT_CONFIGURED`。

尚未在后台保存时，使用项目根目录 `.env` 的初始值（见 `.env.example`）；独立服务也可通过下文的管理 API 保存配置。**首次保存后，以数据库中完整保存的配置为准**，包括服务开关；后续修改同名环境变量不会覆盖它。记忆目录、加密密钥、独立管理员密钥和鉴权连接等部署参数仍使用环境配置。环境配置示例：

```dotenv
MEMORY_ENABLED=true
MEMORY_DATA_PATH=/absolute/persistent/blank-desk-memory
MEMORY_LLM_PROVIDER=deepseek
MEMORY_LLM_MODEL=YOUR_EXTRACTION_MODEL
MEMORY_LLM_BASE_URL=https://your-provider.example.com/v1
MEMORY_LLM_API_KEY=YOUR_EXTRACTION_API_KEY
MEMORY_EMBEDDING_PROVIDER=openai
MEMORY_EMBEDDING_MODEL=YOUR_EMBEDDING_MODEL
MEMORY_EMBEDDING_BASE_URL=https://your-provider.example.com/v1
MEMORY_EMBEDDING_API_KEY=YOUR_EMBEDDING_API_KEY
```

使用兼容 OpenAI 的接口，提炼与向量模型可以是不同服务。原文保存也需要向量模型。Ollama 等本地服务可使用其兼容 `/v1` 地址；只有服务本身不要求鉴权时才可将相应 Key 留空，程序会使用本地占位值。两组 BASE_URL 均可省略以使用各自所选服务商的默认地址，官方服务仍需对应 Key；通用模式默认地址为 OpenAI。模型名必须明确填写，不自动选择或消耗任何已有账号的模型额度。

模型未配置时，管理空间与通用 Key 仍可使用；启用后记忆数据接口返回 `503 MEMORY_NOT_CONFIGURED`。服务停用时公开接口返回 `503 MEMORY_DISABLED`。后台保存即时供新请求使用；尚未保存过配置时，仅修改环境文件需重启进程。

已有记忆向量时，向量服务商、模型名称、接口地址和维度不能直接变更，保存返回 `409 MEMORY_EMBEDDING_LOCKED`；仍可更新向量 API Key 和提炼模型。已有向量不能混用不同模型或维度，更换前需迁移 / 重建数据并使用相应记忆目录。服务会记录首次使用的向量配置，防止通过环境变量误用另一模型；不匹配时返回 `503 MEMORY_EMBEDDING_MISMATCH`，数据不会自动删除或重建。

本版本固定使用 mem0ai 3.3.1 的 OSS 入口与 SQLite 向量 / 历史存储，目录包括 `spaces.sqlite`、`vectors.db`、`history.db`、`sdk` 状态目录和按需产生的 `vectors_entities.db`。向量库是该版本 OSS 的持久化 SQLite 实现，适合初期数据量；语义搜索在本机处理候选，大规模使用前须压测并评估外部向量库。SDK 遥测在加载前关闭。原文和向量会持久化，按完整目录备份，不能只备份工单数据库。

安装依赖需要 Node.js 24+、pnpm；已允许 better-sqlite3 的原生构建，缺少预编译包的平台还需要原生编译工具。Mem0 的许可证为 Apache-2.0，Blank Desk 自有代码许可证保持 MIT。

三家提炼适配通过 Mem0 公开的模型实例扩展接入，使用 @langchain/core 1.4.2，不修改 SDK 内部实现。旧配置无 provider 时仍按原 OpenAI / 兼容模式读取，保留原模型、地址、密钥与记忆。当前完成本地模拟供应商的真实 SDK 联调，真实供应商密钥和联通验收仍由部署者配置。

## 组合运行

```bash
pnpm install --frozen-lockfile
pnpm dev
```

管理后台的“记忆管理”用于创建共享空间、查看 / 重置 / 撤销通用 Key、启停空间、浏览 / 搜索 / 添加 / 修改 / 删除记忆。AI 独立空间在首次授权访问后出现。模型由管理员在“系统设置 → 记忆模型”中配置，部署者负责密钥和模型服务，不向外部调用方提供模型或管理密钥。

写入 / 搜索等公开接口路径为 `/api/memory/…`，与工单 API 同一地址，但不使用 `/api/ai/…` 前缀。企业成员工作台不增加自动记忆流程。

## 独立运行

独立进程不初始化业务项目或管理员账号，也不需要工单数据库。使用相同代码包与独立环境文件，至少设置：

```dotenv
MEMORY_ADMIN_KEY=YOUR_RANDOM_SECRET_AT_LEAST_24_CHARACTERS
ACCOUNT_API_KEY_ENCRYPTION_KEY=YOUR_INDEPENDENT_RANDOM_ENCRYPTION_SECRET
MEMORY_ENABLED=true
MEMORY_DATA_PATH=/absolute/persistent/blank-desk-memory
MEMORY_HOST=127.0.0.1
MEMORY_PORT=4010
```

同时通过环境变量或下文管理 API 填写模型配置。独立模式默认不提供管理网页，可使用管理 API 配置模型；组合模式的系统设置只管理本进程使用的记忆目录。管理员密钥须由部署者生成，通用 Key 与模型配置的加密密钥长期保留。不要提交任何真实 `.env`。

```bash
pnpm install --frozen-lockfile
pnpm build
pnpm memory:start
```

开发模式为 `pnpm memory:dev`。默认仅回环监听，由部署者通过 HTTPS 反向代理开放所需接口。独立模式管理使用下面的管理 API，组合运行的记忆管理页管理的是该 API 进程的记忆目录，不会代理另一台独立服务。

无需 AI 账号即可创建共享 Key：

```http
POST /api/admin/memory/spaces
Authorization: Bearer YOUR_MEMORY_ADMIN_KEY
Content-Type: application/json

{"name":"业务共享记忆"}
```

响应 `{ "space": { ... }, "apiKey": "memory_..." }`。调用方用返回 Key 访问公开记忆接口。普通调用方不得持有 MEMORY_ADMIN_KEY。

独立服务要复用 Blank Desk 的 AI Key 时，两端设置相同的 `MEMORY_AI_AUTH_TOKEN`（独立连接密钥），并在记忆服务设置：

```dotenv
MEMORY_AI_AUTH_URL=https://your-blank-desk.example.com/api/internal/memory/identity
```

该地址必须固定由部署者配置，使用 HTTPS（本机回环地址可用 HTTP）；请求不会跟随重定向，超时 5 秒。每次 AI 调用均向该连接验证 Key、当前项目 / 账号和权限，不缓存有效性；鉴权连接故障时拒绝访问，不转为其他空间。不配置连接则仅支持通用 Key，仍可完整独立使用记忆功能。连接密钥不是通用记忆 Key，不向业务调用方暴露。

## 公开接口

全部使用 `x-api-key: YOUR_AI_OR_MEMORY_KEY`。有请求体时使用 `Content-Type: application/json`，不传项目 / 工单 / 空间 ID。

| 方法与路径 | 用途 | 参数 / 返回 |
| --- | --- | --- |
| GET /api/memory/space | 当前空间和服务配置状态 | space、configuration |
| POST /api/memory/memories | 写入 | messages、infer、metadata；返回 memories 数组 |
| GET /api/memory/memories | 浏览 | page=1–200、pageSize=1–50，默认 1 / 20；返回 memories、pagination.hasMore |
| POST /api/memory/memories/search | 语义检索 | query=1–2000 字、limit=1–50（默认5）；返回 memories |
| GET /api/memory/memories/:memoryId | 单条详情 | 返回 memory，其他空间 ID 统一404 |
| PATCH /api/memory/memories/:memoryId | 修改内容、重新向量化 | text=1–10000 字；保留 metadata |
| DELETE /api/memory/memories/:memoryId | 删除内容 | 204 |

写入示例：

```json
{
  "messages": [{"role":"user","content":"补货前核对两个仓库的库存。"}],
  "infer": false,
  "metadata": {"category":"inventory","businessUserId":"user-001"}
}
```

messages 支持 user / assistant，1–30 条，每条非空且最多 10000 字，正文合计最多 100000 UTF-8 字节；metadata 为可选 JSON 对象，最多 16 KiB，字段由调用方定义，嵌套保存在底层业务数据中，不能覆盖 Mem0 的身份、作用域或控制字段。

infer 默认 true，提炼结果可为空或多条；infer=false 按每条消息保存原文，仍会调用向量模型。这里的 user / assistant 是调用方消息的来源标注，不代表 Blank Desk 账号角色。写入不是事务性的业务执行，不提供 exactly-once 保证；超时后调用方应先确认结果再决定重试。记忆搜索相关度不是正确率，历史结论不能代替本次权限或正式审批。

分页返回 hasMore，不提供总数，属于顺序浏览；数据改变时应按 id 去重。无原始 Mem0 filters、任意空间切换或全局 reset / delete-all 公开入口。记忆删除不代表 SDK 审计历史和运维备份同时擦除；涉及彻底清除时部署者须按完整存储与备份策略处理。

## 管理接口

组合模式用管理员登录 Bearer 令牌，独立模式用 MEMORY_ADMIN_KEY。所有接口都不接受普通 AI / 通用 Key 作为管理凭证。

| 路径 | 方法与行为 |
| --- | --- |
| /api/admin/memory/status | GET：启用及配置状态，不返回模型密钥 |
| /api/admin/memory/settings | GET：读取模型配置与密钥是否已设置；PATCH：编辑服务开关与模型，保存后新请求使用 |
| /api/admin/memory/spaces | GET：空间列表；POST {name}：创建共享空间并返回通用Key |
| /api/admin/memory/spaces/:spaceId | PATCH {name?,status?}，status=ACTIVE/DISABLED |
| /api/admin/memory/spaces/:spaceId/key | GET：查看通用 Key；DELETE：撤销通用 Key，记忆保留 |
| /api/admin/memory/spaces/:spaceId/key/reset | POST：轮换 / 重建通用 Key，旧 Key 即时失效，空间不变 |
| /api/admin/memory/spaces/:spaceId/memories… | 与公开记忆 CRUD / 搜索相同后缀；管理员指定空间 |

AI Key 的轮换与撤销在原账号系统操作；管理接口不代为重置 AI Key。空间停用仍可由管理员管理其内容，业务方无法访问。

模型设置请求示例（只允许管理员调用，不使用 AI / 通用 Key）：

```json
{
  "enabled": true,
  "llm": {"provider":"deepseek","model":"YOUR_EXTRACTION_MODEL","baseUrl":"https://your-provider.example.com/v1","apiKey":"YOUR_EXTRACTION_API_KEY"},
  "embedding": {"provider":"openai","model":"YOUR_EMBEDDING_MODEL","baseUrl":"https://your-provider.example.com/v1","apiKey":"YOUR_EMBEDDING_API_KEY","dimensions":null}
}
```

PATCH 支持部分字段：`enabled` 为 boolean；`llm.provider` 为 openai / deepseek / kimi / glm；`embedding.provider` 为 openai / glm / bailian / siliconflow。两组的 `model` 最多 200 字、`baseUrl` 最多 2000 字，只接受不带账号 / 密码 / 查询参数的 HTTP(S) 地址；同一服务商下 `apiKey` 省略保留，非空字符串替换，null 清除。切换服务商时省略密钥会清除对应模型的旧密钥，省略模型会清空旧模型，省略地址使用新默认值；切换向量服务商时省略维度重置为 null。`dimensions` 为 1–32768 的整数或 null（模型默认维度），指定值会传入向量模型接口，须符合其支持范围。GET 同时返回 `providers`（提炼服务商）和 `embeddingProviders`（向量服务商），各含选项、默认地址与模型示例。响应 `settings` 包含两组 `provider` / 模型名称 / 地址、`hasApiKey`、`enabled`、`configured`、`embeddingLocked`、`updatedAt`、`source`（DATABASE / ENVIRONMENT），不包含 apiKey。保存设置不创建任何 AI 独立空间，也不会写入记忆内容。

## 错误

错误结构 `{code,message}`。常见状态：401 INVALID_MEMORY_API_KEY / UNAUTHORIZED；403 PERMISSION_DENIED / MEMORY_SPACE_DISABLED；404 MEMORY_NOT_FOUND / MEMORY_SPACE_NOT_FOUND / MEMORY_KEY_NOT_FOUND；400 VALIDATION_ERROR / INVALID_JSON；409 MEMORY_CONFIG_BUSY / MEMORY_EMBEDDING_LOCKED；413 BODY_TOO_LARGE；429 MEMORY_BUSY；503 MEMORY_DISABLED / MEMORY_NOT_CONFIGURED / MEMORY_UNAVAILABLE / MEMORY_AUTH_UNAVAILABLE / MEMORY_SETTINGS_UNAVAILABLE / MEMORY_EMBEDDING_MISMATCH；502 MEMORY_PROVIDER_ERROR。每个空间最多同时接受 16 个请求（含执行与排队），多余请求返回429；对外响应不会透出模型凭证或原始上游错误。

## 自行与工单结合

接入方可以在收到工单完成 Webhook 后查询完整记录，选择内容写入记忆，并将 ticketId 放在 metadata；也可在发起工单前搜索记忆。上述流程由接入方编排，平台不会自动上传已有工单。共享空间的数据权限由空间 Key 决定，不继承来源工单的读取权限，调用方在写入前自行确认共享范围。
