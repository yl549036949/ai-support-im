export type DocAuth = 'project' | 'ai' | 'memory';
export type DocParameter = [name: string, location: string, type: string, description: string];
export interface DocEndpoint {
  id: string;
  group: 'accounts' | 'webhooks' | 'tickets' | 'files' | 'memory';
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  path: string;
  title: string;
  auth: DocAuth;
  description: string;
  parameters?: DocParameter[];
  body?: object;
  response: object | null;
  responseStatus?: 200 | 201 | 204;
  result: string;
  notes?: string[];
  variants?: { label: string; body: object; response: object }[];
  variantLabel?: string;
  requestExample?: string;
  binaryResponse?: boolean;
}

export const docCredentials = {
  project: { name: '项目接入密钥', header: 'x-project-key', placeholder: 'YOUR_PROJECT_KEY' },
  ai: { name: 'AI API Key', header: 'x-api-key', placeholder: 'YOUR_AI_API_KEY' },
  memory: { name: 'AI API Key / 通用记忆 Key', header: 'x-api-key', placeholder: 'YOUR_MEMORY_OR_AI_KEY' },
} as const;

const at = '2026-12-02T02:00:00.000Z';
const metadataParameter: DocParameter = ['metadata', 'Body', 'object / null · 可选 · ≤16 KB', '本条消息的自定义 JSON 对象，字段名与内容由发送方定义，无需配置；不限制字段个数，序列化后 UTF-8 最多 16384 字节'];
const aiRole = { id: 'AI_ROLE_ID', name: '默认 AI 角色', roleType: 'AI', description: '' };
const memberRole = { id: 'MEMBER_ROLE_ID', name: '业务审批员', roleType: 'MEMBER', description: '负责业务审批与异常核验' };
const robot = {
  roleType: 'AI', roleId: aiRole.id, roleInfo: aiRole, capabilities: { receiveChat: true, receiveApproval: true },
  id: 'ROBOT_ID', projectId: 'PROJECT_ID', username: 'operations-ai-001',
  displayName: '运维 AI', description: '处理发布与环境配置问题', role: 'ROBOT', status: 'ACTIVE', createdAt: at,
};
const agent = {
  roleType: 'MEMBER', roleId: memberRole.id, roleInfo: memberRole, capabilities: { receiveChat: true, receiveApproval: true },
  id: 'AGENT_ID', projectId: 'PROJECT_ID', username: 'member-chen',
  displayName: '成员小陈', description: '负责人工复核与业务审批', role: 'AGENT', status: 'ACTIVE', createdAt: at,
};
const aiIdentity = { id: robot.id, username: robot.username, displayName: robot.displayName, description: robot.description, roleType: robot.roleType, roleId: robot.roleId, roleInfo: robot.roleInfo };
const memberIdentity = { id: agent.id, username: agent.username, displayName: agent.displayName, description: agent.description, roleType: agent.roleType, roleId: agent.roleId, roleInfo: agent.roleInfo };
const receiverIdentity = { ...aiIdentity, id: 'RECEIVER_AI_ID', username: 'inventory-ai', displayName: '库存 AI', description: '查询库存及补货建议' };
const webhook = {
  id: 'WEBHOOK_ID', projectId: 'PROJECT_ID', name: '人工协助结果',
  url: 'https://your-system.example.com/webhooks/support', robotId: null,
  eventTypes: ['ticket.message.agent', 'ticket.approval.completed', 'ticket.closed.manual', 'ticket.closed.timeout'],
  status: 'ACTIVE', timeoutSeconds: 5, maxRetries: 5, createdAt: at, updatedAt: at,
};
export const docWebhookEvents = [
  ['ticket.created', '工单创建', 'ticket、message'],
  ['ticket.processing', '企业成员开始处理，或发给 AI 后自动开始', 'ticket、agent（处理账号 id、displayName，自动处理另含 role）'],
  ['ticket.message.agent', '企业成员消息（含审批结果消息）', 'ticket、message；审批完成时另含 decision'],
  ['ticket.message.robot', 'AI 消息、AI 审批结果或结束说明', 'ticket、message；AI 审批完成时另含 decision'],
  ['ticket.approval.completed', '审批完成', 'ticket、message、decision'],
  ['ticket.closed.manual', '主动结束或审批完成', 'ticket、reason；审批完成时为 ticket、message、decision'],
  ['ticket.closed.timeout', '待处理超时或处理中无消息超时', 'ticket、reason'],
  ['ticket.transferred', '转给企业成员进入待处理，转给 AI 直接处理中', 'ticket、message（SYSTEM）；AI 转单另触发 ticket.processing'],
  ['ticket.released', '释放到当前项目的公共工单池', 'ticket、message（SYSTEM）'],
] as const;
const eventTypes = docWebhookEvents.map(([event]) => event);
const ticket = {
  initiator: aiIdentity, target: null, assignee: null, decisionActor: null,
  initiatorId: 'ROBOT_ID', targetAccountId: null,
  id: 'TICKET_ID', projectId: 'PROJECT_ID', robotId: 'ROBOT_ID', title: '生产发布需要确认',
  type: 'CHAT', options: [] as string[], decision: null, status: 'WAITING', assigneeId: null,
  transferred: false, waitingExpiresAt: null, expiresAt: null, acceptedAt: null,
  closedAt: null, closeReason: null, lastMessageAt: at, createdAt: at,
};
const message = {
  metadata: null,
  attachments: [],
  sender: aiIdentity,
  id: 'MESSAGE_ID', ticketId: 'TICKET_ID', senderId: 'ROBOT_ID', senderType: 'ROBOT',
  senderName: '运维 AI', content: '测试已经通过，是否允许发布到生产环境？', createdAt: at,
};
const processingTicket = { ...ticket, assignee: memberIdentity, status: 'PROCESSING', assigneeId: 'AGENT_ID', acceptedAt: at, expiresAt: '2026-12-02T02:20:00.000Z' };
const approvalBody = {
  title: ticket.title, content: message.content, type: 'APPROVAL', options: ['允许发布', '暂不发布', '需要更多信息'],
};
const resolution = '已按企业成员建议完成配置并验证通过，问题已经解决。';
const directAiTicket = { ...processingTicket, target: receiverIdentity, assignee: receiverIdentity, targetAccountId: 'RECEIVER_AI_ID', assigneeId: 'RECEIVER_AI_ID', waitingExpiresAt: null };
const historyReply = '已核对库存，当前可售 42 件。';
const historyTicket = { ...directAiTicket, title: '库存查询', status: 'CLOSED_MANUAL', closedAt: at, closeReason: `AI 主动结束：${historyReply}` };
const historyMessages = [
  { ...message, content: '请查询 SKU-001 的可售库存。', metadata: { sku: 'SKU-001' } },
  { ...message, id: 'CLOSE_MESSAGE_ID', sender: receiverIdentity, senderId: 'RECEIVER_AI_ID', senderName: '库存 AI', content: historyReply, metadata: { available: 42 } },
];
const memoryItem = { id: 'MEMORY_ID', memory: '补货前先核对两个仓库的库存。', metadata: { category: 'inventory' }, createdAt: at, updatedAt: at };

