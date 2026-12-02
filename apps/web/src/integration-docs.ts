export type DocAuth = 'project' | 'ai';
export type DocParameter = [name: string, location: string, type: string, description: string];
export interface DocEndpoint {
  id: string;
  group: 'accounts' | 'webhooks' | 'tickets';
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
}

export const docCredentials = {
  project: { name: '项目接入密钥', header: 'x-project-key', placeholder: 'YOUR_PROJECT_KEY' },
  ai: { name: 'AI API Key', header: 'x-api-key', placeholder: 'YOUR_AI_API_KEY' },
} as const;

const at = '2026-12-02T02:00:00.000Z';
const robot = {
  id: 'ROBOT_ID', projectId: 'PROJECT_ID', username: 'operations-ai-001',
  displayName: '运维 AI', role: 'ROBOT', status: 'ACTIVE', createdAt: at,
};
const agent = {
  id: 'AGENT_ID', projectId: 'PROJECT_ID', username: 'support-001',
  displayName: '客服小陈', role: 'AGENT', status: 'ACTIVE', createdAt: at,
};
const webhook = {
  id: 'WEBHOOK_ID', projectId: 'PROJECT_ID', name: '人工协助结果',
  url: 'https://your-system.example.com/webhooks/support', robotId: null,
  eventTypes: ['ticket.message.agent', 'ticket.approval.completed', 'ticket.closed.manual', 'ticket.closed.timeout'],
  status: 'ACTIVE', timeoutSeconds: 5, maxRetries: 5, createdAt: at, updatedAt: at,
};
export const docWebhookEvents = [
  ['ticket.created', '工单创建', 'ticket、message'],
  ['ticket.processing', '客服开始处理', 'ticket、agent（id、displayName）'],
  ['ticket.message.agent', '客服消息（含审批结果消息）', 'ticket、message；审批完成时另含 decision'],
  ['ticket.message.robot', 'AI 消息（含主动结束前的解决说明）', 'ticket、message'],
  ['ticket.approval.completed', '审批完成', 'ticket、message、decision'],
  ['ticket.closed.manual', '主动结束或审批完成', 'ticket、reason；审批完成时为 ticket、message、decision'],
  ['ticket.closed.timeout', '待处理超时或处理中无消息超时', 'ticket、reason'],
  ['ticket.transferred', '转交指定客服，回到待处理', 'ticket、message（SYSTEM）'],
  ['ticket.released', '释放到项目公共待处理', 'ticket、message（SYSTEM）'],
] as const;
const eventTypes = docWebhookEvents.map(([event]) => event);
const ticket = {
  id: 'TICKET_ID', projectId: 'PROJECT_ID', robotId: 'ROBOT_ID', title: '生产发布需要确认',
  type: 'CHAT', options: [] as string[], decision: null, status: 'WAITING', assigneeId: null,
  transferred: false, waitingExpiresAt: null, expiresAt: null, acceptedAt: null,
  closedAt: null, closeReason: null, lastMessageAt: at, createdAt: at,
};
const message = {
  id: 'MESSAGE_ID', ticketId: 'TICKET_ID', senderId: 'ROBOT_ID', senderType: 'ROBOT',
  senderName: '运维 AI', content: '测试已经通过，是否允许发布到生产环境？', createdAt: at,
};
const processingTicket = { ...ticket, status: 'PROCESSING', assigneeId: 'AGENT_ID', acceptedAt: at, expiresAt: '2026-12-02T02:20:00.000Z' };
const approvalBody = {
  title: ticket.title, content: message.content, type: 'APPROVAL', options: ['允许发布', '暂不发布', '需要更多信息'],
};
const resolution = '已按客服建议完成配置并验证通过，问题已经解决。';

