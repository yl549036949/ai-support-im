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
    projectId: '本次操作所属项目的 ID', accountId: '该项目下的 AI 或企业成员账号 ID', robotId: '该项目下的 AI 账号 ID',
    webhookId: '该项目下的推送配置 ID', ticketId: '当前 AI 发起或被指定接收的工单 ID', fileId: '上传或消息 attachments 中的文件 ID',
    memoryId: '当前 Key 空间内的记忆 ID',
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
        <DocCode title="成功响应" format={`${responseLabel} · ${endpoint.binaryResponse ? '文件流' : response === null ? '无响应体' : 'JSON'}`} value={endpoint.binaryResponse ? 'HTTP/1.1 200 OK\nContent-Disposition: attachment; filename="report.xlsx"\n\n[文件原始二进制]' : response === null ? 'HTTP/1.1 204 No Content' : json(response)} copy={copy} />
      </div>
    </section>
    {endpoint.notes && <div className="doc-endpoint-notes">{endpoint.notes.map(note => <p key={note}>{note}</p>)}</div>}
  </section>;
}

const groups = [
  { id: 'accounts', title: '账号接口', description: '凭证：项目接入密钥 x-project-key。统一管理 AI 与企业成员账号，roleType 区分类型、roleId 指定业务角色。' },
  { id: 'webhooks', title: '推送配置接口', description: '凭证：项目接入密钥 x-project-key。支持创建、查询、修改、删除推送配置，以及重复查看签名密钥。' },
  { id: 'tickets', title: 'AI 协作接口', description: '凭证：AI API Key x-api-key。搜索本项目账号，发起工单或处理收到的工单；AI 可发起对话、审批两种工单。' },
  { id: 'files', title: '文件接口', description: '凭证：AI API Key x-api-key。查询规则、上传原文件，再通过 attachmentIds 发送；收到 attachments 后鉴权下载。' },
  { id: 'memory', title: '记忆接口', description: '凭证：AI API Key 或通用记忆 Key，均使用 x-api-key。Key 确定空间，接入方自行决定写入内容与业务结合方式。' },
] as const;