export const docFile = { id: 'FILE_ID', name: '核对结果.xlsx', size: 24576, extension: 'xlsx',
  mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', sha256: '0123456789abcdef'.repeat(4), downloadPath: '/api/ai/files/FILE_ID/download' };
export const integrationEndpoints: DocEndpoint[] = [
  {
    id: 'memory-space', group: 'memory', method: 'GET', path: '/api/memory/space', title: '查询当前记忆空间', auth: 'memory',
    description: '使用 AI 自己的 API Key 查询独立空间；首次调用时，在记忆服务启用且账号、项目与 memory.read 权限校验通过后自动创建空空间，再返回空间信息。创建 AI 账号或仅使用工单 / 聊天功能不会创建空间。也可以使用通用 Key 查询后台已创建的共享空间。请求无需项目 ID、工单 ID 或空间 ID。',
    response: { space: { id: 'SPACE_ID', name: '运维 AI', kind: 'AI', ownerId: 'AI_ACCOUNT_ID', projectId: 'PROJECT_ID', status: 'ACTIVE', keyPrefix: null, hasKey: false, createdAt: at }, configuration: { enabled: true, configured: true, engine: 'mem0-oss', maxMetadataBytes: 16384, maxPage: 200, maxPageSize: 50 } },
    result: '200 · space：本次创建或复用的当前空间；configuration：启用、模型配置状态及限制。此接口不写入记忆内容；模型留空时仍可查询 / 创建空空间，记忆数据操作返回 503 MEMORY_NOT_CONFIGURED。',
    notes: ['无需先调用此接口：用 AI Key 首次调用其他记忆接口，通过鉴权与对应记忆权限校验后，同样会自动建立空间。空间建立发生在记忆数据操作前，不以首条记忆写入成功为前提。服务未启用、Key 无效或缺少本次操作权限时，不创建新的 AI 空间。', '空间绑定 AI 账号，后续复用同一空间；重置 AI Key 不产生新空间或清空内容。示例 hasKey=false / keyPrefix=null 表示此空间不单独生成通用 Key，AI 使用账号原有 Key。', '通用 Key 返回 kind=SHARED、ownerId=null、projectId=null；其空间在后台创建，用它调用不会额外创建 AI 独立空间。通用 Key 重置或撤销不删除记忆。', '独立记忆进程默认监听 4010；调用时使用部署者提供的记忆服务地址，与平台地址可以不同。'],
  },
  {
    id: 'memory-add', group: 'memory', method: 'POST', path: '/api/memory/memories', title: '写入记忆', auth: 'memory',
    description: '调用方决定何时写入和保存哪些信息。infer=true 由模型提炼，infer=false 按每条消息原文保存。两种模式均需向量模型；提炼可返回零条或多条记忆。不会自动读取工单、聊天或附件。',
    parameters: [['messages', 'Body', 'object[] · 必填 · 1–30', '每项 role=user / assistant，content 为非空文字，单条最多 10000 字、正文总量最多 100000 UTF-8 字节'], ['infer', 'Body', 'boolean · 可选', '默认 true；false 原文保存，仍会调用向量模型'], ['metadata', 'Body', 'object / null · 可选 · ≤16 KB', '自定义业务数据，可自行放用户、会话、任务或工单标识；不会改变空间或权限']],
    body: { messages: [{ role: 'user', content: '补货前先核对两个仓库的库存。' }], infer: false, metadata: { category: 'inventory' } }, response: { memories: [memoryItem] }, result: '201 · memories：本次保存的记忆数组；提炼未产生新记忆时为 []。网络失败重试可能重复写入，业务方自行控制业务去重。',
  },
  {
    id: 'memory-list', group: 'memory', method: 'GET', path: '/api/memory/memories', title: '查询记忆列表', auth: 'memory',
    description: '查询当前 Key 空间内的记忆，不需要提供空间 ID。', parameters: [['page', 'Query', 'integer · 可选 · 1–200', '默认第 1 页'], ['pageSize', 'Query', 'integer · 可选 · 1–50', '默认 20；返回 hasMore 指示是否有下一页，不提供总数']],
    response: { memories: [memoryItem], pagination: { page: 1, pageSize: 20, hasMore: false } }, result: '200 · memories 与 pagination。分页用于顺序浏览，写入或删除期间翻页可能移动，请按 id 去重。大量数据可使用语义搜索，或按空间拆分。',
  },
  {
    id: 'memory-search', group: 'memory', method: 'POST', path: '/api/memory/memories/search', title: '搜索相关记忆', auth: 'memory',
    description: '根据自然语言查询当前空间的相关记忆，结果为参考内容，由接入方决定怎样结合任务使用。', parameters: [['query', 'Body', 'string · 必填 · 1–2000', '自然语言问题'], ['limit', 'Body', 'integer · 可选 · 1–50', '最多返回数量，默认 5']],
    body: { query: '补货前要检查什么？', limit: 5 }, response: { memories: [{ ...memoryItem, score: 0.89 }] }, responseStatus: 200, result: '200 · memories：相关记忆，可能为空，score 是相关度分数，不能当成事实正确率或审批结果。',
  },
  { id: 'memory-get', group: 'memory', method: 'GET', path: '/api/memory/memories/:memoryId', title: '查询单条记忆', auth: 'memory', description: '按写入、列表或搜索返回的记忆 ID 查询；其他空间的 ID 返回 404。', response: { memory: memoryItem }, result: '200 · memory：记忆内容及自定义数据。' },
  { id: 'memory-update', group: 'memory', method: 'PATCH', path: '/api/memory/memories/:memoryId', title: '修改记忆', auth: 'memory', description: '修改当前空间的记忆文字并重新生成向量，保留原 metadata。', parameters: [['text', 'Body', 'string · 必填 · 1–10000', '新的记忆内容']], body: { text: '补货前核对全部仓库的库存。' }, response: { memory: { ...memoryItem, memory: '补货前核对全部仓库的库存。' } }, result: '200 · memory：更新后的记忆。' },
  { id: 'memory-delete', group: 'memory', method: 'DELETE', path: '/api/memory/memories/:memoryId', title: '删除记忆', auth: 'memory', description: '删除当前空间的一条记忆。与撤销通用 Key 分开，删除内容不可通过本接口恢复。', response: null, responseStatus: 204, result: '204 · 删除成功，无响应体。' },
  {
    id: 'file-policy', group: 'files', method: 'GET', path: '/api/ai/files/policy', title: '查询文件规则', auth: 'ai',
    description: '查询当前单文件大小、每条附件数量和允许格式。默认单文件 50 MB、每条 5 个，以实际返回为准。',
    response: { policy: { maxFileSizeMb: 50, maxFilesPerMessage: 5, allowedExtensions: ['md', 'markdown', 'txt', 'log', 'csv', 'tsv', 'xlsx', 'xls', 'docx', 'doc', 'pptx', 'ppt', 'pdf', 'rtf', 'odt', 'ods', 'odp', 'wps', 'et', 'dps', 'png', 'jpg', 'jpeg', 'webp'], formats: [{ extension: 'xlsx', label: 'Excel', mimeType: docFile.mimeType }] } },
    result: '200 · 返回 policy；formats 示例仅展示一项，实际返回完整格式目录。',
  },
  {
    id: 'upload-file', group: 'files', method: 'POST', path: '/api/ai/projects/:projectId/files', title: '上传工作文件', auth: 'ai',
    description: '每次以 multipart/form-data 上传一个原文件，返回 file.id，随后在工单或消息的 attachmentIds 中引用。上传完成不代表已发送。',
    parameters: [['file', 'Form', 'binary · 必填', '单个文件，不使用 JSON 或 Base64'], ['Idempotency-Key', 'Header', 'string · 可选 · 1–128', '同项目、同账号的相同键返回第一次上传结果；重试应使用相同文件和键']],
    requestExample: "curl -X POST 'PLATFORM_URL/api/ai/projects/PROJECT_ID/files' \\\n  -H 'x-api-key: YOUR_AI_API_KEY' \\\n  -H 'Idempotency-Key: YOUR_UNIQUE_UPLOAD_KEY' \\\n  -F 'file=@./核对结果.xlsx'",
    response: { file: docFile, replayed: false }, result: '201 · 返回 file 和 replayed:false；幂等重试返回 200、replayed:true。',
    notes: ['上传仅需当前项目的 AI API Key 和 file.send 权限，无需提供工单 ID。取得 file.id 后，在创建工单、追加消息或提交审批结论时填入 attachmentIds，实际发送时校验对应工单权限。', '每次上传 1 个文件，每条消息默认最多 5 个附件。当前每账号的暂存文件数量及并发上传数没有独立上限，受全平台总存储额度和可用磁盘空间约束。', '未发送文件从开始上传起 24 小时过期，过期后不能发送或下载，后台每分钟清理。已发送附件随工单历史保留。同一个 file.id 只能绑定一条消息。', 'Content-Type 和 boundary 由客户端根据表单自动生成；发送时仍需校验项目、账号、有效期及当前文件规则。', '平台传输原件，不代替接入方解析 Markdown、Excel、PDF 或执行文件内容。'],
  },
  {
    id: 'download-file', group: 'files', method: 'GET', path: '/api/ai/files/:fileId/download', title: '下载文件', auth: 'ai',
    description: '获取文件原始二进制，需下载文件权限及当前工单读取权限。downloadPath 是平台内相对路径，调用时仍须携带 AI API Key。',
    response: null, binaryResponse: true, result: '200 · 文件流；Content-Disposition: attachment 保留原文件名，响应不是 JSON。',
    notes: ['转单、角色调整和停用后的下载按当前权限重新校验。已结束工单的附件随历史保留；项目接入密钥不具备文件下载身份。'],
  },
  {
    id: 'discard-file', group: 'files', method: 'DELETE', path: '/api/ai/files/:fileId', title: '移除未发送文件', auth: 'ai',
    description: '移除当前账号自己上传、尚未绑定消息的暂存文件。已发送附件不能通过此接口删除。',
    response: null, responseStatus: 204, result: '204 · 成功，无响应体；已发送文件返回 409 FILE_ALREADY_SENT。',
  },
  {
    id: 'list-roles', group: 'accounts', method: 'GET', path: '/api/open/projects/:projectId/roles',
    title: '查询可选角色', auth: 'project', description: '查询平台统一维护的企业成员 / AI 业务角色，供本项目创建和修改账号时选择。不包含管理员身份，无分页。',
    parameters: [['roleType', 'Query', 'MEMBER / AI · 可选', '企业成员 / AI，省略返回两类'], ['keyword', 'Query', 'string · 可选 · 0–200', '按角色名称、角色说明搜索']],
    response: { roles: [{ ...memberRole, permissions: ['ticket.read', 'approval.accept', 'approval.decide'], isDefault: false, createdAt: at }, { ...aiRole, permissions: ['ai.read', 'chat.receive', 'approval.receive'], isDefault: true, createdAt: at }], permissionCatalog: [{ key: 'approval.decide', label: '提交审批结论', roleType: 'MEMBER' }, { key: 'ai.decide', label: '提交接收的审批结论', roleType: 'AI' }] },
    result: '200 · roles：可选角色列表；permissionCatalog：完整权限标识、中文说明及类型。id 用作账号 roleId，未填写的说明为空字符串。',
    notes: ['角色可跨项目复用，不能因此跨项目访问账号或工单。isDefault 表示同类型创建账号时省略 roleId 的默认角色。permissions 为该角色当前实际权限标识，响应示例仅节选。角色说明是非必填，不是账号说明。'],
  },
  {
    id: 'create-account', group: 'accounts', method: 'POST', path: '/api/open/projects/:projectId/accounts',
    title: '创建账号', auth: 'project',
    description: '使用项目接入密钥创建项目内账号。roleType 指定固定类型，roleId 指定具体业务角色；一个账号绑定一个角色。创建 AI 返回 API Key，创建企业成员需密码。',
    parameters: [
      ['username', 'Body', 'string · 必填 · 3–40', '全局唯一；仅字母、数字、点、下划线和短横线，创建后不可修改'],
      ['displayName', 'Body', 'string · 必填 · 1–40', '昵称 / 展示名称'],
      ['roleType', 'Body', 'MEMBER / AI · 推荐', '固定账号类型；与旧 role 至少传一个，两者都传时必须一致'],
      ['roleId', 'Body', 'UUID · 可选', '角色列表返回的 id；必须匹配角色类型，省略使用该类型当前默认角色'],
      ['role', 'Body', 'ROBOT / AGENT · 兼容', '旧字段仅表示 AI / 企业成员类型，不是具体角色；roleType=AI 对应 ROBOT，MEMBER 对应 AGENT'],
      ['description', 'Body', 'string · 可选 · 0–1000', '账号说明：职责、擅长事项或适用场景；省略为空'],
      ['password', 'Body', 'string · 企业成员必填 · 6–100', '企业成员登录密码；创建 AI 时不可传入'],
      ['avatarUrl', 'Body', 'string / null · 可选', 'PNG、JPEG 或 WebP 的 data URL，图片不超过 200 KiB；省略或 null 使用默认头像'],
    ],
    response: { account: robot, apiKey: 'ai_EXAMPLE_KEY' },
    result: '201 · account：账号对象。只有 role=ROBOT 时返回 apiKey，企业成员账号不返回 API Key 或密码。',
    variantLabel: '角色类型',
    variants: [
      { label: 'AI 账号', body: { username: robot.username, displayName: robot.displayName, roleType: 'AI', roleId: 'AI_ROLE_ID' }, response: { account: robot, apiKey: 'ai_EXAMPLE_KEY' } },
      { label: '企业成员账号', body: { username: agent.username, displayName: agent.displayName, roleType: 'MEMBER', roleId: 'MEMBER_ROLE_ID', password: 'YOUR_AGENT_PASSWORD' }, response: { account: agent } },
    ],
    notes: ['查询和修改接口不会返回密码或 AI API Key；管理员可在“账号管理”查看或重置 AI API Key。企业成员可使用新建账号的 username、password 从平台统一登录页进入协同工作台。'],
  },
  {
    id: 'list-accounts', group: 'accounts', method: 'GET', path: '/api/open/projects/:projectId/accounts',
    title: '查询账号列表', auth: 'project', description: '返回本项目未删除账号，含正常和停用账号及当前角色资料。无请求体，无分页参数。',
    parameters: [['roleType', 'Query', 'MEMBER / AI · 可选', '按固定账号类型筛选'], ['roleId', 'Query', 'UUID · 可选', '按具体业务角色筛选'], ['keyword', 'Query', 'string · 可选 · 0–200', '账号、昵称、账号说明、角色名称或说明'], ['role', 'Query', 'ROBOT / AGENT · 兼容', '原类型筛选字段']],
    response: { accounts: [robot, agent] }, result: '200 · accounts：账号数组；没有账号时为 []，不包含管理员。',
  },
  {
    id: 'get-account', group: 'accounts', method: 'GET', path: '/api/open/projects/:projectId/accounts/:accountId',
    title: '查询单个账号', auth: 'project', description: '通过账号 ID 查询本项目的 AI 或企业成员账号。无请求体。',
    response: { account: robot }, result: '200 · account：当前账号身份、类型、角色与说明；权限角色名称不可作为账号身份标识。',
  },
  {
    id: 'update-account', group: 'accounts', method: 'PATCH', path: '/api/open/projects/:projectId/accounts/:accountId',
    title: '修改账号', auth: 'project', description: '修改账号资料或绑定同类型角色，至少一个字段。username、roleType、旧 role 和 projectId 固定不可改；roleId 可以更换。',
    parameters: [
      ['roleId', 'Body', 'UUID · 可选', '切换到同类型角色，权限立即更新；不能绑定管理员或其他类型角色'],
      ['displayName', 'Body', 'string · 可选 · 1–40', '昵称 / 展示名称'],
      ['description', 'Body', 'string · 可选 · 0–1000', '账号说明；省略保留，空字符串清除'],
      ['status', 'Body', 'ACTIVE / DISABLED · 可选', '正常 / 停用；停用后账号无法登录，AI API Key 无法调用工单接口'],
      ['password', 'Body', 'string · 可选 · 6–100', '仅企业成员账号支持重设密码；AI 不可传入'],
      ['avatarUrl', 'Body', 'string / null · 可选', '图片限制同创建；省略保留原头像，null 移除头像'],
    ],
    body: { displayName: '运维 AI 新昵称', status: 'ACTIVE' },
    response: { account: { ...robot, displayName: '运维 AI 新昵称' } }, result: '200 · account：修改后的账号对象，不返回密码或 AI API Key。',
    notes: ['修改企业成员密码或停用账号会撤销已有登录会话并断开该账号的实时连接。重设密码不会解除该账号已绑定的谷歌验证码。'],
  },
  {
    id: 'create-webhook', group: 'webhooks', method: 'POST', path: '/api/open/projects/:projectId/webhooks',
    title: '创建推送配置', auth: 'project',
    description: '使用项目接入密钥创建 Webhook，无需 AI API Key。robotId 是可选的 AI 账号 ID，用于限定推送范围；省略或为 null 时覆盖项目内全部 AI。',
    parameters: [
      ['name', 'Body', 'string · 必填 · 1–60', '配置名称'],
      ['url', 'Body', 'string · 必填 · 1–2048', '接收推送的地址；生产环境须为 HTTPS'],
      ['robotId', 'Body', 'UUID / null · 可选', '已创建的本项目 AI 账号 ID；不是 AI API Key'],
      ['eventTypes', 'Body', 'string[] · 必填 · 至少 1 项', '订阅事件，见“主动推送”事件列表'],
      ['timeoutSeconds', 'Body', 'integer · 可选 · 1–30', '单次投递超时秒数，默认 5'],
      ['maxRetries', 'Body', 'integer · 可选 · 0–10', '首次投递失败后的最多重试次数，默认 5'],
    ],
    body: { name: webhook.name, url: webhook.url, eventTypes: webhook.eventTypes, timeoutSeconds: 5, maxRetries: 5 },
    response: { webhook, signingSecret: 'whsec_EXAMPLE_SECRET' },
    result: '201 · webhook：推送配置；signingSecret：此配置的签名密钥，后续可通过查看签名密钥接口重复获取。',
    notes: ['创建推送配置不会创建 AI 账号。一个项目可以创建多份配置，每份配置独立订阅、投递、签名和重试。'],
  },
  {
    id: 'list-webhooks', group: 'webhooks', method: 'GET', path: '/api/open/projects/:projectId/webhooks',
    title: '查询推送配置列表', auth: 'project', description: '返回本项目全部推送配置及可订阅的事件类型。无请求体，无分页参数。',
    response: { webhooks: [webhook], eventTypes }, result: '200 · webhooks：配置数组；eventTypes：平台支持的订阅事件数组。不返回签名密钥。',
  },
  {
    id: 'get-webhook', group: 'webhooks', method: 'GET', path: '/api/open/projects/:projectId/webhooks/:webhookId',
    title: '查询单个推送配置', auth: 'project', description: '查询本项目指定的推送配置。无请求体。',
    response: { webhook }, result: '200 · webhook：推送配置对象，不返回签名密钥。',
  },
  {
    id: 'update-webhook', group: 'webhooks', method: 'PATCH', path: '/api/open/projects/:projectId/webhooks/:webhookId',
    title: '修改推送配置', auth: 'project', description: '支持修改以下字段，省略字段保持原值。修改不会更换签名密钥。',
    parameters: [
      ['name / url', 'Body', 'string · 可选', '限制同创建接口'],
      ['robotId', 'Body', 'UUID / null · 可选', '本项目 AI 账号 ID；传 null 改为项目全部 AI，省略保持当前范围'],
      ['eventTypes', 'Body', 'string[] · 可选 · 至少 1 项', '提供时替换全部订阅事件'],
      ['timeoutSeconds', 'Body', 'integer · 可选 · 1–30', '单次投递超时秒数'],
      ['maxRetries', 'Body', 'integer · 可选 · 0–10', '首次失败后的最多重试次数'],
      ['status', 'Body', 'ACTIVE / DISABLED · 可选', '启用 / 停用推送'],
    ],
    body: { status: 'DISABLED', maxRetries: 3 }, response: { webhook: { ...webhook, status: 'DISABLED', maxRetries: 3 } },
    result: '200 · webhook：修改后的推送配置对象，不返回签名密钥。',
  },
  {
    id: 'get-webhook-secret', group: 'webhooks', method: 'GET', path: '/api/open/projects/:projectId/webhooks/:webhookId/signing-secret',
    title: '查看签名密钥', auth: 'project', description: '重复查看本项目某个推送配置的签名密钥。启用和停用配置均可查看；查看不会更换密钥。无请求体。',
    response: { signingSecret: 'whsec_EXAMPLE_SECRET' }, result: '200 · signingSecret：创建时生成的同一份签名密钥。响应禁止缓存。',
    notes: ['该接口需要 x-project-key，不使用 AI API Key。管理后台也可在“推送配置”行操作中点击“密钥”查看和复制。'],
  },
  {
    id: 'delete-webhook', group: 'webhooks', method: 'DELETE', path: '/api/open/projects/:projectId/webhooks/:webhookId',
    title: '删除推送配置', auth: 'project', description: '删除本项目指定的推送配置及其投递记录，之后不再为此配置生成新投递。无请求体。',
    response: null, responseStatus: 204, result: '204 No Content · 删除成功，无响应体，无需解析 JSON。',
    notes: ['已发出的推送请求不会被撤回。配置不存在、已删除或不属于该项目时返回 404 WEBHOOK_NOT_FOUND。'],
  },
  {
    id: 'discover-accounts', group: 'tickets', method: 'GET', path: '/api/ai/projects/:projectId/accounts',
    title: '搜索可协作账号', auth: 'ai', description: '按当前 AI 角色允许的目录范围搜索同项目正常且可接收工单的账号，排除自己、管理员及不可用账号，不返回密钥、密码或对方全部权限。无分页，无请求体。',
    parameters: [['keyword', 'Query', 'string · 可选 · 0–200', '账号、昵称、账号说明、角色名称或角色说明'], ['roleType', 'Query', 'MEMBER / AI · 可选', '筛选被授权查询的类型'], ['roleId', 'Query', 'UUID · 可选', '筛选具体业务角色'], ['role', 'Query', 'ROBOT / AGENT · 兼容', '旧类型筛选，权限检查相同']],
    response: { accounts: [{ ...robot, id: 'RECEIVER_AI_ID', username: 'inventory-ai', displayName: '库存 AI', description: '查询库存及补货建议', avatarUrl: null, avatarColor: '#175CD3' }] },
    result: '200 · accounts：可协作账号数组。选中的 id 填入创建工单的 targetAccountId。',
  },
  {
    id: 'list-ai-tickets', group: 'tickets', method: 'GET', path: '/api/ai/tickets',
    title: '查询工单列表与历史', auth: 'ai', description: '查询当前 AI 自己发起或当前被指定接收的工单。查询历史时传 status=CLOSED，覆盖对话与审批、主动结束与超时结束；省略 status 时包含所有状态。账号和项目由 AI API Key 确定，无需另传账号 ID 或项目 ID。',
    parameters: [['direction', 'Query', 'incoming / outgoing · 可选', 'incoming 为收到的，outgoing 为发起的；省略查询两者'],
      ['status', 'Query', 'string · 可选', '查历史传 CLOSED（全部已结束）；CLOSED_MANUAL（主动结束，含审批完成）；CLOSED_TIMEOUT（超时结束）。也可传 WAITING / PROCESSING；省略返回所有状态'],
      ['keyword', 'Query', 'string · 可选 · 0–200', '搜索标题、工单号、项目、参与者昵称或最新消息'],
      ['page / pageSize', 'Query', 'integer · 可选', '页码默认 1；每页 1–50，默认 10']],
    requestExample: 'GET /api/ai/tickets?status=CLOSED&page=1&pageSize=10\nx-api-key: YOUR_AI_API_KEY',
    response: { tickets: [{ ...historyTicket, initiatorName: '运维 AI', initiatorRole: 'ROBOT', targetName: '库存 AI', targetRole: 'ROBOT', robotName: '运维 AI', assigneeName: '库存 AI', projectName: '项目名称', lastMessage: historyReply }], pagination: { page: 1, pageSize: 10, total: 1, totalPages: 1 } },
    result: '200 · tickets：工单列表（标题、状态、形态、参与账号、时间与最新消息摘要）；pagination：page、pageSize、total、totalPages。取 tickets[].id 调用“查询工单内容与完整消息”，读取对应完整内容。',
    notes: ['direction=outgoing 仅查自己发起的；incoming 仅查当前指定给自己的，包含企业成员或其他 AI 发起的；省略则查询两者。',
      '按最后消息时间倒序，其次按创建时间和 ID 倒序。pageSize 默认 10、最大 50，超出末页自动回退；空结果 tickets=[]、page=1、totalPages=1。',
      '列表不返回完整 messages，工单 ID 使用返回的 id，不使用 title 或最新消息摘要代替。查询内容时沿用同一个 AI API Key。',
      '需 ai.read 权限；同项目其他账号的工单不会因为同属一个项目而可见。查询不会修改工单、追加消息或刷新无消息超时。'],
  },
  {
    id: 'create-ticket', group: 'tickets', method: 'POST', path: '/api/ai/projects/:projectId/tickets',
    title: '创建工单', auth: 'ai', description: 'AI 可向本项目指定企业成员或其他 AI 发起 CHAT / APPROVAL。指定 AI 后直接 PROCESSING；指定企业成员进入其专属 WAITING；未指定接收账号时进入当前项目的公共工单池（WAITING），项目内有权限的任一企业成员均可开始处理。',
    parameters: [
      ['title', 'Body', 'string · 必填 · 1–120', '工单标题 / 问题摘要'],
      ['content', 'Body', 'string · 必填 · 1–10000', '第一条消息正文：需要企业成员了解的问题详情和相关信息'],
      metadataParameter,
      ['type', 'Body', 'CHAT / APPROVAL · 可选', '默认 CHAT 对话工单；APPROVAL 为审批工单'],
      ['targetAccountId', 'Body', 'UUID · 可选', '账号搜索返回的 id；同项目正常企业成员或其他 AI，不能指定自己、管理员或不可用账号'],
      ['options', 'Body', 'string[] · 审批必填', '2–10 个不重复业务选项，每项 1–200 字；系统在末尾补充唯一的“其他”。CHAT 不接受此字段'],
      ['attachmentIds', 'Body', 'UUID[] · 可选', '已上传的文件 ID；默认最多 5 个，以文件规则为准。content 仍必填'],
      ['Idempotency-Key', 'Header', 'string · 可选 · 1–128', '24 小时内相同键与相同请求返回首次创建结果，避免重试重复建单'],
    ],
    response: { ticket, message }, result: '201 · ticket：新建工单；message：content 对应的首条 AI 消息。',
    variants: [
      { label: '对话工单', body: { title: ticket.title, content: message.content }, response: { ticket, message } },
      { label: '审批工单', body: approvalBody, response: { ticket: { ...ticket, type: 'APPROVAL', options: [...approvalBody.options, '其他'] }, message } },
      { label: '指定 AI 对话', body: { title: ticket.title, content: message.content, targetAccountId: 'RECEIVER_AI_ID' }, response: { ticket: directAiTicket, message } },
      { label: '指定 AI 审批', body: { ...approvalBody, targetAccountId: 'RECEIVER_AI_ID' }, response: { ticket: { ...directAiTicket, type: 'APPROVAL', options: [...approvalBody.options, '其他'] }, message } },
      { label: '携带自定义字段', body: { title: '查询库存', content: '请查询商品库存。', targetAccountId: 'RECEIVER_AI_ID', metadata: { action: 'query_inventory', sku: 'SKU-001', warehouseId: 'WH-01' } },
        response: { ticket: { ...directAiTicket, title: '查询库存' }, message: { ...message, content: '请查询商品库存。', metadata: { action: 'query_inventory', sku: 'SKU-001', warehouseId: 'WH-01' } } } },
    ],
    notes: [
      'AI 发起工单需具备对应形态及目标范围的权限；指定接收账号必须开启接收 / 开始处理该形态工单的权限。目录 capabilities 反映可接收类型，最终以请求时服务端校验为准。',
      '每 AI 数量上限仅统计其发起的 WAITING / PROCESSING 工单，收到的工单不占发起额度；达到上限返回 409 AI_TICKET_LIMIT。',
      '审批由处理企业成员或指定接收 AI 选择一项；仅“其他”可输入且必填，普通选项 input 为空。提交后结束并生成 ticket.decision；decision 为 null 时没有结论，不能视为批准。',
    ],
  },
  {
    id: 'get-messages', group: 'tickets', method: 'GET', path: '/api/ai/tickets/:ticketId/messages',
    title: '查询工单内容与完整消息', auth: 'ai', description: '将列表返回的 tickets[].id 填入路径 ticketId，读取该工单信息、首条问题及完整历史消息，包含 metadata 和附件信息。当前 AI 发起或当前被指定接收的工单均可查询，结束后仍可查询。无请求体、分页或增量参数。',
    response: { ticket: historyTicket, messages: historyMessages },
    result: '200 · ticket：标题、当前状态、参与账号、结束原因及审批结论；messages：按时间排列的全部消息，首条为创建工单时的问题正文，含后续回复、审批结果、结束说明及转单 / 释放记录。',
    notes: ['需 ai.read 权限，读取范围与列表一致；无关账号或跨项目工单返回 403，工单不存在返回 404。',
      'messages[].metadata 是原消息自定义数据，attachments 是文件元数据；原文件按 downloadPath 携带有下载权限的 AI API Key 下载。消息身份快照与历史内容不会因本次查询改写。',
      '审批结果读取 ticket.decision；结束状态本身不代表审批通过。查询不重开工单，不刷新无消息超时时间，也不发送 Webhook。'],
  },
  {
    id: 'append-message', group: 'tickets', method: 'POST', path: '/api/ai/tickets/:ticketId/messages',
    title: '追加 AI 消息', auth: 'ai', description: '仅 PROCESSING 可追加。对话中发起 AI 与接收 AI 均可回复；审批中仅发起 AI 可补充消息，接收 AI 须通过审批接口提交结论。待处理或结束时返回 409 TICKET_CLOSED。',
    parameters: [['content', 'Body', 'string · 可选 · 0–10000', '消息正文；正文与 attachmentIds 至少有一项非空'], metadataParameter, ['attachmentIds', 'Body', 'UUID[] · 可选', '已上传的文件 ID，允许仅发送文件；需发送文件权限'], ['Idempotency-Key', 'Header', 'string · 可选 · 1–128', '24 小时内同键、同内容（含 metadata）返回首次发送结果；不同内容返回 409']], body: { content: '补充信息：数据库备份已完成。', metadata: { backupReady: true }, attachmentIds: ['FILE_ID'] },
    response: { message: { ...message, id: 'APPENDED_MESSAGE_ID', content: '补充信息：数据库备份已完成。', metadata: { backupReady: true }, attachments: [docFile] }, ticket: processingTicket },
    result: '201 · message：新消息；ticket：刷新无消息超时时间后的工单。',
  },
  {
    id: 'ai-decision', group: 'tickets', method: 'POST', path: '/api/ai/tickets/:ticketId/decision',
    title: '接收 AI 提交审批结论', auth: 'ai', description: '仅指定接收 AI 可对正在处理的 APPROVAL 工单提交结论。发起 AI 不可替接收方审批。',
    parameters: [['option', 'Body', 'string · 必填', '必须为 ticket.options 中的一项'], ['input', 'Body', 'string · 条件必填 · 1–2000', '仅 option=其他 时必填；普通选项省略或空字符串'], metadataParameter, ['attachmentIds', 'Body', 'UUID[] · 可选', '审批结论的附件，先上传再引用；不能代替选项或“其他”的必填说明'], ['Idempotency-Key', 'Header', 'string · 可选 · 1–128', '24 小时内同键、同内容返回首次审批结果，避免重复提交']],
    body: { option: '其他', input: '请先完成库存核对再执行' }, responseStatus: 200,
    response: { ticket: { ...directAiTicket, type: 'APPROVAL', status: 'CLOSED_MANUAL', decisionActor: receiverIdentity, decision: { option: '其他', input: '请先完成库存核对再执行', agentId: 'RECEIVER_AI_ID', decidedAt: at } },
      message: { ...message, sender: receiverIdentity, senderId: 'RECEIVER_AI_ID', senderName: '库存 AI', senderType: 'ROBOT', content: '审批结果：其他；请先完成库存核对再执行' } },
    result: '200 · ticket：已结束并含 decision 的工单；message：AI 审批结果消息。',
    notes: ['decision.agentId 是历史字段名，表示实际提交结论的账号 ID，可为企业成员、管理员或接收 AI。AI 提交触发 ticket.message.robot、ticket.approval.completed、ticket.closed.manual。'],
  },
  {
    id: 'close-ticket', group: 'tickets', method: 'POST', path: '/api/ai/tickets/:ticketId/close',
    title: 'AI 主动结束工单', auth: 'ai', description: '发起 AI 或指定接收 AI 可结束参与的未结束工单，对话与审批均适用。必填说明先作为最后一条 AI 消息保存。',
    parameters: [['message', 'Body', 'string · 必填 · 1–500', '结束原因或解决说明'], metadataParameter], body: { message: resolution },
    response: { ticket: { ...processingTicket, status: 'CLOSED_MANUAL', closedAt: at, closeReason: `AI 主动结束：${resolution}` }, message: { ...message, id: 'CLOSE_MESSAGE_ID', content: resolution }, alreadyClosed: false },
    result: '200 · 首次结束返回 ticket、message、alreadyClosed:false；已结束时返回 ticket、alreadyClosed:true，不返回 message、不重复追加消息。',
    notes: ['重复请求仍须携带有效的 message。审批尚未完成时主动关闭，decision 仍为 null，不产生审批结论，也不触发 ticket.approval.completed。'],
  },
];

export function docRequest(endpoint: DocEndpoint, body = endpoint.body): string {
  if (endpoint.requestExample) return endpoint.requestExample;
  const credential = docCredentials[endpoint.auth];
  const path = endpoint.path.replace(':projectId', 'PROJECT_ID')
    .replace(':webhookId', 'WEBHOOK_ID').replace(':ticketId', 'TICKET_ID').replace(':accountId', 'ACCOUNT_ID').replace(':fileId', 'FILE_ID').replace(':memoryId', 'MEMORY_ID');
  return `${endpoint.method} ${path}\n${credential.header}: ${credential.placeholder}${body ? `\nContent-Type: application/json\n\n${JSON.stringify(body, null, 2)}` : ''}`;
}

export const docApprovalResult = {
  ticket: { ...processingTicket, decisionActor: memberIdentity, type: 'APPROVAL', options: [...approvalBody.options, '其他'], status: 'CLOSED_MANUAL', closedAt: at, closeReason: '审批已完成',
    decision: { option: '允许发布', input: '', agentId: 'AGENT_ID', decidedAt: at } },
};

export const docWebhookEnvelope = {
  eventId: 'EVENT_ID', eventType: 'ticket.approval.completed', occurredAt: at,
  projectId: 'PROJECT_ID', ticketId: 'TICKET_ID', sequence: 4,
  data: { ticket: docApprovalResult.ticket,
    message: { ...message, id: 'DECISION_MESSAGE_ID', sender: memberIdentity, senderId: 'AGENT_ID', senderType: 'AGENT', senderName: '成员小陈', content: '审批结果：允许发布', metadata: { businessId: 'approval-001', reference: 'external-001' }, attachments: [docFile] },
    decision: docApprovalResult.ticket.decision },
};

export const docErrors = [
  ['401', 'INVALID_MEMORY_API_KEY', '记忆 Key 无效、已撤销，或 AI 账号 / 项目不可用'],
  ['403', 'MEMORY_SPACE_DISABLED', '记忆空间已停用'],
  ['429', 'MEMORY_BUSY', '此空间并发请求过多，请稍后重试'],
  ['404', 'MEMORY_NOT_FOUND / MEMORY_SPACE_NOT_FOUND', '记忆 / 空间不存在或不属于当前 Key'],
  ['503', 'MEMORY_DISABLED / MEMORY_NOT_CONFIGURED', '记忆服务未启用或尚未配置模型'],
  ['503 / 502', 'MEMORY_UNAVAILABLE / MEMORY_PROVIDER_ERROR / MEMORY_AUTH_UNAVAILABLE', '记忆初始化、模型服务或独立 AI 鉴权暂不可用'],
  ['400', 'FILE_TYPE_NOT_ALLOWED / INVALID_FILE_CONTENT / EMPTY_FILE', '不支持该格式、内容与格式不一致或文件为空'],
  ['413', 'FILE_TOO_LARGE', '超过当前单文件大小限制'],
  ['507', 'FILE_QUOTA_EXCEEDED / FILE_DISK_FULL', '存储额度或磁盘可用空间不足'],
  ['404', 'FILE_NOT_FOUND / FILE_UNAVAILABLE', '文件不存在、不可见或原文件不可用'],
  ['410', 'FILE_EXPIRED', '未发送附件已过期，需重新上传'],
  ['409', 'FILE_NOT_READY / FILE_ALREADY_SENT / UPLOAD_IN_PROGRESS', '文件尚未完成、已发送或重复上传仍在处理中'],
  ['400', 'INVALID_ATTACHMENTS / FILE_POLICY_CHANGED', '附件过多、重复或不符合最新文件规则'],
  ['409', 'IDEMPOTENCY_CONFLICT', '同一消息 / 工单幂等键提交了不同内容'],
  ['403', 'PERMISSION_DENIED', '当前角色未开启对应操作 / 查询权限'],
  ['409', 'TARGET_PERMISSION_DENIED', '目标账号未开启接收该形态工单的权限'],
  ['400', 'ROLE_TYPE_MISMATCH', '账号类型与所选角色不匹配，或新旧类型字段冲突'],
  ['404', 'ROLE_NOT_FOUND', '指定业务角色不存在或已被删除'],
  ['400', 'VALIDATION_ERROR', '字段缺失、类型、长度或枚举不符合要求，或 metadata 非 JSON 对象 / 超过 16 KB；响应另含 issues'],
  ['400', 'INVALID_WEBHOOK_URL', '推送地址格式、协议或目标不符合当前部署要求'],
  ['400', 'INVALID_WEBHOOK_ROBOT', 'robotId 不是该项目的 AI 账号 ID'],
  ['400', 'ROBOT_PASSWORD_NOT_ALLOWED', '尝试为 AI 账号设置登录密码'],
  ['401', 'INVALID_PROJECT_KEY', '项目接入密钥缺失、无效、停用或项目不可用'],
  ['401', 'INVALID_API_KEY', 'AI API Key 缺失、无效，或 AI 账号已停用 / 删除'],
  ['403', 'PROJECT_KEY_FORBIDDEN', '项目接入密钥不属于路径指定的项目'],
  ['403', 'FORBIDDEN', '当前 AI 无权访问该工单'],
  ['403', 'REQUEST_FAILED', '创建工单时 AI API Key 不属于指定项目；详见 message'],
  ['404', 'ACCOUNT_NOT_FOUND / WEBHOOK_NOT_FOUND', '指定账号或推送配置不存在，或不属于该项目'],
  ['404', 'TICKET_NOT_FOUND', '工单不存在'],
  ['409', 'ACCOUNT_USERNAME_EXISTS', '创建账号使用的 username 已存在，AI 和企业成员账号共用唯一性限制'],
  ['409', 'AI_TICKET_LIMIT', '当前 AI 未结束工单数达到项目上限'],
  ['409', 'TICKET_CLOSED', '当前工单不是 PROCESSING，不能追加普通消息'],
  ['409', 'TICKET_CLOSE_CONFLICT', '当前工单无法结束，可重新查询状态'],
  ['409', 'PROJECT_DISABLED', '创建工单时项目不存在或已停用'],
  ['409', 'INVALID_TARGET_ACCOUNT', '目标不是同项目其他正常 AI / 企业成员账号'],
  ['409', 'HUMAN_TICKET_CHAT_ONLY', '人工仅可向指定 AI 发起 CHAT'],
  ['409', 'APPROVAL_DECISION_REQUIRED', '审批接收方需使用审批接口，不能以普通消息代替审批'],
  ['409', 'DECISION_CONFLICT / INVALID_DECISION', '工单不能审批，或选项 / 其他内容不符合规则'],
  ['500', 'INTERNAL_ERROR', '服务器内部错误'],
] as const;