export const integrationEndpoints: DocEndpoint[] = [
  {
    id: 'create-account', group: 'accounts', method: 'POST', path: '/api/open/projects/:projectId/accounts',
    title: '创建账号', auth: 'project',
    description: '使用项目接入密钥创建项目内的 AI 或客服账号，通过 role 指定角色。创建 AI 返回 API Key，创建客服需设置登录密码。账号和推送配置分别创建。',
    parameters: [
      ['username', 'Body', 'string · 必填 · 3–40', '全局唯一；仅字母、数字、点、下划线和短横线，创建后不可修改'],
      ['displayName', 'Body', 'string · 必填 · 1–40', '昵称 / 展示名称'],
      ['role', 'Body', 'ROBOT / AGENT · 必填', 'ROBOT 为 AI 账号，AGENT 为客服账号；创建后不可修改'],
      ['password', 'Body', 'string · 客服必填 · 6–100', '客服登录密码；创建 AI 时不可传入'],
      ['avatarUrl', 'Body', 'string / null · 可选', 'PNG、JPEG 或 WebP 的 data URL，图片不超过 200 KiB；省略或 null 使用默认头像'],
    ],
    response: { account: robot, apiKey: 'ai_EXAMPLE_KEY' },
    result: '201 · account：账号对象。只有 role=ROBOT 时返回 apiKey，客服账号不返回 API Key 或密码。',
    variantLabel: '账号角色',
    variants: [
      { label: 'AI 账号', body: { username: robot.username, displayName: robot.displayName, role: 'ROBOT' }, response: { account: robot, apiKey: 'ai_EXAMPLE_KEY' } },
      { label: '客服账号', body: { username: agent.username, displayName: agent.displayName, role: 'AGENT', password: 'YOUR_AGENT_PASSWORD' }, response: { account: agent } },
    ],
    notes: ['查询和修改接口不会返回密码或 AI API Key；管理员可在“账号管理”查看或重置 AI API Key。客服可使用新建账号的 username、password 从平台统一登录页进入工作台。', '如响应包含 warning，表示账号已创建，但资料同步暂未完成。'],
  },
  {
    id: 'list-accounts', group: 'accounts', method: 'GET', path: '/api/open/projects/:projectId/accounts',
    title: '查询账号列表', auth: 'project', description: '默认返回项目内未删除的 AI 与客服账号，包含正常和停用账号。可按 role 筛选；无请求体，无分页参数。',
    parameters: [['role', 'Query', 'ROBOT / AGENT · 可选', '例如 ?role=AGENT 仅查询客服；省略返回两类账号']],
    response: { accounts: [robot, agent] }, result: '200 · accounts：账号数组；没有账号时为 []，不包含管理员。',
  },
  {
    id: 'get-account', group: 'accounts', method: 'GET', path: '/api/open/projects/:projectId/accounts/:accountId',
    title: '查询单个账号', auth: 'project', description: '通过账号 ID 查询本项目的 AI 或客服账号。无请求体。',
    response: { account: robot }, result: '200 · account：账号对象，role 表明是 AI 或客服。',
  },
  {
    id: 'update-account', group: 'accounts', method: 'PATCH', path: '/api/open/projects/:projectId/accounts/:accountId',
    title: '修改账号', auth: 'project', description: '修改项目内 AI 或客服的资料，至少提交一个字段。username、role、projectId 均不可修改。',
    parameters: [
      ['displayName', 'Body', 'string · 可选 · 1–40', '昵称 / 展示名称'],
      ['status', 'Body', 'ACTIVE / DISABLED · 可选', '正常 / 停用；停用后账号无法登录，AI API Key 无法调用工单接口'],
      ['password', 'Body', 'string · 可选 · 6–100', '仅客服账号支持重设密码；AI 不可传入'],
      ['avatarUrl', 'Body', 'string / null · 可选', '图片限制同创建；省略保留原头像，null 移除头像'],
    ],
    body: { displayName: '运维 AI 新昵称', status: 'ACTIVE' },
    response: { account: { ...robot, displayName: '运维 AI 新昵称' } }, result: '200 · account：修改后的账号对象，不返回密码或 AI API Key。',
    notes: ['修改客服密码或停用账号会撤销已有登录会话并断开该账号的实时连接。重设密码不会解除该账号已绑定的谷歌验证码。'],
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
    id: 'create-ticket', group: 'tickets', method: 'POST', path: '/api/ai/projects/:projectId/tickets',
    title: '创建工单', auth: 'ai', description: '使用该项目中某个 AI 的 API Key 创建工单。项目接入密钥不能代替 AI API Key。新工单进入待处理，客服开始处理后进入会话。',
    parameters: [
      ['title', 'Body', 'string · 必填 · 1–120', '工单标题 / 问题摘要'],
      ['content', 'Body', 'string · 必填 · 1–10000', '第一条消息正文：需要客服了解的问题详情和相关信息'],
      ['type', 'Body', 'CHAT / APPROVAL · 可选', '默认 CHAT 对话工单；APPROVAL 为审批工单'],
      ['options', 'Body', 'string[] · 审批必填', '2–10 个不重复业务选项，每项 1–200 字；系统在末尾补充唯一的“其他”。CHAT 不接受此字段'],
    ],
    response: { ticket, message }, result: '201 · ticket：新建工单；message：content 对应的首条 AI 消息。',
    variants: [
      { label: '对话工单', body: { title: ticket.title, content: message.content }, response: { ticket, message } },
      { label: '审批工单', body: approvalBody, response: { ticket: { ...ticket, type: 'APPROVAL', options: [...approvalBody.options, '其他'] }, message } },
    ],
    notes: [
      '项目可配置每个 AI 未结束工单数量上限，WAITING 与 PROCESSING 都占额度，已结束工单不占额度；达到上限返回 409 AI_TICKET_LIMIT。',
      '审批由客服选择一项；仅选择“其他”时可输入内容且必填，普通选项的 input 为空字符串。提交后自动结束并生成 ticket.decision。decision 为 null 时没有审批结论，不能视为批准。',
    ],
  },
  {
    id: 'get-messages', group: 'tickets', method: 'GET', path: '/api/ai/tickets/:ticketId/messages',
    title: '查询工单与消息', auth: 'ai', description: '查询当前 AI 自己创建的工单及完整消息列表，含 AI、客服和系统消息。无请求体，无分页或增量参数，已结束后仍可查询。',
    response: { ticket: processingTicket, messages: [message, { ...message, id: 'REPLY_MESSAGE_ID', senderId: 'AGENT_ID', senderType: 'AGENT', senderName: '客服小陈', content: '允许发布，请先备份数据库。' }] },
    result: '200 · ticket：当前工单状态及审批结论；messages：按时间排列的完整消息数组。',
    notes: ['可通过 Webhook 接收变化，也可重复查询并按 message.id 去重。审批结果读取 ticket.decision；结束状态本身不代表审批通过。'],
  },
  {
    id: 'append-message', group: 'tickets', method: 'POST', path: '/api/ai/tickets/:ticketId/messages',
    title: '追加 AI 消息', auth: 'ai', description: '仅 PROCESSING 状态可追加，适用于对话工单和审批工单。待处理（含转单 / 释放后）或已结束时返回 409 TICKET_CLOSED。',
    parameters: [['content', 'Body', 'string · 必填 · 1–10000', '追加的消息正文']], body: { content: '补充信息：数据库备份已完成。' },
    response: { message: { ...message, id: 'APPENDED_MESSAGE_ID', content: '补充信息：数据库备份已完成。' }, ticket: processingTicket },
    result: '201 · message：新消息；ticket：刷新无消息超时时间后的工单。',
  },
  {
    id: 'close-ticket', group: 'tickets', method: 'POST', path: '/api/ai/tickets/:ticketId/close',
    title: 'AI 主动结束工单', auth: 'ai', description: '当前 AI 可结束自己创建的待处理或处理中工单，对话与审批工单均适用。必填的解决说明会先作为最后一条 AI 消息保存。',
    parameters: [['message', 'Body', 'string · 必填 · 1–500', '结束原因或解决说明']], body: { message: resolution },
    response: { ticket: { ...processingTicket, status: 'CLOSED_MANUAL', closedAt: at, closeReason: `AI 主动结束：${resolution}` }, message: { ...message, id: 'CLOSE_MESSAGE_ID', content: resolution }, alreadyClosed: false },
    result: '200 · 首次结束返回 ticket、message、alreadyClosed:false；已结束时返回 ticket、alreadyClosed:true，不返回 message、不重复追加消息。',
    notes: ['重复请求仍须携带有效的 message。审批尚未完成时主动关闭，decision 仍为 null，不产生审批结论，也不触发 ticket.approval.completed。'],
  },
];