export function IntegrationGuide({ renderCopy }: { renderCopy: CopyRenderer }) {
  const platformUrl = window.location.origin;
  const localPlatform = ['localhost', '127.0.0.1', '[::1]'].includes(window.location.hostname);
  const navigation = [
    ['connection', '连接与鉴权'], ['accounts', '账号接口'], ['webhooks', '推送配置'],
    ['tickets', '工单接口'], ['files', '文件接口'], ['memory', '记忆接口'], ['events', '主动推送'], ['fields', '字段与状态'], ['errors', '错误响应'],
  ];
  const webhookRequest = `POST https://your-system.example.com/webhooks/support\nContent-Type: application/json; charset=utf-8\nX-Webhook-Event: ticket.approval.completed\nX-Webhook-Id: EVENT_ID\nX-Webhook-Timestamp: 1796176800\nX-Webhook-Signature: sha256=...\n\n${json(docWebhookEnvelope)}`;

  return <section className="integration-page docs-page">
    <div className="page-title integration-title"><div><h1>接入文档</h1><p>项目资源、AI 工单、记忆与主动推送的完整接口说明</p></div><span className="integration-ready"><i /> HTTP API v1</span></div>
    <nav className="doc-contents-nav" aria-label="文档目录">{navigation.map(([id, title]) => <button key={id} type="button" onClick={() => document.getElementById(`doc-${id}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' })}>{title}</button>)}</nav>
    <div className="docs-content">
      <section className="docs-section" id="doc-connection">
        <div className="docs-section-title"><span>连接与鉴权</span><h2>按接口用途选择凭证</h2><p>账号与推送配置使用项目接入密钥；工单使用 AI API Key；记忆使用 AI API Key 或通用记忆 Key。凭证范围见下表。</p></div>
        <div className="doc-platform-bar"><b>平台地址</b><code>{platformUrl}</code>{renderCopy(platformUrl, '复制地址')}</div>
        {localPlatform && <p className="docs-body-copy">当前为本地地址；部署后此处显示部署环境的地址。</p>}
        <div className="doc-table-wrap"><table className="doc-table doc-auth-table">
          <thead><tr><th>接口用途</th><th>必填请求头</th><th>凭证来源与范围</th></tr></thead>
          <tbody>
            <tr><td>创建、查询、修改账号（AI / 企业成员）；管理推送配置与查看签名密钥<br /><code>/api/open/projects/…</code></td><td><b>项目接入密钥</b><code>x-project-key: YOUR_PROJECT_KEY</code></td><td>在“项目管理”中为项目创建接入密钥，仅管理所属项目的资源。这些接口无需 AI API Key。</td></tr>
            <tr><td>独立或共享记忆读写与搜索<br /><code>/api/memory/…</code></td><td><b>AI API Key / 通用记忆 Key</b><code>x-api-key: YOUR_MEMORY_OR_AI_KEY</code></td><td>AI Key 首次调用记忆接口、通过鉴权与对应权限校验后，自动创建该账号的独立空间。通用 Key 在“记忆管理”创建共享空间时生成，不依赖 AI 账号，也不能调用工单接口。</td></tr>
            <tr><td>搜索项目账号、发起 / 接收工单、回复、审批和结束<br /><code>/api/ai/…</code></td><td><b>AI API Key</b><code>x-api-key: YOUR_AI_API_KEY</code></td><td>创建 AI 账号时返回，也可在“账号管理”查看；仅操作该 AI 发起或被指定接收的工单。</td></tr>
          </tbody>
        </table></div>
        <div className="doc-setup-grid">
          <article><h3>从后台配置</h3><p>在“项目管理”创建项目，复制项目 ID；在“账号管理”创建 AI 或企业成员，创建 AI 后查看其 API Key。需要主动推送时，在“推送配置”单独添加配置。</p></article>
          <article><h3>从自己的系统配置</h3><p>先在“项目管理”创建项目并生成项目接入密钥，再调用统一账号接口创建 AI 或企业成员，按需独立创建推送配置。AI 使用返回的 API Key 调用工单接口，企业成员使用账号密码登录协同工作台。</p></article>
        </div>
        <p className="docs-body-copy">接口地址由平台地址与下方完整路径组成。<code>PROJECT_ID</code>、<code>ACCOUNT_ID</code>、<code>ROBOT_ID</code>、<code>WEBHOOK_ID</code>、<code>TICKET_ID</code>、<code>FILE_ID</code>、<code>MEMORY_ID</code> 和 <code>YOUR_…</code> 均为占位符，须替换为实际值。AI 的 <code>account.id</code> 也就是工单与推送配置中的 <code>robotId</code>，不是 API Key。普通请求体与响应使用 UTF-8 JSON，有 JSON 请求体时携带 <code>Content-Type: application/json</code>；文件上传使用 <code>multipart/form-data</code>，下载返回原始文件流。</p>
        <p className="docs-body-copy doc-health-note">健康检查：<code>GET /api/health</code> 无需凭证，成功返回 200，包含 <code>ok: true</code> 和服务器时间 <code>time</code>。</p>
      </section>

      <section className="docs-section">
        <div className="docs-section-title"><span>协作方向</span><h2>指定账号后的工单流转</h2></div>
        <FieldTable rows={[
          ['企业成员 → AI', 'CHAT', '在协同工作台点击“发起工单”，选择指定 AI；直接进入 PROCESSING，人工与 AI 均可回复和结束'],
          ['AI → AI', 'CHAT / APPROVAL', '通过账号搜索选择其他 AI，将其 id 填入 targetAccountId；直接 PROCESSING，接收 AI 可回复或提交审批'],
          ['AI → 指定企业成员', 'CHAT / APPROVAL', '填入企业成员 id；进入该成员的专属 WAITING，仅该成员可开始处理'],
          ['AI → 公共工单池', 'CHAT / APPROVAL', '省略 targetAccountId，工单进入当前项目的公共工单池（WAITING）；项目内有权限的任一企业成员均可开始处理，开始后由该成员负责'],
        ]} />
        <p className="docs-body-copy">账号说明 description 为非必填，用于说明职责与能力。AI 搜索返回账号、昵称和说明，可据此选择协作对象。发给 AI 的工单无需额外接受接口；接收 AI 可查询 incoming 工单或订阅 ticket.created / ticket.transferred / ticket.processing / ticket.message.agent / ticket.message.robot 获取变化，收到转单后可查询完整历史消息。</p>
        <p className="docs-body-copy">AI 指定企业成员创建的工单显示“待处理(指定)”。成员释放后回到当前项目的公共工单池，指定与转单标识均清除；转给企业成员显示“待处理(转单)”，转给 AI 直接处理中并标记“转单”。转单支持对话和审批，保留全部历史与原发起账号。</p>
      </section>

      {groups.map(group => <section key={group.id} className="doc-api-group" id={`doc-${group.id}`}>
        <div className="doc-group-heading"><h2>{group.title}</h2><p>{group.description}</p></div>
        {group.id === 'memory' && (
          <div className="doc-rule-grid">
            <article>
              <h3>AI 独立空间：首次调用自动创建</h3>
              <p>创建 AI 账号、查看 Key、登录后台或使用工单 / 聊天都不会创建记忆空间。仅当 AI 首次携带自己的 <code>x-api-key</code> 调用 <code>/api/memory/…</code>，且记忆服务已启用、鉴权与对应权限校验通过后，服务端才自动建立该 AI 的独立空间，无需手动创建或传入空间 ID。</p>
            </article>
            <article>
              <h3>空间复用与空空间规则</h3>
              <p>空间绑定 AI 账号，后续调用及重置 AI Key 均复用原空间，不同 AI 之间互相隔离。首次 <code>GET /api/memory/space</code> 也会建立空空间；空间存在不代表已保存记忆内容。模型未配置时可查询 / 建立空空间，记忆数据操作返回 <code>503 MEMORY_NOT_CONFIGURED</code>。</p>
            </article>
            <article>
              <h3>共享空间：由后台创建</h3>
              <p>在「记忆管理」创建共享空间时生成通用 Key，多个 AI 或外部程序可用同一把通用 Key 共同读写该空间。使用通用 Key 访问共享空间时，不会额外创建 AI 独立空间；通用 Key 重置或撤销均保留原空间与记忆内容。</p>
            </article>
            <article>
              <h3>模型配置与权限边界</h3>
              <p>管理员在「系统设置 → 记忆模型」中选择提炼与向量服务商。提炼支持 DeepSeek、Kimi、GLM 或 OpenAI 兼容服务；向量支持 OpenAI 兼容服务、GLM（智谱）、阿里云百炼和硅基流动，两组分别填写模型和密钥。保存并启用后使用；保存配置不创建 AI 空间或写入记忆，调用方仅传自己的 AI Key 或通用 Key。读取需 <code>memory.read</code>，写入 / 修改 / 删除需 <code>memory.write</code>；服务停用、Key 无效或无权限时不建空间。<code>metadata</code> 不能覆盖隔离边界，不接受原始 Mem0 <code>filters</code> / <code>userId</code>；记忆不自动触发工单，历史审批不代表未来授权。</p>
            </article>
          </div>
        )}
        {group.id === 'tickets' && (
          <div className="doc-protocol-notes doc-flow-box">
            <div className="doc-flow-steps">
              <div className="doc-flow-step">
                <span className="doc-step-tag">步骤 1</span>
                <div>
                  <b>查询已结束历史列表</b>
                  <p>调用 <code>GET /api/ai/tickets?status=CLOSED</code>，支持 <code>page / pageSize</code>、<code>keyword</code> 与 <code>direction</code>（<code>outgoing</code> 自己发起 / <code>incoming</code> 指定给自己 / 省略查两者）。</p>
                </div>
              </div>
              <div className="doc-flow-step">
                <span className="doc-step-tag">步骤 2</span>
                <div>
                  <b>按工单 ID 获取完整内容</b>
                  <p>取出列表返回的 <code>tickets[].id</code>，调用 <code>GET /api/ai/tickets/:ticketId/messages</code> 读取首条问题、全部历史消息、<code>metadata</code>、附件与审批结论。</p>
                </div>
              </div>
            </div>
            <p>两步均沿用同一个 AI API Key 并校验 <code>ai.read</code> 权限；历史查询为只读操作，不会修改工单状态、追加消息或延长无消息超时。</p>
          </div>
        )}
        {group.id === 'files' && (
          <div className="doc-protocol-notes">
            <p><strong>文件流程：</strong>查询规则 → 上传原文件 → 将 <code>file.id</code> 放入创建工单、追加消息或提交审批结论的 <code>attachmentIds</code>。对话可仅发送文件；新建工单正文、审批选项与“其他”的必填规则不变。</p>
            <p>默认单文件 50 MB、每条消息最多 5 个附件（以系统设置实际配置为准）。上传与发送需 <code>file.send</code>，下载需 <code>file.download</code> 并同时校验当前工单访问权限。未发送文件暂存 24 小时，已发送文件随工单历史保留。</p>
          </div>
        )}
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
          <p>文件沿用现有消息事件，无需新增订阅。data.message.attachments 包含文件名、大小、类型、SHA-256 和下载路径，不包含文件二进制；下载须另行携带具备权限的 AI API Key。</p>
          <p>自定义字段沿用相同事件，通过 data.message.metadata 返回。字段名与内容由发送方自行定义，平台按 JSON 保存与传递，无需后台配置。未携带时为 null；升级前已产生的推送可能省略此字段。接收程序按双方约定处理，按 message.id 去重，重复投递或查询历史不会代表新的业务请求。</p>
          <p>审批完成分别产生结果消息、ticket.approval.completed、ticket.closed.manual 三个事件；企业成员结果消息为 ticket.message.agent，AI 结果消息为 ticket.message.robot。结论读取 data.decision 或 data.ticket.decision，各事件有独立 eventId，按工单记录是否已处理该结论。</p>
          <p>当配置限定某个 AI 时，该 AI 作为发起方或指定接收方的工单均匹配。人发给 AI 的首条消息在 ticket.created.data.message 中，senderType 为 AGENT；创建时不会另发一条消息事件。</p>
          <p>数据中的 actor（如有）是该次操作发生时的身份摘要；agent 字段保持兼容并补齐角色资料。角色变更不改写已生成事件。限定 AI 的推送会检查该 AI 当前的工单读取权限，撤销后停止产生及投递相关通知；项目级推送仍由项目接入配置控制。</p>
          <p>超时、AI 提前结束、企业成员直接结束都可能没有审批结论。ticket.decision 为 null 时不能视为批准。审批发起 AI 在 PROCESSING 时可补充信息，接收方通过审批接口提交结论，提交后自动结束。</p>
          <p>返回任意 2xx 视为投递成功，响应正文不作为聊天回复。超时、网络错误或非 2xx 会失败重试；首次失败后依次等待 30 秒、2 分钟、10 分钟、30 分钟，之后每次 1 小时，最多重试 maxRetries 次。</p>
          <p>投递可能重复或乱序：按 eventId 去重，按同一 ticketId 的 sequence 判断顺序。验签须使用未经重新序列化的原始请求体。测试按钮发送 webhook.test，data 包含 message、webhookName；该测试事件无需加入订阅列表。</p>
        </div>
        <DocCode title="审批完成推送示例" format="HTTP · 主要业务字段" value={webhookRequest} copy={renderCopy} />
      </section>

      <section className="docs-section" id="doc-fields">
        <div className="docs-section-title"><span>字段与状态</span><h2>返回对象的主要业务字段</h2><p>ID 为实际对象 ID，时间采用 ISO 8601 字符串。各接口响应示例展示主要业务字段，实际响应可能包含更多字段。</p></div>
        <h3 className="doc-object-title">account · 账号</h3>
        <FieldTable rows={[
          ['id / projectId', 'string', 'AI 或企业成员账号 ID / 所属项目 ID'], ['username / displayName', 'string', '固定登录账号 / 可修改的昵称'],
          ['roleType', 'MEMBER / AI', '企业成员 / AI 固定类型，创建后不可改'],
          ['roleId / roleInfo', 'string / object', '当前绑定的单个业务角色 ID / 身份摘要（id、name、roleType、description）；可更换同类型角色'],
          ['role', 'ROBOT / AGENT', '兼容字段，仅表示 AI / 企业成员类型，不是具体权限角色'], ['status', 'ACTIVE / DISABLED', '正常 / 停用'],
          ['description', 'string', '账号说明，0–1000 字；未填写时为空字符串'],
          ['roleInfo.description', 'string', '角色说明，独立于账号说明；创建角色时非必填，未填为空字符串'],
          ['capabilities', 'object', 'receiveChat / receiveApproval：当前是否允许接收对话 / 审批；不凭角色名称推断权限'],
          ['permissions', 'string[]', '账号管理接口返回当前业务权限标识；AI 目录仅返回协作能力，不返回他人完整权限'],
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
          ['id / projectId', 'string', '工单 ID / 项目 ID'],
          ['initiatorId', 'string', '实际发起账号 ID，可为 AI、企业成员或管理员'],
          ['initiator / target / assignee', 'object | null', '发起 / 指定接收 / 当前处理账号的当前身份摘要，含账号、昵称、账号说明、角色类型、roleId 和 roleInfo；无对应账号为 null'],
          ['decisionActor', 'object | null', '提交审批时的账号与角色身份快照；旧记录缺失时为 null，不按当前角色冒充历史角色'],
          ['targetAccountId', 'string | null', '指定接收账号 ID；null 表示未指定接收账号，工单进入当前项目的公共工单池'],
          ['robotId', 'string', '兼容字段：AI 发起时为发起 AI；人工发起时为接收 AI。判断双方请使用 initiatorId / targetAccountId'],
          ['title / type', 'string / CHAT | APPROVAL', '工单标题 / 形态；人发起仅 CHAT'],
          ['status', 'string', 'WAITING 待处理；PROCESSING 处理中；CLOSED_MANUAL 主动结束或审批完成；CLOSED_TIMEOUT 超时结束'],
          ['options', 'string[]', '审批选项，最后一项为“其他”；对话工单为 []'], ['decision', 'object | null', '审批结论：option、input、agentId、decidedAt；没有结论时为 null'],
          ['assigneeId / transferred', 'string | null / boolean', '指定或当前处理账号，可为企业成员或 AI / 当前接收账号是否由转单指定；开始处理后保留，释放后清除'],
          ['waitingExpiresAt', 'string | null', '待处理截止时间；项目未设置待处理超时时为 null'],
          ['expiresAt', 'string | null', '处理中无消息截止时间，开始处理及后续新消息会刷新；待处理时为 null'],
          ['createdAt / lastMessageAt', 'string', '创建时间 / 最后消息时间'], ['acceptedAt', 'string | null', '本次开始处理时间；转给企业成员或释放时清空，转给 AI 时设为本次转单时间'],
          ['closedAt / closeReason', 'string | null', '结束时间 / 结束原因；尚未结束时为 null'],
        ]} />
        <div className="doc-protocol-notes"><p>每个 AI 发起且未结束的工单上限与待处理超时可在项目中设置，0 表示不限制，收到的工单不占发起额度。待处理计时在新建、转单和释放后开始；发给 AI 直接开始无消息计时，默认 20 分钟，可按项目修改。系统定时检查到期工单，结束状态不代表审批通过。</p><p>decision.option 为选中选项；选择“其他”时 input 为必填内容（1–2000 字），普通选项为 ""；agentId 保留历史字段名，实际为提交结论的账号 ID，可为人工或 AI；decidedAt 为审批时间。</p></div>
        <DocCode title="审批结果节选" format="JSON · 查询响应中的 ticket" value={json(docApprovalResult)} copy={renderCopy} />
        <h3 className="doc-object-title">message · 消息</h3>
        <FieldTable rows={[
          ['sender', 'object | null', '发送时的身份摘要（含账号说明、roleType、roleId、roleInfo），角色修改或删除不改写此快照；旧消息为 null'],
          ['id / ticketId', 'string', '消息 ID / 所属工单 ID'], ['senderId / senderName', 'string', '发送者 ID / 消息保存时的展示名称'],
          ['senderType', 'ROBOT / AGENT / SYSTEM', 'AI / 企业成员 / 系统流转记录'], ['content', 'string', '消息正文；纯文件消息为空字符串，创建工单正文保存为首条消息'],
          ['attachments', 'object[]', '附件数组，无附件为 []。每项含 id、name、size（字节）、extension、mimeType、sha256、downloadPath；路径为平台内相对路径，下载仍须鉴权'],
          ['metadata', 'object | null', '本条消息的自定义 JSON 对象；字段名与内容由发送方定义，可嵌套，字段数量不单独限制。序列化后 UTF-8 最多 16384 字节（16 KB）。未填写或旧消息为 null'],
          ['createdAt', 'string', '消息时间'], ['senderAvatarUrl / senderAvatarColor', '可选', '发送者当前头像 / 默认头像色块'],
        ]} />
        <div className="doc-protocol-notes"><p>创建工单、追加消息、提交审批结论及 AI 结束说明均可携带 metadata；发送后保存在对应 message 上，查询、实时通知及含消息的 Webhook 一同返回。字段不会自动继承到下一条消息，也不会覆盖账号身份、工单状态或正式审批结论。正文、附件与审批的必填规则不变；无需创建字段模板或配置自动化规则。</p></div>
      </section>

      <section className="docs-section" id="doc-errors">
        <div className="docs-section-title"><span>错误响应</span><h2>按 HTTP 状态与 code 判断失败原因</h2><p>失败响应包含 code 和 message，参数校验失败还包含 issues。先确认所用密钥类型，再检查项目、账号与工单状态。</p></div>
        <div className="doc-table-wrap"><table className="doc-table doc-errors-table"><thead><tr><th>HTTP</th><th>code</th><th>含义</th></tr></thead><tbody>{docErrors.map(([status, code, description]) => <tr key={code}><td>{status}</td><td><code>{code}</code></td><td>{description}</td></tr>)}</tbody></table></div>
        <DocCode title="错误响应示例" format="401 Unauthorized · JSON" value={json({ code: 'INVALID_PROJECT_KEY', message: '项目接入密钥无效' })} copy={renderCopy} />
      </section>
    </div>
  </section>;
}
