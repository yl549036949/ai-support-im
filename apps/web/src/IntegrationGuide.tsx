import { useId, useState, type ReactNode } from 'react';
import {
  docApprovalResult, docCredentials, docErrors, docRequest, docWebhookEnvelope, docWebhookEvents,
  integrationEndpoints, type DocEndpoint, type DocParameter,
} from './integration-docs';

type CopyRenderer = (value: string, label?: string) => ReactNode;
const json = (value: object) => JSON.stringify(value, null, 2);

function DocCode({ value, title, format, copy }: { value: string; title: string; format: string; copy: CopyRenderer }) {
  return <div className="doc-code with-header">
    <div className="doc-code-head"><h4>{title}</h4><span>{format}</span>{copy(value, '复制')}</div>
    <pre tabIndex={0} aria-label={`${title}代码`}><code>{value}</code></pre>
  </div>;
}

function ParameterTable({ rows }: { rows: DocParameter[] }) {
  return <div className="doc-table-wrap"><table className="doc-table">
    <thead><tr><th>参数</th><th>位置</th><th>类型 / 必填</th><th>说明</th></tr></thead>
    <tbody>{rows.map(([name, location, type, description]) => <tr key={name}>
      <td><code>{name}</code></td><td>{location}</td><td>{type}</td><td>{description}</td>
    </tr>)}</tbody>
  </table></div>;
}

function FieldTable({ rows }: { rows: [string, string, string][] }) {
  return <div className="doc-table-wrap"><table className="doc-table">
    <thead><tr><th>字段</th><th>类型</th><th>说明</th></tr></thead>
    <tbody>{rows.map(([name, type, description]) => <tr key={name}><td><code>{name}</code></td><td>{type}</td><td>{description}</td></tr>)}</tbody>
  </table></div>;
}

function EndpointCard({ endpoint, copy }: { endpoint: DocEndpoint; copy: CopyRenderer }) {
  const [variantIndex, setVariantIndex] = useState(0);
  const exampleId = useId();
  const credential = docCredentials[endpoint.auth];
  const variant = endpoint.variants?.[variantIndex];
  const response = variant?.response ?? endpoint.response;
  const responseStatus = endpoint.responseStatus ?? (endpoint.method === 'POST' && endpoint.id !== 'close-ticket' ? 201 : 200);
  const responseLabel = { 200: '200 OK', 201: '201 Created', 204: '204 No Content' }[responseStatus];
  const pathDescriptions: Record<string, string> = {
    projectId: '本次操作所属项目的 ID', accountId: '该项目下的 AI 或客服账号 ID', robotId: '该项目下的 AI 账号 ID',
    webhookId: '该项目下的推送配置 ID', ticketId: '当前 AI 自己创建的工单 ID',
  };
  const parameters: DocParameter[] = [
    [credential.header, 'Header', 'string · 必填', `${credential.name}，示例占位符 ${credential.placeholder}`],
    ...Array.from(endpoint.path.matchAll(/:(\w+)/g), ([, name]) => [name, 'Path', 'string · 必填', pathDescriptions[name]] as DocParameter),
    ...(endpoint.parameters ?? []),
  ];
  return <section className="api-reference-card" id={`doc-${endpoint.id}`} aria-label={endpoint.title}>
    <header><span className={`method ${endpoint.method.toLowerCase()}`}>{endpoint.method}</span><code>{endpoint.path}</code><b>{endpoint.title}</b></header>
    <div className={`doc-endpoint-auth ${endpoint.auth}`}><span>身份验证</span><b>{credential.name}</b><code>{credential.header}</code></div>
    <p>{endpoint.description}</p>
    <ParameterTable rows={parameters} />
    <p className="doc-response-summary">{endpoint.result}</p>
    <section className="ticket-api-examples" aria-label={`${endpoint.title}请求与响应`}>
      <div className="ticket-example-toolbar">
        <h3>请求与响应</h3>
        {endpoint.variants && <div className="ticket-example-switch" role="group" aria-label={endpoint.variantLabel ?? '工单类型'}>
          {endpoint.variants.map((item, index) => <button key={item.label} type="button" aria-pressed={index === variantIndex} onClick={() => setVariantIndex(index)}>{item.label}</button>)}
        </div>}
      </div>
      <p className="ticket-example-summary" id={exampleId}>请求示例包含本接口所需的请求头。响应展示主要业务字段。</p>
      <div className="ticket-example-panels" key={variantIndex} aria-describedby={exampleId}>
        <DocCode title="请求示例" format="HTTP" value={docRequest(endpoint, variant?.body ?? endpoint.body)} copy={copy} />
        <DocCode title="成功响应" format={`${responseLabel} · ${response === null ? '无响应体' : 'JSON'}`} value={response === null ? 'HTTP/1.1 204 No Content' : json(response)} copy={copy} />
      </div>
    </section>
    {endpoint.notes && <div className="doc-endpoint-notes">{endpoint.notes.map(note => <p key={note}>{note}</p>)}</div>}
  </section>;
}