export function docRequest(endpoint: DocEndpoint, body = endpoint.body): string {
  const credential = docCredentials[endpoint.auth];
  const path = endpoint.path.replace(':projectId', 'PROJECT_ID').replace(':robotId', 'ROBOT_ID')
    .replace(':webhookId', 'WEBHOOK_ID').replace(':ticketId', 'TICKET_ID').replace(':accountId', 'ACCOUNT_ID');
  return `${endpoint.method} ${path}\n${credential.header}: ${credential.placeholder}${body ? `\nContent-Type: application/json\n\n${JSON.stringify(body, null, 2)}` : ''}`;
}

export const docApprovalResult = {
  ticket: { ...processingTicket, type: 'APPROVAL', options: [...approvalBody.options, '其他'], status: 'CLOSED_MANUAL', closedAt: at, closeReason: '审批已完成',
    decision: { option: '允许发布', input: '', agentId: 'AGENT_ID', decidedAt: at } },
};

export const docWebhookEnvelope = {
  eventId: 'EVENT_ID', eventType: 'ticket.approval.completed', occurredAt: at,
  projectId: 'PROJECT_ID', ticketId: 'TICKET_ID', sequence: 4,
  data: { ticket: docApprovalResult.ticket,
    message: { ...message, id: 'DECISION_MESSAGE_ID', senderId: 'AGENT_ID', senderType: 'AGENT', senderName: '客服小陈', content: '审批结果：允许发布' },
    decision: docApprovalResult.ticket.decision },
};

export const docErrors = [
  ['400', 'VALIDATION_ERROR', '字段缺失、类型、长度或枚举不符合要求；响应另含 issues'],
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
  ['409', 'ACCOUNT_USERNAME_EXISTS', '创建账号使用的 username 已存在，AI 和客服账号共用唯一性限制'],
  ['409', 'AI_TICKET_LIMIT', '当前 AI 未结束工单数达到项目上限'],
  ['409', 'TICKET_CLOSED', '当前工单不是 PROCESSING，不能追加普通消息'],
  ['409', 'TICKET_CLOSE_CONFLICT', '当前工单无法结束，可重新查询状态'],
  ['409', 'PROJECT_DISABLED', '创建工单时项目不存在或已停用'],
  ['500', 'INTERNAL_ERROR', '服务器内部错误'],
] as const;