const groups = [
  { id: 'accounts', title: '账号接口', description: '凭证：项目接入密钥 x-project-key。统一创建、查询、修改项目内的 AI 与客服账号，通过 role 区分角色。' },
  { id: 'webhooks', title: '推送配置接口', description: '凭证：项目接入密钥 x-project-key。支持创建、查询、修改、删除推送配置，以及重复查看签名密钥。' },
  { id: 'tickets', title: 'AI 工单接口', description: '凭证：AI API Key x-api-key。只允许操作该 AI 自己创建的工单，项目 ID 必须与 AI 所属项目一致。' },
] as const;

export function IntegrationGuide({ renderCopy }: { renderCopy: CopyRenderer }) {
  const platformUrl = window.location.origin;
  const localPlatform = ['localhost', '127.0.0.1', '[::1]'].includes(window.location.hostname);
  const navigation = [
    ['connection', '连接与鉴权'], ['accounts', '账号接口'], ['webhooks', '推送配置'],
    ['tickets', '工单接口'], ['events', '主动推送'], ['fields', '字段与状态'], ['errors', '错误响应'],
  ];
  const webhookRequest = `POST https://your-system.example.com/webhooks/support\nContent-Type: application/json; charset=utf-8\nX-Webhook-Event: ticket.approval.completed\nX-Webhook-Id: EVENT_ID\nX-Webhook-Timestamp: 1796176800\nX-Webhook-Signature: sha256=...\n\n${json(docWebhookEnvelope)}`;

  return <section className="integration-page docs-page">
    <div className="page-title integration-title"><div><h1>接入文档</h1><p>项目资源管理、AI 工单与主动推送的完整接口说明</p></div><span className="integration-ready"><i /> HTTP API v1</span></div>
    <nav className="doc-contents-nav" aria-label="文档目录">{navigation.map(([id, title]) => <button key={id} type="button" onClick={() => document.getElementById(`doc-${id}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' })}>{title}</button>)}</nav>
    <div className="docs-content">
      <section className="docs-section" id="doc-connection">
        <div className="docs-section-title"><span>连接与鉴权</span><h2>按接口用途选择凭证</h2><p>AI、客服账号与推送配置统一使用项目接入密钥管理；工单操作使用对应 AI 的 API Key。两类密钥不可互相替代。</p></div>
        <div className="doc-platform-bar"><b>平台地址</b><code>{platformUrl}</code>{renderCopy(platformUrl, '复制地址')}</div>
        {localPlatform && <p className="docs-body-copy">当前为本地地址；部署后此处显示部署环境的地址。</p>}
        <div className="doc-table-wrap"><table className="doc-table doc-auth-table">
          <thead><tr><th>接口用途</th><th>必填请求头</th><th>凭证来源与范围</th></tr></thead>
          <tbody>
            <tr><td>创建、查询、修改账号（AI / 客服）；管理推送配置与查看签名密钥<br /><code>/api/open/projects/…</code></td><td><b>项目接入密钥</b><code>x-project-key: YOUR_PROJECT_KEY</code></td><td>在“项目管理”中为项目创建接入密钥，仅管理所属项目的资源。这些接口无需 AI API Key。</td></tr>
            <tr><td>创建工单、查询消息、追加消息、结束工单<br /><code>/api/ai/…</code></td><td><b>AI API Key</b><code>x-api-key: YOUR_AI_API_KEY</code></td><td>创建 AI 账号时返回，也可在“账号管理”查看；用于识别具体 AI，仅访问该 AI 自己的工单。</td></tr>
          </tbody>
        </table></div>
        <div className="doc-setup-grid">
          <article><h3>从后台配置</h3><p>在“项目管理”创建项目，复制项目 ID；在“账号管理”创建 AI 或客服，创建 AI 后查看其 API Key。需要主动推送时，在“推送配置”单独添加配置。</p></article>
          <article><h3>从自己的系统配置</h3><p>先在“项目管理”创建项目并生成项目接入密钥，再调用统一账号接口创建 AI 或客服，按需独立创建推送配置。AI 使用返回的 API Key 调用工单接口，客服使用账号密码登录工作台。</p></article>
        </div>
        <p className="docs-body-copy">接口地址由平台地址与下方完整路径组成。PROJECT_ID、ACCOUNT_ID、ROBOT_ID、WEBHOOK_ID、TICKET_ID 和 YOUR_… 均为占位符，须替换为实际值。AI 的 account.id 也就是工单与推送配置中的 robotId，不是 API Key。请求体与响应使用 UTF-8 JSON，有请求体时携带 Content-Type: application/json。</p>
        <p className="docs-body-copy doc-health-note">健康检查：<code>GET /api/health</code> 无需凭证，成功返回 200，包含 <code>ok: true</code> 和服务器时间 <code>time</code>。</p>
      </section>

      {groups.map(group => <section key={group.id} className="doc-api-group" id={`doc-${group.id}`}>
        <div className="doc-group-heading"><h2>{group.title}</h2><p>{group.description}</p></div>
        <div className="doc-endpoint-index" aria-label={`${group.title}目录`}>{integrationEndpoints.filter(endpoint => endpoint.group === group.id).map(endpoint => <button key={endpoint.id} type="button" onClick={() => document.getElementById(`doc-${endpoint.id}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' })}><span className={`method ${endpoint.method.toLowerCase()}`}>{endpoint.method}</span>{endpoint.title}</button>)}</div>
        {integrationEndpoints.filter(endpoint => endpoint.group === group.id).map(endpoint => <EndpointCard key={endpoint.id} endpoint={endpoint} copy={renderCopy} />)}
      </section>)}

      <section className="docs-section" id="doc-events">
        <div className="docs-section-title"><span>主动推送</span><h2>Webhook 投递与审批结果</h2><p>平台向配置的 url 发起 POST。推送配置可通过后台或上述项目接口创建，需处于 ACTIVE 且订阅对应事件；robotId 为空时覆盖项目全部 AI。</p></div>
        <p className="docs-body-copy">signingSecret 用于校验推送内容，与项目接入密钥、AI API Key 用途不同。创建配置时返回，也可通过“查看签名密钥”接口或后台的“密钥”操作重复获取；查看不会更换密钥。</p>
        <FieldTable rows={[
          ['X-Webhook-Event', 'string', '事件类型，与正文 eventType 相同'], ['X-Webhook-Id', 'string', '事件 ID，与正文 eventId 相同'],
          ['X-Webhook-Timestamp', 'Unix 秒', '本次投递的时间戳；重试时可能变化'], ['X-Webhook-Signature', 'sha256=十六进制摘要', 'HMAC-SHA256(signingSecret, timestamp + "." + 原始请求体)'],
        ]} />
        <FieldTable rows={[
          ['eventId / eventType', 'string', '事件唯一 ID 与事件类型'], ['occurredAt', 'ISO 8601 时间', '事件发生时间'],
          ['projectId / ticketId', 'string / string | null', '所属项目与工单；测试推送的 ticketId 为 null'],
          ['sequence', 'integer', '同一工单内递增的事件序号；不同工单之间不可比较'], ['data', 'object', '事件数据，见下表；不同事件的字段不完全相同'],
        ]} />
        <div className="doc-table-wrap"><table className="doc-table doc-events-table"><thead><tr><th>可订阅事件</th><th>触发时机</th><th>data 内容</th></tr></thead><tbody>{docWebhookEvents.map(([event, description, data]) => <tr key={event}><td><code>{event}</code></td><td>{description}</td><td>{data}</td></tr>)}</tbody></table></div>
        <div className="doc-protocol-notes">
          <p>审批完成会分别生成 ticket.message.agent、ticket.approval.completed、ticket.closed.manual 三个事件。审批结论读取 data.decision 或 data.ticket.decision；三个事件各有独立 eventId，需要按工单记录是否已处理该结论。</p>
          <p>超时、AI 提前结束、客服直接结束都可能没有审批结论。ticket.decision 为 null 时，不能视为批准。审批工单在 PROCESSING 时可追加消息，提交审批后自动结束。</p>
          <p>返回任意 2xx 视为投递成功，响应正文不作为聊天回复。超时、网络错误或非 2xx 会失败重试；首次失败后依次等待 30 秒、2 分钟、10 分钟、30 分钟，之后每次 1 小时，最多重试 maxRetries 次。</p>
          <p>投递可能重复或乱序：按 eventId 去重，按同一 ticketId 的 sequence 判断顺序。验签须使用未经重新序列化的原始请求体。测试按钮发送 webhook.test，data 包含 message、webhookName；该测试事件无需加入订阅列表。</p>
        </div>
        <DocCode title="审批完成推送示例" format="HTTP · 主要业务字段" value={webhookRequest} copy={renderCopy} />
      </section>

      <section className="docs-section" id="doc-fields">
        <div className="docs-section-title"><span>字段与状态</span><h2>返回对象的主要业务字段</h2><p>ID 为实际对象 ID，时间采用 ISO 8601 字符串。各接口响应示例展示主要业务字段，实际响应可能包含更多字段。</p></div>
        <h3 className="doc-object-title">account · 账号</h3>
        <FieldTable rows={[
          ['id / projectId', 'string', 'AI 或客服账号 ID / 所属项目 ID'], ['username / displayName', 'string', '固定登录账号 / 可修改的昵称'],
          ['role', 'ROBOT / AGENT', 'AI / 客服；创建后固定，不支持切换角色'], ['status', 'ACTIVE / DISABLED', '正常 / 停用'],
          ['avatarUrl / avatarColor', 'string | null / string', '头像 / 默认头像色块'], ['createdAt', 'string', '账号创建时间'],
        ]} />
        <h3 className="doc-object-title">webhook · 推送配置</h3>
        <FieldTable rows={[
          ['id / projectId', 'string', '配置 ID / 所属项目 ID'], ['name / url', 'string', '配置名称 / 接收推送地址'],
          ['robotId', 'string | null', '指定 AI 账号 ID；null 表示项目全部 AI'], ['eventTypes', 'string[]', '已订阅事件'],
          ['status', 'ACTIVE / DISABLED', '启用 / 停用'], ['timeoutSeconds / maxRetries', 'integer', '单次投递超时秒数 / 首次失败后的最多重试次数'],
          ['createdAt / updatedAt', 'string', '创建 / 最后修改时间'],
        ]} />
        <h3 className="doc-object-title">ticket · 工单</h3>
        <FieldTable rows={[
          ['id / projectId / robotId', 'string', '工单 ID / 项目 ID / 发起 AI 账号 ID'], ['title / type', 'string / CHAT | APPROVAL', '工单标题 / 形态'],
          ['status', 'string', 'WAITING 待处理；PROCESSING 处理中；CLOSED_MANUAL 主动结束或审批完成；CLOSED_TIMEOUT 超时结束'],
          ['options', 'string[]', '审批选项，最后一项为“其他”；对话工单为 []'], ['decision', 'object | null', '审批结论：option、input、agentId、decidedAt；没有结论时为 null'],
          ['assigneeId / transferred', 'string | null / boolean', '指定或当前处理客服 / 是否处于转单待处理；释放后回到 WAITING，历史消息保留'],
          ['waitingExpiresAt', 'string | null', '待处理截止时间；项目未设置待处理超时时为 null'],
          ['expiresAt', 'string | null', '处理中无消息截止时间，开始处理及后续新消息会刷新；待处理时为 null'],
          ['createdAt / lastMessageAt', 'string', '创建时间 / 最后消息时间'], ['acceptedAt', 'string | null', '本次开始处理时间；转单和释放后清空'],
          ['closedAt / closeReason', 'string | null', '结束时间 / 结束原因；尚未结束时为 null'],
        ]} />
        <div className="doc-protocol-notes"><p>每个 AI 未结束工单上限与待处理超时可在项目中设置，0 表示不限制。待处理计时在新建、转单和释放后开始；开始处理后的无消息超时默认为 20 分钟，可按项目修改。系统定时检查到期工单，结束状态不代表审批通过。</p><p>审批 decision.option 为选中的选项；选择“其他”时 decision.input 为必填内容（1–2000 字），普通选项的 input 为 ""；agentId 为审批客服，decidedAt 为审批时间。</p></div>
        <DocCode title="审批结果节选" format="JSON · 查询响应中的 ticket" value={json(docApprovalResult)} copy={renderCopy} />
        <h3 className="doc-object-title">message · 消息</h3>
        <FieldTable rows={[
          ['id / ticketId', 'string', '消息 ID / 所属工单 ID'], ['senderId / senderName', 'string', '发送者 ID / 消息保存时的展示名称'],
          ['senderType', 'ROBOT / AGENT / SYSTEM', 'AI / 客服 / 系统流转记录'], ['content', 'string', '消息正文；创建工单的 content 保存为第一条 AI 消息'],
          ['createdAt', 'string', '消息时间'], ['senderAvatarUrl / senderAvatarColor', '可选', '发送者当前头像 / 默认头像色块'],
        ]} />
      </section>

      <section className="docs-section" id="doc-errors">
        <div className="docs-section-title"><span>错误响应</span><h2>按 HTTP 状态与 code 判断失败原因</h2><p>失败响应包含 code 和 message，参数校验失败还包含 issues。先确认所用密钥类型，再检查项目、账号与工单状态。</p></div>
        <div className="doc-table-wrap"><table className="doc-table doc-errors-table"><thead><tr><th>HTTP</th><th>code</th><th>含义</th></tr></thead><tbody>{docErrors.map(([status, code, description]) => <tr key={code}><td>{status}</td><td><code>{code}</code></td><td>{description}</td></tr>)}</tbody></table></div>
        <DocCode title="错误响应示例" format="401 Unauthorized · JSON" value={json({ code: 'INVALID_PROJECT_KEY', message: '项目接入密钥无效' })} copy={renderCopy} />
      </section>
    </div>
  </section>;
}
