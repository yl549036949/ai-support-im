import { lazy, Suspense, useCallback, useEffect, useId, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { io, type Socket } from 'socket.io-client';
import { api, ApiError, auth, login } from './api';
import { AccountSettings, Avatar, AvatarInput } from './AccountSettings';
import { AttachmentPicker, FileSettings, MessageAttachments, canSendFiles, useAttachments, useRequestKey } from './Attachments';
import { mergeTicketDetails, updateMessageProfiles, updateTicketProfile } from './profiles';
import { IntegrationGuide } from './IntegrationGuide';
import { TicketEfficiencyChart } from './TicketEfficiencyChart';
import { EFFICIENCY_LOOKBACK_DAYS } from './ticket-efficiency';
import { NewCollaborationTicket } from './NewCollaborationTicket';
import { AccountPicker } from './AccountPicker';
import { RoleSettings, RoleField } from './RoleSettings';
import { hasPermission } from './permissions';
import { Button, Icon, SelectField, type IconName } from './ui';
import type { Account, AccountProfile, DirectoryAccount, PermissionRole, PermissionDefinition, Message, Project, ProjectAccessKey, ProjectWebhook, Ticket, TicketPage, WebhookDelivery, WebhookEventType } from './types';

const MemoryManagement = lazy(() => import('./MemoryManagement').then(module => ({ default: module.MemoryManagement })));
const MemorySettings = lazy(() => import('./MemorySettings').then(module => ({ default: module.MemorySettings })));

const statusText: Record<Ticket['status'], string> = {
  WAITING: '待处理',
  PROCESSING: '处理中',
  CLOSED_MANUAL: '已主动结束',
  CLOSED_TIMEOUT: '已超时结束',
};

function BrandLogo({ size = 32, className }: { size?: number; className?: string }) {
  const uid = useId().replace(/:/g, '');
  const blueId = `brand-blue-${uid}`;
  const cyanId = `brand-cyan-${uid}`;
  const clipId = `brand-clip-${uid}`;
  const leftShape = 'M13.5 7.5A8.5 8.5 0 0 1 22 16A8.5 8.5 0 0 1 13.5 24.5H7A2 2 0 0 1 5 22.5V16A8.5 8.5 0 0 1 13.5 7.5Z';
  const rightShape = 'M22.5 28.5A8.5 8.5 0 0 1 14 20A8.5 8.5 0 0 1 22.5 11.5H29A2 2 0 0 1 31 13.5V20A8.5 8.5 0 0 1 22.5 28.5Z';
  return (
    <svg className={className} width={size} height={size} viewBox="0 0 36 36" fill="none" aria-hidden="true">
      <defs>
        <linearGradient id={blueId} x1="5" y1="7.5" x2="22" y2="24.5" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#1B64FF" />
          <stop offset="100%" stopColor="#0147EB" />
        </linearGradient>
        <linearGradient id={cyanId} x1="14" y1="11.5" x2="31" y2="28.5" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#2CD6FF" />
          <stop offset="100%" stopColor="#01BCEB" />
        </linearGradient>
        <clipPath id={clipId}>
          <path d={leftShape} />
        </clipPath>
      </defs>
      <path d={leftShape} fill={`url(#${blueId})`} />
      <path d={rightShape} fill={`url(#${cyanId})`} />
      <path d={rightShape} fill="#082F9C" clipPath={`url(#${clipId})`} />
      <path
        d="M13.5 11 14.9 14.6 18.5 16 14.9 17.4 13.5 21 12.1 17.4 8.5 16 12.1 14.6 13.5 11Z"
        fill="#FFFFFF"
      />
    </svg>
  );
}

/* 3D Isometric Icon Set inspired by the ZCOOL white + #0147EB reference library */
function IsoIcon({ kind }: { kind: 'waiting' | 'processing' | 'agent' | 'robot' }) {
  return (
    <svg className="iso-icon" width="52" height="52" viewBox="0 0 64 64" fill="none" aria-hidden="true">
      <polygon points="32,54 8,42 32,30 56,42" fill="#E6ECF5" />
      <polygon points="32,54 8,42 8,47 32,59" fill="#D4DFEE" />
      <polygon points="32,54 56,42 56,47 32,59" fill="#C4D2E6" />
      <polygon points="32,46 14,37 32,28 50,37" fill="#FFFFFF" stroke="#DCE5F2" strokeWidth="1" />
      {kind === 'waiting' && (
        <>
          <polygon points="32,12 44,18 44,32 32,38 20,32 20,18" fill="#FFFFFF" stroke="#D5E0F0" strokeWidth="1" />
          <polygon points="32,12 44,18 32,24 20,18" fill="#EBF2FF" />
          <polygon points="32,24 44,18 44,32 32,38" fill="#0147EB" />
          <circle cx="48" cy="24" r="3" fill="#059669" />
          <rect x="13" y="31" width="5" height="5" rx="1" fill="#0147EB" />
        </>
      )}
      {kind === 'processing' && (
        <>
          <polygon points="32,14 46,21 32,28 18,21" fill="#0147EB" />
          <polygon points="18,21 32,28 32,39 18,32" fill="#1D5DF0" />
          <polygon points="46,21 32,28 32,39 46,32" fill="#0136B5" />
          <polygon points="32,10 40,14 32,18 24,14" fill="#01BCEB" />
          <rect x="46" y="29" width="5" height="5" rx="1" fill="#0147EB" />
        </>
      )}
      {kind === 'agent' && (
        <>
          <path d="M32 11 43 16v10c0 7-4.5 11.8-11 14-6.5-2.2-11-7-11-14V16l11-5Z" fill="#FFFFFF" stroke="#D5E0F0" strokeWidth="1.2" />
          <path d="M32 14 40 17.5v8c0 5-3.2 8.7-8 10.5V14Z" fill="#0147EB" />
          <circle cx="17" cy="24" r="2.8" fill="#01BCEB" />
        </>
      )}
      {kind === 'robot' && (
        <>
          <polygon points="22,16 42,16 46,22 46,35 32,41 18,35 18,22" fill="#FFFFFF" stroke="#D5E0F0" strokeWidth="1.2" />
          <rect x="23" y="19" width="18" height="12" rx="2" fill="#0147EB" />
          <circle cx="28" cy="25" r="1.8" fill="#01BCEB" />
          <circle cx="36" cy="25" r="1.8" fill="#FFFFFF" />
          <rect x="30" y="12" width="4" height="5" rx="1" fill="#0147EB" />
        </>
      )}
    </svg>
  );
}

function EmptyIllustration() {
  return (
    <svg width="96" height="82" viewBox="0 0 120 100" fill="none" aria-hidden="true">
      <ellipse cx="60" cy="70" rx="46" ry="18" fill="#F1F5FB" stroke="#DCE5F3" strokeWidth="1.5" />
      <ellipse cx="60" cy="67" rx="34" ry="12" fill="#FFFFFF" stroke="#D3DFEF" strokeWidth="1.2" />
      <ellipse cx="60" cy="64" rx="20" ry="7.5" fill="#EFF4FF" stroke="#0147EB" strokeWidth="1.2" strokeDasharray="3 3" />
      <polygon points="60,24 76,32 60,40 44,32" fill="#FFFFFF" stroke="#CBD7EB" strokeWidth="1.2" />
      <polygon points="44,32 60,40 60,55 44,47" fill="#E6EEF9" stroke="#CBD7EB" strokeWidth="1.2" />
      <polygon points="76,32 60,40 60,55 76,47" fill="#0147EB" />
      <circle cx="24" cy="54" r="2.5" fill="#0147EB" />
      <circle cx="96" cy="48" r="2" fill="#01BCEB" />
      <circle cx="88" cy="74" r="2" fill="#0147EB" opacity=".5" />
    </svg>
  );
}

function DangerOrbitBadge() {
  return (
    <svg width="46" height="46" viewBox="0 0 56 56" fill="none" aria-hidden="true">
      <ellipse cx="28" cy="28" rx="24" ry="10" transform="rotate(-18 28 28)" stroke="#FCA5A5" strokeWidth="1.2" />
      <circle cx="28" cy="28" r="16" fill="#EB0101" />
      <rect x="26.5" y="18" width="3" height="12" rx="1.5" fill="#FFFFFF" />
      <circle cx="28" cy="35" r="1.8" fill="#FFFFFF" />
      <circle cx="48" cy="20" r="2.5" fill="#EB0101" />
    </svg>
  );
}

function TicketStatusDonut({ tickets, loading = false }: { tickets: Ticket[]; loading?: boolean }) {
  if (loading) return <div className="donut-card-body donut-loading" role="status">正在加载状态分布…</div>;
  const total = tickets.length;
  const segments = [
    { key: 'WAITING', label: '待处理', color: '#059669', count: tickets.filter(t => t.status === 'WAITING').length },
    { key: 'PROCESSING', label: '处理中', color: '#0147EB', count: tickets.filter(t => t.status === 'PROCESSING').length },
    { key: 'CLOSED_MANUAL', label: '已主动结束', color: '#98A2B3', count: tickets.filter(t => t.status === 'CLOSED_MANUAL').length },
    { key: 'CLOSED_TIMEOUT', label: '已超时结束', color: '#CBD5E1', count: tickets.filter(t => t.status === 'CLOSED_TIMEOUT').length },
  ];

  const nonZeroSegments = segments.filter(seg => seg.count > 0).length;
  const radius = 44;
  const circumference = 2 * Math.PI * radius;
  let offset = 0;

  return (
    <div className="donut-card-body">
      <div className="donut-chart-wrap">
        <svg viewBox="0 0 120 120" className="donut-svg" aria-label="工单状态分布图">
          <circle cx="60" cy="60" r={radius} fill="none" stroke="#EEF2F8" strokeWidth="12" />
          {total > 0 && segments.map(seg => {
            if (!seg.count) return null;
            const len = (seg.count / total) * circumference;
            const segmentLen = nonZeroSegments === 1 ? circumference : Math.max(len - 1.5, 2);
            const dashOffset = -offset;
            offset += len;
            return (
              <circle
                key={seg.key}
                cx="60"
                cy="60"
                r={radius}
                fill="none"
                stroke={seg.color}
                strokeWidth="12"
                strokeDasharray={`${segmentLen} ${circumference}`}
                strokeDashoffset={dashOffset}
                transform="rotate(-90 60 60)"
              />
            );
          })}
        </svg>
        <div className="donut-center">
          <strong>{total}</strong>
          <span>总工单</span>
        </div>
      </div>
      <ul className="donut-legend">
        {segments.map(seg => {
          const pct = total ? Math.round((seg.count / total) * 100) : 0;
          return (
            <li key={seg.key} className={seg.count === 0 ? 'is-zero' : undefined}>
              <i style={{ background: seg.color }} />
              <span className="legend-name">{seg.label}</span>
              <span className="legend-val">{seg.count}<small>单 · {pct}%</small></span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function formatTime(value: string | null | undefined) {
  if (!value) return '--';
  return new Intl.DateTimeFormat('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).format(new Date(value));
}

function formatRelativeTime(value: string | null | undefined) {
  if (!value) return '--';
  const seconds = Math.max(0, Math.floor((Date.now() - new Date(value).getTime()) / 1000));
  if (seconds < 60) return '刚刚';
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} 分钟前`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} 小时前`;
  const days = Math.floor(hours / 24);
  return days < 7 ? `${days} 天前` : formatTime(value);
}

function useToast() {
  const [toast, setToast] = useState('');
  const show = useCallback((message: string) => {
    setToast(message);
    window.setTimeout(() => setToast(''), 2600);
  }, []);
  return { toast, show };
}

function matchesTicketId(id: string, keyword: string): boolean {
  const normalizedId = id.toLowerCase();
  const normalizedQuery = keyword.replace(/^#+/, '');
  return normalizedId.includes(keyword) || (Boolean(normalizedQuery) && normalizedId.includes(normalizedQuery));
}

function StatusBadge({ ticket }: { ticket: Ticket }) {
  const waiting = ticket.status === 'WAITING';
  const assignment = ticket.transferred ? '转单' : ticket.targetAccountId ? '指定' : '';
  return <span className={`status ${ticket.status.toLowerCase()}`}>{waiting && assignment ? `待处理(${assignment})` : statusText[ticket.status]}</span>;
}

function TicketAssignmentBadge({ ticket }: { ticket: Ticket }) {
  if (ticket.status === 'WAITING') return null;
  if (ticket.transferred) return <span className="ticket-assignment transferred">转单</span>;
  return ticket.targetAccountId ? <span className="ticket-assignment directed">指定</span> : null;
}

function Empty({ title, children, action }: { title?: string; children: ReactNode; action?: ReactNode }) {
  return (
    <div className="empty">
      <EmptyIllustration />
      {title && <strong className="empty-title">{title}</strong>}
      <div className="empty-desc">{children}</div>
      {action && <div className="empty-action">{action}</div>}
    </div>
  );
}

function legacyCopyText(value: string): boolean {
  const textarea = document.createElement('textarea');
  textarea.value = value;
  textarea.readOnly = true;
  textarea.style.position = 'fixed';
  textarea.style.inset = '0 auto auto -9999px';
  textarea.style.opacity = '0';
  document.body.appendChild(textarea);
  textarea.focus();
  textarea.select();
  textarea.setSelectionRange(0, value.length);
  try {
    return document.execCommand('copy');
  } finally {
    textarea.remove();
  }
}

async function writeClipboard(value: string): Promise<void> {
  if (window.isSecureContext && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(value);
      return;
    } catch {
      // Browser permissions can still reject the modern API; fall back below.
    }
  }
  if (!legacyCopyText(value)) throw new Error('Clipboard copy is unavailable');
}

function CopyButton({ value, onCopy, label = '复制' }: { value: string; onCopy: (message: string) => void; label?: string }) {
  const [copied, setCopied] = useState(false);
  async function copy() {
    try {
      await writeClipboard(value);
      setCopied(true);
      onCopy('已复制到剪贴板');
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      onCopy('复制失败，请手动选择');
    }
  }
  return (
    <button type="button" className={`copy-button${copied ? ' copied' : ''}`} onClick={() => void copy()}>
      <Icon name={copied ? 'check' : 'copy'} size={13} />
      <span>{copied ? '已复制' : label}</span>
    </button>
  );
}

const webhookEventLabels: Record<WebhookEventType | 'webhook.test', string> = {
  'ticket.created': '新工单',
  'ticket.processing': '开始处理',
  'ticket.message.agent': '企业成员回复',
  'ticket.message.robot': 'AI 追问',
  'ticket.closed.manual': '主动结束',
  'ticket.closed.timeout': '超时结束',
  'ticket.transferred': '工单转交', 'ticket.released': '工单释放', 'ticket.approval.completed': '审批完成',
  'webhook.test': '测试推送',
};

const webhookEvents = Object.keys(webhookEventLabels).filter(item => item !== 'webhook.test') as WebhookEventType[];

const deliveryStatusText: Record<WebhookDelivery['status'], string> = {
  PENDING: '等待投递',
  DELIVERING: '投递中',
  RETRY: '等待重试',
  DELIVERED: '已送达',
  FAILED: '投递失败',
};

type WebhookFormState = {
  projectId: string;
  name: string;
  url: string;
  eventTypes: WebhookEventType[];
  robotId: string;
  timeoutSeconds: number;
  maxRetries: number;
};

function WebhookConfigSection({
  projects,
  selected,
  onSelectProject,
  show,
}: {
  projects: Project[];
  selected: string;
  onSelectProject: (projectId: string) => void;
  show: (message: string) => void;
}) {
  const [webhooks, setWebhooks] = useState<ProjectWebhook[]>([]);
  const [loading, setLoading] = useState(false);
  const [showForm, setShowForm] = useState(false);
  const [editing, setEditing] = useState<ProjectWebhook | null>(null);
  const [form, setForm] = useState<WebhookFormState>({
    projectId: '', name: '', url: '', eventTypes: webhookEvents, robotId: '', timeoutSeconds: 5, maxRetries: 5,
  });
  const [formRobots, setFormRobots] = useState<Account[]>([]);
  const [saving, setSaving] = useState(false);
  const [secretPreview, setSecretPreview] = useState<{ webhook: ProjectWebhook; value: string; loading: boolean; error: string } | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<ProjectWebhook | null>(null);
  const [deletingWebhook, setDeletingWebhook] = useState(false);
  const [deliveryTarget, setDeliveryTarget] = useState<ProjectWebhook | null>(null);
  const [deliveries, setDeliveries] = useState<WebhookDelivery[]>([]);
  const [loadingDeliveries, setLoadingDeliveries] = useState(false);
  const [busyId, setBusyId] = useState('');

  const projectMap = useMemo(() => new Map(projects.map(item => [item.id, item.name])), [projects]);

  const loadWebhooks = useCallback(async () => {
    if (!selected || !projects.length) {
      setWebhooks([]);
      return;
    }
    setLoading(true);
    try {
      const scope = selected === 'all' ? projects : projects.filter(item => item.id === selected);
      const groups = await Promise.all(scope.map(async project => {
        const data = await api<{ webhooks: ProjectWebhook[] }>(`/api/projects/${project.id}/webhooks`);
        return data.webhooks.map(item => ({ ...item, projectName: project.name }));
      }));
      setWebhooks(groups.flat());
    } catch (error) {
      show(error instanceof Error ? error.message : '加载推送配置失败');
    } finally {
      setLoading(false);
    }
  }, [projects, selected, show]);

  useEffect(() => { void loadWebhooks(); }, [loadWebhooks]);
  useEffect(() => { setSecretPreview(null); }, [selected]);

  const loadFormRobots = useCallback(async (projectId: string) => {
    if (!projectId) {
      setFormRobots([]);
      return;
    }
    try {
      const data = await api<{ accounts: Account[] }>(`/api/projects/${projectId}/accounts`);
      setFormRobots(data.accounts.filter(item => item.role === 'ROBOT' && item.status === 'ACTIVE'));
    } catch (error) {
      setFormRobots([]);
      show(error instanceof Error ? error.message : '加载 AI 账号失败');
    }
  }, [show]);

  function openCreate() {
    const projectId = selected !== 'all' ? selected : projects[0]?.id ?? '';
    setEditing(null);
    setForm({ projectId, name: '', url: '', eventTypes: webhookEvents, robotId: '', timeoutSeconds: 5, maxRetries: 5 });
    setShowForm(true);
    void loadFormRobots(projectId);
  }

  function openEdit(webhook: ProjectWebhook) {
    setEditing(webhook);
    setForm({
      projectId: webhook.projectId,
      name: webhook.name,
      url: webhook.url,
      eventTypes: webhook.eventTypes,
      robotId: webhook.robotId ?? '',
      timeoutSeconds: webhook.timeoutSeconds,
      maxRetries: webhook.maxRetries,
    });
    setShowForm(true);
    void loadFormRobots(webhook.projectId);
  }

  async function saveWebhook(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!form.projectId) return show('请选择项目');
    if (!form.eventTypes.length) return show('至少选择一个推送事件');
    setSaving(true);
    try {
      const body = JSON.stringify({
        name: form.name,
        url: form.url,
        eventTypes: form.eventTypes,
        robotId: form.robotId || null,
        timeoutSeconds: Number(form.timeoutSeconds),
        maxRetries: Number(form.maxRetries),
      });
      if (editing) {
        await api(`/api/projects/${form.projectId}/webhooks/${editing.id}`, { method: 'PATCH', body });
        show('推送配置已更新');
      } else {
        const data = await api<{ webhook: ProjectWebhook; signingSecret: string }>(`/api/projects/${form.projectId}/webhooks`, { method: 'POST', body });
        setSecretPreview({ webhook: data.webhook, value: data.signingSecret, loading: false, error: '' });
        show('推送配置已创建');
      }
      setShowForm(false);
      await loadWebhooks();
    } catch (error) {
      show(error instanceof Error ? error.message : '保存失败');
    } finally {
      setSaving(false);
    }
  }

  async function toggleWebhook(webhook: ProjectWebhook) {
    setBusyId(webhook.id);
    try {
      const status = webhook.status === 'ACTIVE' ? 'DISABLED' : 'ACTIVE';
      await api(`/api/projects/${webhook.projectId}/webhooks/${webhook.id}`, {
        method: 'PATCH', body: JSON.stringify({ status }),
      });
      await loadWebhooks();
      show(status === 'ACTIVE' ? '推送已启用' : '推送已停用');
    } catch (error) {
      show(error instanceof Error ? error.message : '操作失败');
    } finally {
      setBusyId('');
    }
  }

  async function revealWebhookSecret(webhook: ProjectWebhook) {
    setSecretPreview({ webhook, value: '', loading: true, error: '' });
    try {
      const data = await api<{ signingSecret: string }>(`/api/projects/${webhook.projectId}/webhooks/${webhook.id}/signing-secret`);
      setSecretPreview(current => current?.webhook.id === webhook.id ? { ...current, value: data.signingSecret, loading: false } : current);
    } catch (error) {
      setSecretPreview(current => current?.webhook.id === webhook.id
        ? { ...current, loading: false, error: error instanceof Error ? error.message : '读取签名密钥失败' } : current);
    }
  }

  async function confirmDeleteWebhook() {
    if (!deleteTarget) return;
    const target = deleteTarget;
    setDeletingWebhook(true);
    setBusyId(target.id);
    try {
      await api(`/api/projects/${target.projectId}/webhooks/${target.id}`, { method: 'DELETE' });
      setDeleteTarget(null);
      setSecretPreview(current => current?.webhook.id === target.id ? null : current);
      if (deliveryTarget?.id === target.id) { setDeliveryTarget(null); setDeliveries([]); }
      await loadWebhooks();
      show('推送配置已删除');
    } catch (error) {
      show(error instanceof Error ? error.message : '删除推送配置失败');
    } finally {
      setDeletingWebhook(false);
      setBusyId(current => current === target.id ? '' : current);
    }
  }

  async function testWebhook(webhook: ProjectWebhook) {
    setBusyId(webhook.id);
    try {
      const data = await api<{ delivery: WebhookDelivery }>(`/api/projects/${webhook.projectId}/webhooks/${webhook.id}/test`, { method: 'POST' });
      show(data.delivery.status === 'DELIVERED' ? '测试推送已送达' : `测试失败：${data.delivery.lastError ?? '对方未正常响应'}`);
      if (deliveryTarget?.id === webhook.id) await loadDeliveries(webhook);
    } catch (error) {
      show(error instanceof Error ? error.message : '测试推送失败');
    } finally {
      setBusyId('');
    }
  }

  async function loadDeliveries(webhook: ProjectWebhook) {
    setDeliveryTarget(webhook);
    setLoadingDeliveries(true);
    try {
      const data = await api<{ deliveries: WebhookDelivery[] }>(`/api/projects/${webhook.projectId}/webhooks/${webhook.id}/deliveries?limit=50`);
      setDeliveries(data.deliveries);
    } catch (error) {
      show(error instanceof Error ? error.message : '加载投递记录失败');
    } finally {
      setLoadingDeliveries(false);
    }
  }

  async function retryDelivery(delivery: WebhookDelivery) {
    if (!deliveryTarget) return;
    setBusyId(delivery.id);
    try {
      const data = await api<{ delivery: WebhookDelivery }>(`/api/projects/${deliveryTarget.projectId}/webhooks/${deliveryTarget.id}/deliveries/${delivery.id}/retry`, { method: 'POST' });
      show(data.delivery.status === 'DELIVERED' ? '重试已送达' : '本次重试仍未送达');
      await loadDeliveries(deliveryTarget);
    } catch (error) {
      show(error instanceof Error ? error.message : '重试失败');
    } finally {
      setBusyId('');
    }
  }

  function toggleEvent(eventType: WebhookEventType) {
    setForm(current => ({
      ...current,
      eventTypes: current.eventTypes.includes(eventType)
        ? current.eventTypes.filter(item => item !== eventType)
        : [...current.eventTypes, eventType],
    }));
  }

  return (
    <section>
      <div className="page-title">
        <div><h1>推送配置</h1><p>将工单和对话事件主动推送给外部 AI 系统</p></div>
      </div>

      <div className="filter-panel webhook-filter-panel">
        <label>所属项目<SelectField value={selected} onChange={onSelectProject} options={[{ value: 'all', label: '全部项目' }, ...projects.map(item => ({ value: item.id, label: item.name }))]} /></label>
        <div className="filter-actions-group webhook-filter-actions">
          <Button type="button" variant="secondary" onClick={() => void loadWebhooks()} disabled={loading}><Icon name="refresh" size={14} /><span>{loading ? '刷新中' : '刷新'}</span></Button>
          <Button type="button" onClick={openCreate} disabled={!projects.length}><Icon name="plus" size={15} /><span>新建推送</span></Button>
        </div>
      </div>

      <div className="panel">
        <div className="table-toolbar">
          <span className="toolbar-title">推送地址</span>
          <span className="toolbar-note">共 {webhooks.length} 个配置，同一事件可同时推送到多个系统</span>
        </div>
        {loading ? (
          <div className="loading compact">正在加载推送配置…</div>
        ) : webhooks.length ? (
          <div className="table-scroll">
            <table className="webhook-table">
              <thead><tr><th>名称 / URL</th>{selected === 'all' && <th>所属项目</th>}<th>订阅事件</th><th>AI 范围</th><th>策略</th><th>状态</th><th className="col-action">操作</th></tr></thead>
              <tbody>
                {webhooks.map(webhook => (
                  <tr key={webhook.id}>
                    <td><div className="webhook-name-cell"><b title={webhook.name}>{webhook.name}</b><code title={webhook.url}>{webhook.url}</code></div></td>
                    {selected === 'all' && <td><span className="cell-clamp-2 sm" title={webhook.projectName ?? projectMap.get(webhook.projectId) ?? '--'}>{webhook.projectName ?? projectMap.get(webhook.projectId) ?? '--'}</span></td>}
                    <td><div className="event-tags">{webhook.eventTypes.map(item => <span key={item}>{webhookEventLabels[item]}</span>)}</div></td>
                    <td className="nowrap">{webhook.robotId ? '指定 AI' : '项目全部 AI'}</td>
                    <td className="nowrap muted-cell">{webhook.timeoutSeconds} 秒 / {webhook.maxRetries} 次重试</td>
                    <td className="nowrap"><span className={`status ${webhook.status === 'ACTIVE' ? 'processing' : 'closed_timeout'}`}>{webhook.status === 'ACTIVE' ? '已启用' : '已停用'}</span></td>
                    <td className="col-action">
                      <div className="webhook-actions">
                        <button type="button" className="table-op-btn" onClick={() => void loadDeliveries(webhook)}><Icon name="eye" size={14} /><span>记录</span></button>
                        <button type="button" className="table-op-btn" onClick={() => openEdit(webhook)}><span>编辑</span></button>
                        <button type="button" className="table-op-btn" disabled={busyId === webhook.id} onClick={() => void revealWebhookSecret(webhook)}><Icon name="key" size={13} /><span>密钥</span></button>
                        <button type="button" className="table-op-btn" disabled={busyId === webhook.id || webhook.status !== 'ACTIVE'} onClick={() => void testWebhook(webhook)}><Icon name="send" size={13} /><span>测试</span></button>
                        <button type="button" className="table-op-btn" disabled={busyId === webhook.id} onClick={() => void toggleWebhook(webhook)}><span>{webhook.status === 'ACTIVE' ? '停用' : '启用'}</span></button>
                        <button type="button" className="table-op-btn danger-text" disabled={busyId === webhook.id} onClick={() => setDeleteTarget(webhook)}><span>删除</span></button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <Empty title="还没有推送配置" action={<Button onClick={openCreate} disabled={!projects.length}>+ 新建推送</Button>}>新建后，工单状态和对话消息会实时推送给外部 AI 系统。</Empty>
        )}
      </div>

      {secretPreview && (
        <Modal title={`${secretPreview.webhook.name} · 签名密钥`} onClose={() => setSecretPreview(null)}>
          <div className="modal-form">
            <p className="docs-body-copy">用于验证推送签名，可在此重复查看和复制。</p>
            {secretPreview.loading ? <div className="loading compact">正在读取签名密钥…</div>
              : secretPreview.error ? <p role="alert" className="form-error">{secretPreview.error}</p>
                : <div className="api-key-result"><span>Signing Secret</span><code>{secretPreview.value}</code><CopyButton value={secretPreview.value} onCopy={show} label="复制密钥" /></div>}
            <div className="modal-actions"><Button type="button" variant="secondary" onClick={() => setSecretPreview(null)}>关闭</Button></div>
          </div>
        </Modal>
      )}

      {deleteTarget && (
        <Modal title="删除推送配置" onClose={() => !deletingWebhook && setDeleteTarget(null)}>
          <div className="modal-form">
            <div className="confirm-dialog-body"><DangerOrbitBadge /><div><strong>确定删除“{deleteTarget.name}”？</strong><p className="confirm-copy">配置与对应投递记录将一并删除，之后不再为此配置生成新投递，此操作无法恢复。</p></div></div>
            <div className="modal-actions"><Button type="button" variant="secondary" disabled={deletingWebhook} onClick={() => setDeleteTarget(null)}>取消</Button><Button type="button" variant="danger" disabled={deletingWebhook} onClick={() => void confirmDeleteWebhook()}>{deletingWebhook ? '删除中…' : '确认删除'}</Button></div>
          </div>
        </Modal>
      )}

      {showForm && (
        <Modal title={editing ? '编辑推送配置' : '新建推送配置'} onClose={() => !saving && setShowForm(false)} wide>
          <form onSubmit={saveWebhook} className="modal-form webhook-form">
            <div className="webhook-form-grid">
              <label><span><i>*</i>所属项目</span><SelectField value={form.projectId} disabled={Boolean(editing)} onChange={projectId => { setForm(current => ({ ...current, projectId, robotId: '' })); void loadFormRobots(projectId); }} options={projects.map(item => ({ value: item.id, label: item.name }))} /></label>
              <label><span><i>*</i>配置名称</span><input value={form.name} onChange={event => setForm(current => ({ ...current, name: event.target.value }))} placeholder="例如：生产运维 AI" maxLength={60} required /></label>
            </div>
            <label><span><i>*</i>接收地址</span><input value={form.url} onChange={event => setForm(current => ({ ...current, url: event.target.value }))} placeholder="https://your-ai.example.com/webhooks/support" type="url" required /></label>
            <label><span><i>*</i>订阅事件</span></label>
            <div className="webhook-event-grid">
              {webhookEvents.map(eventType => (
                <label key={eventType} className="check-option"><input type="checkbox" checked={form.eventTypes.includes(eventType)} onChange={() => toggleEvent(eventType)} /><span><b>{webhookEventLabels[eventType]}</b><small>{eventType}</small></span></label>
              ))}
            </div>
            <div className="webhook-form-grid">
              <label><span>AI 范围</span><SelectField value={form.robotId} onChange={robotId => setForm(current => ({ ...current, robotId }))} options={[{ value: '', label: '项目全部 AI' }, ...formRobots.map(item => ({ value: item.id, label: item.displayName }))]} /></label>
              <label><span>请求超时</span><SelectField value={String(form.timeoutSeconds)} onChange={value => setForm(current => ({ ...current, timeoutSeconds: Number(value) }))} options={[3, 5, 10, 15, 30].map(value => ({ value: String(value), label: `${value} 秒` }))} /></label>
              <label><span>失败重试</span><SelectField value={String(form.maxRetries)} onChange={value => setForm(current => ({ ...current, maxRetries: Number(value) }))} options={[0, 1, 3, 5, 8, 10].map(value => ({ value: String(value), label: `${value} 次` }))} /></label>
            </div>
            <div className="webhook-form-hint">推送时会携带 <code>X-Webhook-Signature</code> 签名；失败后按退避策略自动重试。</div>
            <div className="modal-actions">
              <Button type="button" variant="secondary" onClick={() => setShowForm(false)} disabled={saving}>取消</Button>
              <Button type="submit" disabled={saving}>{saving ? '保存中…' : '保存配置'}</Button>
            </div>
          </form>
        </Modal>
      )}

      {deliveryTarget && (
        <Modal title={`${deliveryTarget.name} · 投递记录`} onClose={() => setDeliveryTarget(null)} wide>
          <div className="delivery-modal-body">
            <div className="delivery-summary"><code>{deliveryTarget.url}</code><Button size="sm" variant="secondary" onClick={() => void loadDeliveries(deliveryTarget)} disabled={loadingDeliveries}><Icon name="refresh" size={13} />刷新</Button></div>
            {loadingDeliveries ? <div className="loading compact">正在加载投递记录…</div> : deliveries.length ? (
              <div className="table-scroll delivery-table-wrap">
                <table className="table-compact delivery-table">
                  <thead><tr><th>事件</th><th>状态</th><th>尝试</th><th>HTTP</th><th>时间</th><th className="col-action">操作</th></tr></thead>
                  <tbody>{deliveries.map(delivery => (
                    <tr key={delivery.id} title={delivery.lastError ?? delivery.responseBodyPreview ?? ''}>
                      <td><div className="delivery-event"><b>{delivery.eventType ? webhookEventLabels[delivery.eventType] : '--'}</b>{delivery.ticketId && <small>{delivery.ticketId.slice(0, 8)}</small>}</div></td>
                      <td><span className={`status delivery-${delivery.status.toLowerCase()}`}>{deliveryStatusText[delivery.status]}</span></td>
                      <td className="nowrap">{delivery.attemptCount}</td>
                      <td>{delivery.responseStatus ?? '--'}</td>
                      <td className="nowrap muted-cell">{formatTime(delivery.updatedAt)}</td>
                      <td className="col-action">{(delivery.status === 'FAILED' || delivery.status === 'RETRY') && <button type="button" className="table-op-btn" disabled={busyId === delivery.id} onClick={() => void retryDelivery(delivery)}><Icon name="refresh" size={13} />立即重试</button>}</td>
                    </tr>
                  ))}</tbody>
                </table>
              </div>
            ) : <Empty title="暂无投递记录">工单事件触发或点击“测试”后，记录会显示在这里。</Empty>}
          </div>
        </Modal>
      )}
    </section>
  );
}


function Login({ onLogin }: {
  onLogin: (account: Account) => void;
}) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const [challengeToken, setChallengeToken] = useState('');
  const [totpCode, setTotpCode] = useState('');

  async function submit(event: FormEvent) {
    event.preventDefault();
    setLoading(true);
    setError('');
    try {
      const result = await login(username, password);
      if ('requiresTotp' in result) { setChallengeToken(result.challengeToken); setTotpCode(''); }
      else onLogin(result);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '登录失败');
    } finally {
      setLoading(false);
    }
  }

  return (
    <main className="login-page">
      {challengeToken && (
        <Modal title="谷歌验证码验证" onClose={() => { if (!loading) { setChallengeToken(''); setTotpCode(''); setError(''); } }}>
          <form
            className="modal-form"
            onSubmit={async event => {
              event.preventDefault();
              setLoading(true);
              setError('');
              try {
                const result = await api<{ token: string; account: Account }>('/api/auth/totp', {
                  method: 'POST',
                  body: JSON.stringify({ challengeToken, code: totpCode.replace(/\D/g, '').slice(0, 6) }),
                });
                auth.save(result.token);
                onLogin(result.account);
              } catch (value) {
                setError(value instanceof Error ? value.message : '验证失败');
              } finally {
                setLoading(false);
              }
            }}
          >
            <p className="confirm-copy">当前账号已启用两步验证，请输入 Google Authenticator 中的 6 位动态验证码完成登录。</p>
            <label>
              <span><i>*</i>6 位动态验证码</span>
              <input
                aria-label="谷歌验证码"
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={6}
                value={totpCode}
                onChange={event => setTotpCode(event.target.value.replace(/\D/g, '').slice(0, 6))}
                placeholder="请输入 6 位数字验证码"
                required
                autoFocus
              />
            </label>
            {error && <p className="form-error" role="alert">{error}</p>}
            <div className="modal-actions">
              <Button type="button" variant="secondary" disabled={loading} onClick={() => { setChallengeToken(''); setTotpCode(''); setError(''); }}>取消</Button>
              <Button type="submit" disabled={loading || totpCode.length !== 6}>{loading ? '验证中…' : '验证并登录'}</Button>
            </div>
          </form>
        </Modal>
      )}
      <div className="login-shell">
        <section className="login-intro" aria-label="平台介绍">
          <div className="brand-lockup">
            <div className="brand-mark"><BrandLogo size={42} /></div>
            <div>
              <b>Blank Desk</b>
              <span>AI 与企业协同工作台</span>
            </div>
          </div>

          <h1>
            让 AI 高效执行，
            <span className="login-title-accent">关键节点由企业成员协同把关</span>
          </h1>

          <div className="login-preview-card" aria-hidden="true">
            <div className="login-preview-chrome">
              <div className="macos-traffic-lights">
                <i className="dot-close" />
                <i className="dot-min" />
                <i className="dot-max" />
              </div>
              <div className="login-preview-address">
                <Icon name="lock" size={10} />
                <span>Blank Desk · 生产发布审批</span>
              </div>
              <span className="status processing">处理中</span>
            </div>
            <div className="login-preview-stream">
              <div className="login-preview-row is-ai">
                <span className="login-preview-avatar is-ai" aria-hidden="true">
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                    <rect x="4" y="8" width="16" height="11" rx="3" />
                    <path d="M12 4v4" />
                    <circle cx="12" cy="3.5" r="1" fill="currentColor" stroke="none" />
                    <circle cx="9.5" cy="13.5" r="1.2" fill="currentColor" stroke="none" />
                    <circle cx="14.5" cy="13.5" r="1.2" fill="currentColor" stroke="none" />
                  </svg>
                </span>
                <div className="login-preview-bubble">
                  <div className="login-preview-meta">
                    <span className="role-badge compact robot">AI</span>
                    <b>运维 AI 发起审批</b>
                  </div>
                  <p>测试与备份已完成，申请将镜像更新至线上节点。</p>
                </div>
              </div>
              <div className="login-preview-row is-member">
                <Avatar small name="Alex" color="#0147EB" />
                <div className="login-preview-bubble">
                  <div className="login-preview-meta">
                    <b>成员 Alex 提交结论</b>
                    <span className="role-badge compact agent">企业成员</span>
                  </div>
                  <p>允许执行 · 已核对发布窗口与回滚预案。</p>
                </div>
              </div>
              <div className="login-preview-foot">
                <span><code>ticket.approval.completed</code> 已投递至业务系统</span>
                <em>全程可追溯</em>
              </div>
            </div>
          </div>
        </section>

        <section className="login-card">
          <div className="login-mobile-brand">
            <div className="brand-mark"><BrandLogo size={38} /></div>
            <div><b>Blank Desk</b><small>AI 与企业协同工作台</small></div>
          </div>
          <div className="login-card-head">
            <span className="login-card-chip"><Icon name="lock" size={12} />企业统一登录</span>
            <h2>登录协同工作台</h2>
            <p className="login-card-sub">使用管理员或企业成员账号进入对应工作空间</p>
          </div>
          <form onSubmit={submit}>
            <label className="login-field">
              <span>账号</span>
              <div className="input-icon-field">
                <Icon name="user" size={16} />
                <input
                  value={username}
                  onChange={e => setUsername(e.target.value)}
                  autoComplete="username"
                  placeholder="请输入登录账号"
                  aria-label="账号"
                  autoFocus
                />
              </div>
            </label>
            <label className="login-field">
              <span>密码</span>
              <div className="input-icon-field has-trailing">
                <Icon name="lock" size={16} />
                <input
                  type={showPassword ? 'text' : 'password'}
                  value={password}
                  onChange={e => setPassword(e.target.value)}
                  autoComplete="current-password"
                  placeholder="请输入登录密码"
                  aria-label="密码"
                />
                <button
                  type="button"
                  className="input-trailing-btn"
                  onClick={() => setShowPassword(value => !value)}
                  aria-label={showPassword ? '隐藏密码' : '显示密码'}
                  title={showPassword ? '隐藏密码' : '显示密码'}
                >
                  <Icon name={showPassword ? 'eyeOff' : 'eye'} size={16} />
                </button>
              </div>
            </label>
            {error && <div className="form-error" role="alert">{error}</div>}
            <Button type="submit" disabled={loading}>{loading ? '登录中…' : '登录'}</Button>
          </form>
          <p className="login-card-foot">成员账号由管理员统一分配 · 支持两步动态验证</p>
        </section>
      </div>
    </main>
  );
}

function AdminConsole({ account, onLogout, onUpdate }: { account: Account; onLogout: () => void; onUpdate: (account: Account) => void }) {
  const { toast, show } = useToast();
  const [projects, setProjects] = useState<Project[]>([]);
  const [selected, setSelected] = useState('');
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [tickets, setTickets] = useState<Ticket[]>([]);
  const [loadingData, setLoadingData] = useState(false);
  const [hasLoadedData, setHasLoadedData] = useState(false);
  const projectDataRequest = useRef(0);
  const [collapsed, setCollapsed] = useState(false);
  const [section, setSection] = useState<'overview' | 'projects' | 'accounts' | 'integration' | 'tickets' | 'webhooks' | 'settings' | 'roles' | 'memory'>('overview');
  const [permissionRoles, setPermissionRoles] = useState<PermissionRole[]>([]);
  const [roleCatalog, setRoleCatalog] = useState<PermissionDefinition[]>([]);
  const loadRoles = useCallback(async () => {
    try { const data = await api<{ roles: PermissionRole[]; permissionCatalog: PermissionDefinition[] }>('/api/roles'); setPermissionRoles(data.roles); setRoleCatalog(data.permissionCatalog); }
    catch (error) { show(error instanceof Error ? error.message : '加载角色失败'); }
  }, [show]);
  useEffect(() => { void loadRoles(); }, [loadRoles]);
  const [accountAvatar, setAccountAvatar] = useState<string | null>(null);
  const [avatarReading, setAvatarReading] = useState(false);
  const [savingAccount, setSavingAccount] = useState(false);
  const [showProjectForm, setShowProjectForm] = useState(false);
  const [editingProject, setEditingProject] = useState<Project | null>(null);
  const [showAccountForm, setShowAccountForm] = useState(false);
  useEffect(() => { if (showAccountForm) setAccountAvatar(null); }, [showAccountForm]);
  const [accountRole, setAccountRole] = useState<'AGENT' | 'ROBOT'>('AGENT');
  const [editingAccount, setEditingAccount] = useState<Account | null>(null);
  const [createdAccountResult, setCreatedAccountResult] = useState<{ account: Account; apiKey?: string } | null>(null);
  const [apiKeyAccount, setApiKeyAccount] = useState<Account | null>(null);
  const [revealedAccountApiKey, setRevealedAccountApiKey] = useState('');
  const [apiKeyUnavailable, setApiKeyUnavailable] = useState(false);
  const [onlineAgentIds, setOnlineAgentIds] = useState<Set<string>>(new Set());
  const [accessKeyProject, setAccessKeyProject] = useState<Project | null>(null);
  const [projectAccessKeys, setProjectAccessKeys] = useState<ProjectAccessKey[]>([]);
  const [revealedProjectKey, setRevealedProjectKey] = useState('');
  const [loadingProjectKeys, setLoadingProjectKeys] = useState(false);
  const [deleteAccessKey, setDeleteAccessKey] = useState<ProjectAccessKey | null>(null);
  const [deletingProjectKey, setDeletingProjectKey] = useState(false);
  const [projectToDelete, setProjectToDelete] = useState<Project | null>(null);
  const [deletingProject, setDeletingProject] = useState(false);
  const [accountToDelete, setAccountToDelete] = useState<Account | null>(null);
  const [deletingAccount, setDeletingAccount] = useState(false);
  const [detailTicket, setDetailTicket] = useState<Ticket | null>(null);
  const [accountFilters, setAccountFilters] = useState({ username: '', displayName: '', role: '', roleId: '', status: '' });
  const [ticketFilters, setTicketFilters] = useState({ status: '', keyword: '' });
  const accountRef = useRef(account);
  accountRef.current = account;
  const sessionToken = auth.token();

  const projectMap = useMemo(() => new Map(projects.map(item => [item.id, item])), [projects]);
  const selectedProject = useMemo(() => (selected && selected !== 'all' ? projectMap.get(selected) ?? null : null), [projectMap, selected]);
  const robots = useMemo(() => accounts.filter(a => a.role === 'ROBOT'), [accounts]);

  const loadProjects = useCallback(async () => {
    try {
      const data = await api<{ projects: Project[] }>('/api/projects');
      setProjects(data.projects);
      setSelected(current => current || 'all');
    } catch (error) {
      show(error instanceof Error ? error.message : '加载项目失败');
    }
  }, [show]);

  const loadProjectData = useCallback(async () => {
    if (!selected) return;
    const requestId = ++projectDataRequest.current;
    setLoadingData(true);
    try {
      if (selected === 'all') {
        const [accountGroups, ticketData] = await Promise.all([
          Promise.all(projects.map(item => api<{ accounts: Account[] }>(`/api/projects/${item.id}/accounts`))),
          api<{ tickets: Ticket[] }>('/api/admin/tickets'),
        ]);
        if (requestId !== projectDataRequest.current) return;
        setAccounts(accountGroups.flatMap(item => item.accounts));
        setTickets(ticketData.tickets);
        setHasLoadedData(true);
        return;
      }
      const [accountData, ticketData] = await Promise.all([
        api<{ accounts: Account[] }>(`/api/projects/${selected}/accounts`),
        api<{ tickets: Ticket[] }>(`/api/admin/tickets?projectId=${selected}`),
      ]);
      if (requestId !== projectDataRequest.current) return;
      setAccounts(accountData.accounts);
      setTickets(ticketData.tickets);
      setHasLoadedData(true);
    } catch (error) {
      if (requestId === projectDataRequest.current) show(error instanceof Error ? error.message : '加载数据失败');
    } finally {
      if (requestId === projectDataRequest.current) {
        setLoadingData(false);
        setHasLoadedData(true);
      }
    }
  }, [projects, selected, show]);
  const loadProjectDataRef = useRef(loadProjectData);
  loadProjectDataRef.current = loadProjectData;

  useEffect(() => { void loadProjects(); }, [loadProjects]);
  useEffect(() => { void loadProjectData(); }, [loadProjectData]);
  useEffect(() => {
    let active = true;
    void api<{ onlineAgentIds: string[] }>('/api/admin/agents/presence')
      .then(data => { if (active) setOnlineAgentIds(new Set(data.onlineAgentIds)); })
      .catch(error => show(error instanceof Error ? error.message : '加载企业成员在线状态失败'));
    const socket = io({ auth: { token: sessionToken } });
    socket.on('connect', () => {
      void loadProjectDataRef.current();
      void api<{ account: Account }>('/api/auth/me').then(result => { if (active) onUpdate(result.account); }).catch(() => {});
    });
    socket.on('account.profile.updated', (profile: AccountProfile) => {
      setAccounts(current => current.map(item => item.id === profile.id ? { ...item, ...profile } : item));
      setTickets(current => current.map(ticket => updateTicketProfile(ticket, profile)));
      if (profile.id === account.id) onUpdate({ ...accountRef.current, ...profile });
    });
    socket.on('roles.updated', () => { void loadRoles(); void loadProjectDataRef.current(); });
    socket.on('agent.presence', (event: { agentId: string; online: boolean }) => {
      setOnlineAgentIds(current => {
        const next = new Set(current);
        if (event.online) next.add(event.agentId);
        else next.delete(event.agentId);
        return next;
      });
    });
    return () => { active = false; socket.disconnect(); };
  }, [show, account.id, sessionToken]);

  const filteredAccounts = useMemo(() => accounts.filter(item => {
    const username = accountFilters.username.trim().toLowerCase();
    const displayName = accountFilters.displayName.trim().toLowerCase();
    return (!username || item.username.toLowerCase().includes(username))
      && (!displayName || item.displayName.toLowerCase().includes(displayName))
      && (!accountFilters.role || item.role === accountFilters.role)
      && (!accountFilters.roleId || item.roleId === accountFilters.roleId)
      && (!accountFilters.status || item.status === accountFilters.status);
  }), [accounts, accountFilters]);

  const filteredTickets = useMemo(() => {
    const keyword = ticketFilters.keyword.trim().toLowerCase();
    return tickets.filter(item => {
      if (ticketFilters.status && item.status !== ticketFilters.status) return false;
      if (!keyword) return true;
      return item.title.toLowerCase().includes(keyword)
        || matchesTicketId(item.id, keyword)
        || (item.robotName ?? '').toLowerCase().includes(keyword)
        || (item.assigneeName ?? '').toLowerCase().includes(keyword)
        || (item.projectName ?? '').toLowerCase().includes(keyword);
    });
  }, [tickets, ticketFilters]);

  const hasAccountFilter = Boolean(accountFilters.username.trim() || accountFilters.displayName.trim() || accountFilters.role || accountFilters.roleId || accountFilters.status);
  const hasTicketFilter = Boolean(ticketFilters.status || ticketFilters.keyword.trim());

  async function saveProject(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    try {
      const data = await api<{ project: Project }>(editingProject ? `/api/projects/${editingProject.id}` : '/api/projects', {
        method: editingProject ? 'PATCH' : 'POST',
        body: JSON.stringify({
          name: form.get('name'),
          idleTimeoutMinutes: Number(form.get('timeout') || 20),
          waitingTimeoutMinutes: Number(form.get('waitingTimeout') || 0),
          maxOpenTicketsPerAi: Number(form.get('maxOpenTickets') || 0),
          ...(editingProject ? { status: form.get('status') } : {}),
        }),
      });
      setShowProjectForm(false);
      setEditingProject(null);
      await loadProjects();
      setSelected(data.project.id);
      show(editingProject ? '项目已更新' : '项目已创建');
    } catch (error) {
      show(error instanceof Error ? error.message : '创建失败');
    }
  }

  async function confirmDeleteProject() {
    if (!projectToDelete || deletingProject) return;
    const projectId = projectToDelete.id;
    setDeletingProject(true);
    try {
      await api(`/api/projects/${projectId}`, { method: 'DELETE' });
      setProjectToDelete(null);
      if (selected === projectId) setSelected('all');
      await loadProjects();
      show('项目已删除');
    } catch (error) {
      show(error instanceof Error ? error.message : '删除项目失败');
    } finally {
      setDeletingProject(false);
    }
  }

  async function openProjectAccessKeys(project: Project) {
    setAccessKeyProject(project);
    setRevealedProjectKey('');
    setLoadingProjectKeys(true);
    try {
      const data = await api<{ accessKeys: ProjectAccessKey[] }>(`/api/projects/${project.id}/access-keys`);
      setProjectAccessKeys(data.accessKeys);
    } catch (error) {
      show(error instanceof Error ? error.message : '加载项目接入密钥失败');
    } finally {
      setLoadingProjectKeys(false);
    }
  }

  async function createProjectAccessKey(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!accessKeyProject) return;
    const form = new FormData(event.currentTarget);
    try {
      const data = await api<{ accessKey: ProjectAccessKey; apiKey: string }>(`/api/projects/${accessKeyProject.id}/access-keys`, {
        method: 'POST', body: JSON.stringify({ name: form.get('name') }),
      });
      setProjectAccessKeys(current => [data.accessKey, ...current]);
      setRevealedProjectKey(data.apiKey);
      event.currentTarget.reset();
      show('项目接入密钥已创建');
    } catch (error) {
      show(error instanceof Error ? error.message : '创建项目接入密钥失败');
    }
  }

  async function toggleProjectAccessKey(accessKey: ProjectAccessKey) {
    if (!accessKeyProject) return;
    try {
      const status = accessKey.status === 'ACTIVE' ? 'DISABLED' : 'ACTIVE';
      const data = await api<{ accessKey: ProjectAccessKey }>(`/api/projects/${accessKeyProject.id}/access-keys/${accessKey.id}`, {
        method: 'PATCH', body: JSON.stringify({ status }),
      });
      setProjectAccessKeys(current => current.map(item => item.id === data.accessKey.id ? data.accessKey : item));
      show(status === 'ACTIVE' ? '项目密钥已启用' : '项目密钥已停用');
    } catch (error) {
      show(error instanceof Error ? error.message : '操作失败');
    }
  }

  async function deleteProjectAccessKey() {
    if (!accessKeyProject || !deleteAccessKey) return;
    setDeletingProjectKey(true);
    try {
      await api(`/api/projects/${accessKeyProject.id}/access-keys/${deleteAccessKey.id}`, { method: 'DELETE' });
      setProjectAccessKeys(current => current.filter(item => item.id !== deleteAccessKey.id));
      setDeleteAccessKey(null);
      show('项目接入密钥已删除');
    } catch (error) {
      show(error instanceof Error ? error.message : '删除失败');
    } finally {
      setDeletingProjectKey(false);
    }
  }

  async function createAccount(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (avatarReading || savingAccount) return;
    const form = new FormData(event.currentTarget);
    setSavingAccount(true);
    try {
      const projectId = String(form.get('projectId') || (selected === 'all' ? projects[0]?.id ?? '' : selected));
      if (!projectId) throw new Error('请先创建项目');
      const data = await api<{ account: Account; apiKey?: string }>(`/api/projects/${projectId}/accounts`, {
        method: 'POST',
        body: JSON.stringify({
          username: form.get('username'),
          displayName: form.get('displayName'),
          description: form.get('description'),
          role: form.get('role'),
          roleId: form.get('roleId') || undefined,
          password: form.get('password') || undefined,
          avatarUrl: accountAvatar,
        }),
      });
      setCreatedAccountResult({ account: data.account, apiKey: data.apiKey });
      await loadProjectData();
      show('账号已创建');
    } catch (error) {
      show(error instanceof Error ? error.message : '创建失败');
    } finally {
      setSavingAccount(false);
    }
  }

  async function updateAccount(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editingAccount?.projectId || avatarReading || savingAccount) return;
    const form = new FormData(event.currentTarget);
    setSavingAccount(true);
    try {
      const result = await api<{ account: Account }>(`/api/projects/${editingAccount.projectId}/accounts/${editingAccount.id}`, {
        method: 'PATCH', body: JSON.stringify({
          displayName: form.get('displayName'), status: form.get('status'),
          roleId: form.get('roleId') || undefined,
          description: form.get('description'),
          avatarUrl: accountAvatar,
          password: form.get('password') || undefined,
        }),
      });
      setAccounts(current => current.map(item => item.id === result.account.id ? result.account : item));
      setEditingAccount(null);
      await loadProjectData();
      show('账号已更新');
    } catch (error) { show(error instanceof Error ? error.message : '更新失败'); }
    finally { setSavingAccount(false); }
  }

  async function confirmDeleteAccount() {
    if (!accountToDelete?.projectId || deletingAccount) return;
    const accountId = accountToDelete.id;
    setDeletingAccount(true);
    try {
      await api(`/api/projects/${accountToDelete.projectId}/accounts/${accountId}`, { method: 'DELETE' });
      setAccountToDelete(null);
      setOnlineAgentIds(current => {
        const next = new Set(current);
        next.delete(accountId);
        return next;
      });
      await loadProjectData();
      show('账号已删除');
    } catch (error) {
      show(error instanceof Error ? error.message : '删除账号失败');
    } finally {
      setDeletingAccount(false);
    }
  }

  async function viewAccountApiKey(accountItem: Account) {
    if (!accountItem.projectId) return;
    setApiKeyAccount(accountItem);
    setRevealedAccountApiKey('');
    setApiKeyUnavailable(false);
    try {
      const data = await api<{ apiKey: string }>(`/api/projects/${accountItem.projectId}/accounts/${accountItem.id}/api-key`);
      setRevealedAccountApiKey(data.apiKey);
    } catch (error) {
      if (error instanceof ApiError && error.code === 'API_KEY_NOT_RECOVERABLE') setApiKeyUnavailable(true);
      else { setApiKeyAccount(null); show(error instanceof Error ? error.message : '查看 API Key 失败'); }
    }
  }

  async function resetAccountApiKey() {
    if (!apiKeyAccount?.projectId) return;
    try {
      const data = await api<{ apiKey: string }>(`/api/projects/${apiKeyAccount.projectId}/accounts/${apiKeyAccount.id}/api-key/reset`, { method: 'POST' });
      setRevealedAccountApiKey(data.apiKey);
      setApiKeyUnavailable(false);
      show('API Key 已重置，原 Key 已失效');
    } catch (error) { show(error instanceof Error ? error.message : '重置 API Key 失败'); }
  }

  const navItems: Array<{ key: typeof section; icon: IconName; label: string }> = [
    { key: 'overview', icon: 'overview', label: '概览' },
    { key: 'tickets', icon: 'tickets', label: '工单记录' },
    { key: 'projects', icon: 'projects', label: '项目管理' },
    { key: 'accounts', icon: 'accounts', label: '账号管理' },
    { key: 'roles', icon: 'key', label: '角色设置' },
    { key: 'webhooks', icon: 'webhook', label: '推送配置' },
    { key: 'memory', icon: 'memory', label: '记忆管理' },
    { key: 'integration', icon: 'docs', label: '接入文档' },
    { key: 'settings', icon: 'settings', label: '系统设置' },
  ];

  const sectionTitleMap = {
    overview: '概览',
    projects: '项目管理',
    accounts: '账号管理',
    roles: '角色设置',
    tickets: '工单记录',
    webhooks: '推送配置',
    memory: '记忆管理',
    integration: '接入文档',
    settings: '系统设置',
  } as const;

  return (
    <div className={`admin-shell${collapsed ? ' sidebar-collapsed' : ''}`}>
      <aside className="sidebar">
        <div className="sidebar-top">
          <div className="logo">
            <span className="logo-mark"><BrandLogo size={32} /></span>
            <b className="logo-text">Blank Desk</b>
          </div>
          <button type="button" className="mobile-logout" onClick={onLogout}>
            <Icon name="logout" size={14} /><span>退出</span>
          </button>
        </div>
        <nav aria-label="后台导航">
          {navItems.map(item => (
            <button type="button" key={item.key} className={section === item.key ? 'active' : ''} aria-current={section === item.key ? 'page' : undefined} onClick={() => setSection(item.key)} title={item.label}>
              <Icon name={item.icon} size={17} />
              <span>{item.label}</span>
            </button>
          ))}
        </nav>
      </aside>

      <main className="admin-main">
        <header className="admin-header">
          <div className="header-left">
            <button type="button" className="sidebar-toggle" onClick={() => setCollapsed(v => !v)} title="切换导航栏" aria-label="切换导航栏">
              <Icon name="menu" size={18} />
            </button>
            <div className="admin-breadcrumb">
              <span>管理后台</span>
              <i>/</i>
              <b>{sectionTitleMap[section]}</b>
            </div>
          </div>
          <div className="header-right">
            <a className="workbench-link" href={selected === 'all' ? '/agent' : `/agent?projectId=${encodeURIComponent(selected)}`} target="_blank" rel="noopener noreferrer"><Icon name="tickets" size={14} />打开协同工作台</a>
            <div className="header-user">
              <Avatar name={account.displayName} url={account.avatarUrl} color={account.avatarColor} />
              <span>{account.displayName}</span>
            </div>
            <button type="button" className="header-logout" onClick={onLogout}>
              <Icon name="logout" size={15} />
              <span>退出登录</span>
            </button>
          </div>
        </header>

        <div className="admin-content">
          {section === 'overview' && (() => {
            const initialLoading = !hasLoadedData && (loadingData || !selected);
            const scopeLabel = selectedProject ? selectedProject.name : '全部项目';
            const waitingCount = tickets.filter(t => t.status === 'WAITING').length;
            const processingCount = tickets.filter(t => t.status === 'PROCESSING').length;
            const agentCount = accounts.filter(a => a.role === 'AGENT').length;
            const onlineCount = accounts.filter(a => a.role === 'AGENT' && onlineAgentIds.has(a.id)).length;
            const recentTickets = tickets.slice(0, 8);
            return (
              <div className={`overview-page${loadingData && hasLoadedData ? ' is-updating' : ''}`}>
                <div className="page-title overview-page-title">
                  <div><h1>业务概览</h1><p>查看所选项目的账号、工单与协作状态</p></div>
                  <div className="overview-toolbar">
                    {loadingData && hasLoadedData && <span className="overview-sync-note" role="status">同步中…</span>}
                    <label className="project-filter overview-project-filter">
                      <span>项目筛选</span>
                      <SelectField value={selected} onChange={setSelected} options={[{ value: 'all', label: '全部项目' }, ...projects.map(item => ({ value: item.id, label: item.name }))]} />
                    </label>
                  </div>
                </div>

                <section className="panel kpi-strip" aria-busy={loadingData}>
                  <article className="kpi-item">
                    <IsoIcon kind="waiting" />
                    <div>
                      <span>待处理工单</span>
                      <strong>{initialLoading ? '—' : waitingCount}</strong>
                      <small>等待企业成员开始处理</small>
                    </div>
                  </article>
                  <article className="kpi-item">
                    <IsoIcon kind="processing" />
                    <div>
                      <span>处理中工单</span>
                      <strong>{initialLoading ? '—' : processingCount}</strong>
                      <small>{selectedProject ? `${selectedProject.idleTimeoutMinutes} 分钟无消息结束` : '按项目超时规则结束'}</small>
                    </div>
                  </article>
                  <article className="kpi-item">
                    <IsoIcon kind="agent" />
                    <div>
                      <span>企业成员账号</span>
                      <strong>{initialLoading ? '—' : agentCount}</strong>
                      <small>{initialLoading ? '加载在线状态…' : `${onlineCount} 人在线`}</small>
                    </div>
                  </article>
                  <article className="kpi-item">
                    <IsoIcon kind="robot" />
                    <div>
                      <span>AI 账号</span>
                      <strong>{initialLoading ? '—' : robots.length}</strong>
                      <small>通过 API 发起工单</small>
                    </div>
                  </article>
                </section>

                <section className="overview-grid" aria-busy={loadingData}>
                  <div className="panel overview-tickets-card">
                    <div className="panel-head">
                      <div>
                        <h3>最新工单</h3>
                        <p>{scopeLabel} · {initialLoading ? '加载中…' : tickets.length ? `最近 ${recentTickets.length} / ${tickets.length} 单` : '暂无记录'}</p>
                      </div>
                      <button type="button" className="link" onClick={() => setSection('tickets')}>查看全部 <Icon name="arrowRight" size={13} /></button>
                    </div>
                    {initialLoading ? (
                      <div className="loading overview-table-loading" role="status">正在加载最新工单…</div>
                    ) : (
                      <TicketTable
                        tickets={recentTickets}
                        showProject={selected === 'all'}
                        compact
                        emptyDesc={selectedProject ? `「${selectedProject.name}」还没有收到 AI 协助工单。` : undefined}
                        onInspect={setDetailTicket}
                      />
                    )}
                  </div>

                  <div className="overview-side">
                    <div className="panel overview-donut-card">
                      <div className="panel-head">
                        <div><h3>工单状态分布</h3><p>{scopeLabel} · 实时状态统计</p></div>
                      </div>
                      <TicketStatusDonut tickets={tickets} loading={initialLoading} />
                    </div>
                    <div className="panel overview-efficiency-card">
                      <div className="panel-head">
                        <div><h3>工单处理效率（{EFFICIENCY_LOOKBACK_DAYS}）</h3><p>{scopeLabel} · 近 {EFFICIENCY_LOOKBACK_DAYS} 天主动结束耗时</p></div>
                      </div>
                      <TicketEfficiencyChart tickets={tickets} loading={initialLoading} />
                    </div>
                  </div>
                </section>
              </div>
            );
          })()}

          {section === 'projects' && (
            <section>
              <div className="page-title">
                <div><h1>项目管理</h1><p>项目是 AI 账号、企业成员账号与工单的数据边界（共 {projects.length} 个项目）</p></div>
              </div>
              <div className="panel">
                <div className="table-toolbar">
                  <Button variant="outlineBlue" onClick={() => { setEditingProject(null); setShowProjectForm(true); }}><Icon name="plus" size={15} /><span>新建项目</span></Button>
                  <span className="toolbar-note">不同项目的数据相互隔离；进入概览、账号管理或工单记录后，可按项目筛选。</span>
                </div>
                {projects.length ? (
                  <div className="table-scroll">
                    <table>
                      <thead><tr><th>序号</th><th>项目名称</th><th>工单规则</th><th>项目 ID</th><th>状态</th><th>创建时间</th><th className="col-action">操作</th></tr></thead>
                      <tbody>
                        {projects.map((item, idx) => (
                          <tr key={item.id}>
                            <td className="muted-cell">{idx + 1}</td>
                            <td><b className="cell-clamp-2 project-name-cell" title={item.name}>{item.name}</b></td>
                            <td className="nowrap project-rule-cell">
                              <span>处理中无消息 {item.idleTimeoutMinutes} 分钟</span>
                              <small>待处理 {item.waitingTimeoutMinutes ? `${item.waitingTimeoutMinutes} 分钟` : '不限'} · 每 AI 上限 {item.maxOpenTicketsPerAi ? `${item.maxOpenTicketsPerAi} 单` : '不限'}</small>
                            </td>
                            <td><div className="cell-copy"><code title={item.id}>{item.id}</code><CopyButton value={item.id} onCopy={show} label="复制" /></div></td>
                            <td className="nowrap"><span className={`status ${item.status === 'ACTIVE' ? 'processing' : 'closed_timeout'}`}>{item.status === 'ACTIVE' ? '正常' : '已停用'}</span></td>
                            <td className="nowrap muted-cell">{formatTime(item.createdAt)}</td>
                            <td className="col-action"><div className="table-op-group"><button type="button" className="table-op-btn" onClick={() => { setEditingProject(item); setShowProjectForm(true); }}>编辑</button><button type="button" className="table-op-btn" onClick={() => void openProjectAccessKeys(item)}><Icon name="key" size={14} /><span>接入密钥</span></button><button type="button" className="table-op-btn danger-text" onClick={() => setProjectToDelete(item)}>删除</button></div></td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <Empty title="还没有项目" action={<Button onClick={() => setShowProjectForm(true)}>+ 新建项目</Button>}>请先创建一个项目，用于隔离 AI 账号、企业成员账号与工单。</Empty>
                )}
              </div>
            </section>
          )}

          {section === 'accounts' && (
            <section>
              <div className="page-title">
                <div><h1>账号管理</h1><p>管理项目下的 AI 与企业成员账号</p></div>
              </div>
              <div className="filter-panel accounts-filter-panel">
                <label>所属项目<SelectField value={selected} onChange={setSelected} options={[{ value: 'all', label: '全部项目' }, ...projects.map(item => ({ value: item.id, label: item.name }))]} /></label>
                <label>账号<input value={accountFilters.username} onChange={e => setAccountFilters(current => ({ ...current, username: e.target.value }))} placeholder="搜索登录账号" /></label>
                <label>昵称 / 展示名称<input value={accountFilters.displayName} onChange={e => setAccountFilters(current => ({ ...current, displayName: e.target.value }))} placeholder="搜索昵称 / 展示名称" /></label>
                <label>角色类型<SelectField value={accountFilters.role} onChange={role => setAccountFilters(current => ({ ...current, role, roleId: '' }))} options={[{ value: '', label: '全部类型' }, { value: 'ROBOT', label: 'AI' }, { value: 'AGENT', label: '企业成员' }]} /></label>
                <label>角色<SelectField value={accountFilters.roleId} onChange={roleId => setAccountFilters(current => ({ ...current, roleId }))} options={[{ value: '', label: '全部角色' }, ...permissionRoles.filter(role => !accountFilters.role || role.roleType === (accountFilters.role === 'ROBOT' ? 'AI' : 'MEMBER')).map(role => ({ value: role.id, label: role.name }))]} /></label>
                <label>状态<SelectField value={accountFilters.status} onChange={status => setAccountFilters(current => ({ ...current, status }))} options={[{ value: '', label: '全部状态' }, { value: 'ACTIVE', label: '正常' }, { value: 'DISABLED', label: '已停用' }]} /></label>
                <Button type="button" variant="secondary" onClick={() => setAccountFilters({ username: '', displayName: '', role: '', roleId: '', status: '' })} disabled={!hasAccountFilter}>
                  <Icon name="refresh" size={14} /><span>重置</span>
                </Button>
              </div>
              <div className="panel">
                <div className="table-toolbar">
                  <Button variant="outlineBlue" onClick={() => { setCreatedAccountResult(null); setAccountRole('AGENT'); setShowAccountForm(true); }}><Icon name="plus" size={15} /><span>创建账号</span></Button>
                  <span className="toolbar-note">共 {filteredAccounts.length} 个账号{hasAccountFilter ? `（筛选自 ${accounts.length} 个）` : ''}</span>
                </div>
                {filteredAccounts.length ? (
                  <div className="table-scroll">
                    <table>
                      <thead><tr><th>序号</th><th>昵称 / 展示名称</th><th>账号</th>{selected === 'all' && <th>所属项目</th>}<th>角色类型</th><th>角色</th><th>在线状态</th><th>状态</th><th className="col-action">操作</th></tr></thead>
                      <tbody>
                        {filteredAccounts.map((item, idx) => (
                          <tr key={item.id}>
                            <td className="muted-cell">{idx + 1}</td>
                            <td><div className="account-name-cell"><Avatar small name={item.displayName} url={item.avatarUrl} color={item.avatarColor} /><div><b className="cell-clamp-2 sm" title={item.displayName}>{item.displayName}</b>{item.description && <small className="account-description" title={item.description}>{item.description}</small>}</div></div></td>
                            <td><code className="cell-clamp-2 sm" title={item.username}>{item.username}</code></td>
                            {selected === 'all' && <td><span className="cell-clamp-2 sm" title={projectMap.get(item.projectId ?? '')?.name ?? '--'}>{projectMap.get(item.projectId ?? '')?.name ?? '--'}</span></td>}
                            <td><span className={`role-badge ${item.role.toLowerCase()}`}>{item.role === 'ROBOT' ? 'AI' : '企业成员'}</span></td>
                            <td title={item.roleInfo?.description}>{item.roleInfo?.name ?? '—'}</td>
                            <td className="nowrap">{item.role === 'AGENT' ? <span className={`presence-badge ${onlineAgentIds.has(item.id) ? 'online' : 'offline'}`}><i />{onlineAgentIds.has(item.id) ? '在线' : '离线'}</span> : <span className="muted-cell">--</span>}</td>
                            <td className="nowrap"><span className={`status ${item.status === 'ACTIVE' ? 'processing' : 'closed_timeout'}`}>{item.status === 'ACTIVE' ? '正常' : '已停用'}</span></td>
                            <td className="col-action"><div className="table-op-group"><button type="button" className="table-op-btn" onClick={() => { setAccountAvatar(item.avatarUrl); setEditingAccount(item); }}>编辑</button>{item.role === 'ROBOT' && <button type="button" className="table-op-btn" onClick={() => void viewAccountApiKey(item)}>API Key</button>}<button type="button" className="table-op-btn danger-text" onClick={() => setAccountToDelete(item)}>删除</button></div></td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : accounts.length === 0 ? (
                  <Empty title="暂无账号" action={<Button onClick={() => setShowAccountForm(true)}>+ 创建账号</Button>}>当前项目范围内还没有 AI 或企业成员账号。</Empty>
                ) : (
                  <Empty title="没有符合筛选条件的账号" action={<Button variant="secondary" onClick={() => setAccountFilters({ username: '', displayName: '', role: '', roleId: '', status: '' })}>重置筛选</Button>}>请尝试修改搜索关键词或重置筛选条件。</Empty>
                )}
              </div>
            </section>
          )}

          {section === 'integration' && <IntegrationGuide renderCopy={(value, label) => <CopyButton value={value} onCopy={show} label={label} />} />}
          {section === 'memory' && <Suspense fallback={<div className="panel"><div className="loading" role="status">正在加载记忆管理…</div></div>}><MemoryManagement projects={projects} copy={value => <CopyButton value={value} onCopy={show} />} /></Suspense>}
          {section === 'roles' && <><div className="page-title"><div><h1>角色设置</h1><p>按角色类型配置业务权限，所有项目复用，项目数据仍独立隔离</p></div></div><RoleSettings roles={permissionRoles} catalog={roleCatalog} onReload={loadRoles} /></>}
          {section === 'settings' && (
            <section>
              <div className="page-title">
                <div><h1>系统设置</h1><p>管理管理员资料与安全验证、记忆模型和文件传输设置</p></div>
              </div>
              <div className="panel settings-panel">
                <AccountSettings key={account.id} account={account} onUpdate={onUpdate} />
                <Suspense fallback={<section className="settings-card memory-model-settings"><div className="loading compact" role="status">正在加载记忆模型设置…</div></section>}><MemorySettings /></Suspense>
                <FileSettings />
              </div>
            </section>
          )}

          {section === 'webhooks' && (
            <WebhookConfigSection projects={projects} selected={selected} onSelectProject={setSelected} show={show} />
          )}

          {section === 'tickets' && (
            <section>
              <div className="page-title">
                <div><h1>工单记录</h1><p>查看并筛选项目内的全部 AI 求助</p></div>
              </div>
              <div className="filter-panel tickets-filter-panel">
                <label>所属项目<SelectField value={selected} onChange={setSelected} options={[{ value: 'all', label: '全部项目' }, ...projects.map(item => ({ value: item.id, label: item.name }))]} /></label>
                <label>工单状态<SelectField value={ticketFilters.status} onChange={status => setTicketFilters(current => ({ ...current, status }))} options={[{ value: '', label: '全部状态' }, { value: 'WAITING', label: '待处理' }, { value: 'PROCESSING', label: '处理中' }, { value: 'CLOSED_MANUAL', label: '已主动结束' }, { value: 'CLOSED_TIMEOUT', label: '已超时结束' }]} /></label>
                <label>关键词<input value={ticketFilters.keyword} onChange={e => setTicketFilters(current => ({ ...current, keyword: e.target.value }))} placeholder="搜索工单标题、ID、AI 或企业成员" /></label>
                <div className="filter-actions-group">
                  <Button type="button" variant="secondary" onClick={() => setTicketFilters({ status: '', keyword: '' })} disabled={!hasTicketFilter}>
                    <Icon name="refresh" size={14} /><span>重置</span>
                  </Button>
                  <Button type="button" onClick={() => void loadProjectData()} disabled={loadingData}>
                    <Icon name="search" size={14} /><span>{loadingData ? '刷新中' : '刷新'}</span>
                  </Button>
                </div>
              </div>
              <div className="panel">
                <div className="table-toolbar">
                  <span className="toolbar-title">工单列表</span>
                  <span className="toolbar-note">共 {filteredTickets.length} 条工单{hasTicketFilter ? `（筛选自 ${tickets.length} 条）` : ''}</span>
                </div>
                {!hasLoadedData && (loadingData || !selected) ? (
                  <div className="loading" role="status">正在加载工单记录…</div>
                ) : (
                  <TicketTable tickets={filteredTickets} showProject={selected === 'all'} isFiltered={hasTicketFilter} onResetFilter={() => setTicketFilters({ status: '', keyword: '' })} onInspect={setDetailTicket} />
                )}
              </div>
            </section>
          )}
        </div>
      </main>

      {showProjectForm && (
        <Modal title={editingProject ? '编辑项目' : '创建项目'} onClose={() => { setShowProjectForm(false); setEditingProject(null); }}>
          <form onSubmit={saveProject} className="modal-form horizontal-form">
            <label><span><i>*</i>项目名称</span><input name="name" defaultValue={editingProject?.name ?? ''} placeholder="例如：智能运维平台" required /></label>
            <div className="horizontal-form-row">
              <span><i>*</i>处理中无消息超时</span>
              <div className="input-with-unit"><input name="timeout" type="number" defaultValue={editingProject?.idleTimeoutMinutes ?? 20} min="1" max="1440" required /><span>分钟</span></div>
            </div>
            <div className="horizontal-form-row">
              <span>待处理超时</span>
              <div className="input-with-unit"><input name="waitingTimeout" type="number" defaultValue={editingProject?.waitingTimeoutMinutes ?? 0} min="0" max="43200" required /><span>分钟</span></div>
            </div>
            <div className="horizontal-form-row">
              <span>每 AI 未结束上限</span>
              <div className="input-with-unit"><input name="maxOpenTickets" type="number" defaultValue={editingProject?.maxOpenTicketsPerAi ?? 0} min="0" max="10000" required /><span>单</span></div>
            </div>
            <p className="form-hint">「每 AI 未结束上限」统计单个 AI 的待处理与处理中工单合计；待处理超时与未结束上限设为 0 表示不限制，仅对后续新建或重入待处理的工单生效。</p>
            {editingProject && <label><span>项目状态</span><SelectField name="status" defaultValue={editingProject.status} options={[{ value: 'ACTIVE', label: '正常' }, { value: 'DISABLED', label: '已停用' }]} /></label>}
            <div className="modal-actions">
              <Button type="button" variant="secondary" onClick={() => { setShowProjectForm(false); setEditingProject(null); }}>取消</Button>
              <Button type="submit">{editingProject ? '保存修改' : '确认创建'}</Button>
            </div>
          </form>
        </Modal>
      )}

      {accessKeyProject && (
        <Modal title={`${accessKeyProject.name} · 项目接入密钥`} onClose={() => setAccessKeyProject(null)} wide>
          <div className="project-key-modal">
            <p className="project-key-intro">外部系统使用项目密钥调用开放 API，可分别管理本项目的企业成员 / AI 账号和推送配置。不要把密钥放在浏览器或模型提示词中。</p>
            {revealedProjectKey && (
              <div className="api-key-banner compact-banner">
                <div className="banner-title"><div className="banner-icon"><Icon name="key" size={16} /></div><div><b>请立即保存项目密钥</b><span>它只会显示这一次</span></div></div>
                <code>{revealedProjectKey}</code>
                <CopyButton value={revealedProjectKey} onCopy={show} label="复制密钥" />
              </div>
            )}
            <form className="project-key-create" onSubmit={createProjectAccessKey}>
              <label>密钥名称<input name="name" placeholder="例如：客户项目后端" required maxLength={60} /></label>
              <Button type="submit"><Icon name="plus" size={14} />创建密钥</Button>
            </form>
            {loadingProjectKeys ? <div className="loading compact">正在加载密钥…</div> : projectAccessKeys.length ? (
              <div className="table-scroll project-key-table"><table className="table-compact"><thead><tr><th>名称</th><th>密钥前缀</th><th>最近使用</th><th>状态</th><th className="col-action">操作</th></tr></thead><tbody>
                {projectAccessKeys.map(item => <tr key={item.id}><td><b className="cell-clamp-2 sm" title={item.name}>{item.name}</b></td><td><code>{item.keyPrefix}…</code></td><td className="nowrap muted-cell">{formatTime(item.lastUsedAt)}</td><td><span className={`status ${item.status === 'ACTIVE' ? 'processing' : 'closed_timeout'}`}>{item.status === 'ACTIVE' ? '已启用' : '已停用'}</span></td><td className="col-action"><div className="webhook-actions"><button type="button" className="table-op-btn" onClick={() => void toggleProjectAccessKey(item)}>{item.status === 'ACTIVE' ? '停用' : '启用'}</button><button type="button" className="table-op-btn danger-text" onClick={() => setDeleteAccessKey(item)}>删除</button></div></td></tr>)}
              </tbody></table></div>
            ) : <div className="project-key-empty">暂无项目接入密钥</div>}
          </div>
        </Modal>
      )}

      {projectToDelete && (
        <Modal title="删除项目" onClose={() => !deletingProject && setProjectToDelete(null)}>
          <div className="modal-form">
            <div className="confirm-dialog-body">
              <DangerOrbitBadge />
              <div><strong>确定删除“{projectToDelete.name}”？</strong><p className="confirm-copy">仅项目下没有任何 AI 和企业成员账号时可以删除。删除后，该项目的工单记录、推送配置和接入密钥也会一并清理，此操作无法恢复。</p></div>
            </div>
            <div className="modal-actions"><Button type="button" variant="secondary" onClick={() => setProjectToDelete(null)} disabled={deletingProject}>取消</Button><Button type="button" variant="danger" onClick={() => void confirmDeleteProject()} disabled={deletingProject}>{deletingProject ? '删除中…' : '确认删除'}</Button></div>
          </div>
        </Modal>
      )}

      {accountToDelete && (
        <Modal title="删除账号" onClose={() => !deletingAccount && setAccountToDelete(null)}>
          <div className="modal-form">
            <div className="confirm-dialog-body">
              <DangerOrbitBadge />
              <div><strong>确定删除“{accountToDelete.displayName}”？</strong><p className="confirm-copy">删除后，该{accountToDelete.role === 'ROBOT' ? ' AI ' : '企业成员'}账号将立即无法{accountToDelete.role === 'ROBOT' ? '使用 API Key 调用接口' : '登录协同工作台'}。历史工单中的昵称和对话仍会保留，此操作无法恢复。</p></div>
            </div>
            <div className="modal-actions"><Button type="button" variant="secondary" onClick={() => setAccountToDelete(null)} disabled={deletingAccount}>取消</Button><Button type="button" variant="danger" onClick={() => void confirmDeleteAccount()} disabled={deletingAccount}>{deletingAccount ? '删除中…' : '确认删除'}</Button></div>
          </div>
        </Modal>
      )}

      {deleteAccessKey && (
        <Modal title="删除项目接入密钥" onClose={() => !deletingProjectKey && setDeleteAccessKey(null)}>
          <div className="modal-form">
            <div className="confirm-dialog-body">
              <DangerOrbitBadge />
              <div><strong>确定删除“{deleteAccessKey.name}”？</strong><p className="confirm-copy">删除后，使用该密钥的外部项目将立即无法调用账号和推送配置接口，此操作无法恢复。</p></div>
            </div>
            <div className="modal-actions"><Button type="button" variant="secondary" onClick={() => setDeleteAccessKey(null)} disabled={deletingProjectKey}>取消</Button><Button type="button" variant="danger" onClick={() => void deleteProjectAccessKey()} disabled={deletingProjectKey}>{deletingProjectKey ? '删除中…' : '确认删除'}</Button></div>
          </div>
        </Modal>
      )}

      {showAccountForm && (
        <Modal title="创建项目账号" onClose={() => { setShowAccountForm(false); setCreatedAccountResult(null); }}>
          {createdAccountResult ? (
            <div className="modal-form account-created-result">
              <div className="success-summary"><span>✓</span><div><strong>{createdAccountResult.account.displayName} 已创建</strong><p>{createdAccountResult.account.role === 'ROBOT' ? 'AI 账号可立即使用下方 API Key 调用工单接口。' : '企业成员可前往协同工作台登录。'}</p></div></div>
              {createdAccountResult.apiKey && <div className="api-key-result"><span>API Key（后续可在账号列表重复查看）</span><code>{createdAccountResult.apiKey}</code><CopyButton value={createdAccountResult.apiKey} onCopy={show} label="复制 API Key" /></div>}
              <div className="modal-actions"><Button type="button" onClick={() => { setShowAccountForm(false); setCreatedAccountResult(null); }}>完成</Button></div>
            </div>
          ) : (
          <form onSubmit={createAccount} className="modal-form horizontal-form">
            <label><span><i>*</i>所属项目</span><SelectField name="projectId" defaultValue={selected === 'all' ? projects[0]?.id : selected} options={projects.map(item => ({ value: item.id, label: item.name }))} /></label>
            <div className="horizontal-form-row"><span><i>*</i>角色类型</span><div className="role-switch"><button type="button" className={accountRole === 'AGENT' ? 'active' : ''} onClick={() => setAccountRole('AGENT')}>企业成员账号</button><button type="button" className={accountRole === 'ROBOT' ? 'active' : ''} onClick={() => setAccountRole('ROBOT')}>AI 账号</button></div><input type="hidden" name="role" value={accountRole} /></div>
            <RoleField roles={permissionRoles} roleType={accountRole === 'ROBOT' ? 'AI' : 'MEMBER'} />
            <div className="horizontal-form-row"><span>头像</span><AvatarInput value={accountAvatar} onChange={setAccountAvatar} onReadingChange={setAvatarReading} name={accountRole === 'ROBOT' ? 'AI' : '成员'} /></div>
            <label><span><i>*</i>昵称 / 展示名称</span><input name="displayName" placeholder={accountRole === 'AGENT' ? '成员小陈' : '运维 AI'} required /></label>
            <label><span>说明（非必填）</span><textarea name="description" maxLength={1000} rows={3} placeholder="账号的职责、擅长事项或适用场景" /></label>
            <label><span><i>*</i>账号</span><input name="username" placeholder={accountRole === 'AGENT' ? 'member-chen' : 'deploy-bot'} required /></label>
            {accountRole === 'AGENT' && <label><span><i>*</i>登录密码</span><input name="password" type="password" minLength={6} placeholder="企业成员登录密码，至少 6 位" required /></label>}
            <div className="modal-actions">
              <Button type="button" variant="secondary" onClick={() => setShowAccountForm(false)}>取消</Button>
              <Button type="submit" disabled={!projects.length || avatarReading || savingAccount}>{avatarReading ? '读取头像中…' : savingAccount ? '创建中…' : '确认创建'}</Button>
            </div>
          </form>
          )}
        </Modal>
      )}

      {editingAccount && (
        <Modal title="编辑账号" onClose={() => setEditingAccount(null)}>
          <form onSubmit={updateAccount} className="modal-form horizontal-form">
            <label><span>角色类型</span><div className="readonly-value">{editingAccount.role === 'ROBOT' ? 'AI' : '企业成员'}</div></label>
            <RoleField roles={permissionRoles} roleType={editingAccount.role === 'ROBOT' ? 'AI' : 'MEMBER'} defaultValue={editingAccount.roleId} />
            <div className="horizontal-form-row"><span>头像</span><AvatarInput value={accountAvatar} onChange={setAccountAvatar} onReadingChange={setAvatarReading} name={editingAccount.displayName} color={editingAccount.avatarColor} /></div>
            <label><span><i>*</i>昵称 / 展示名称</span><input name="displayName" defaultValue={editingAccount.displayName} required /></label>
            <label><span>说明（非必填）</span><textarea name="description" defaultValue={editingAccount.description} maxLength={1000} rows={3} /></label>
            <label><span>账号</span><div className="readonly-value account-readonly"><code>{editingAccount.username}</code><small>创建后不可修改</small></div></label>
            <label><span>状态</span><SelectField name="status" defaultValue={editingAccount.status} options={[{ value: 'ACTIVE', label: '正常' }, { value: 'DISABLED', label: '已停用' }]} /></label>
            {editingAccount.role === 'AGENT' && <label><span>重置密码</span><input name="password" type="password" minLength={6} placeholder="留空表示不修改" /></label>}
            <div className="modal-actions"><Button type="button" variant="secondary" disabled={savingAccount} onClick={() => setEditingAccount(null)}>取消</Button><Button type="submit" disabled={avatarReading || savingAccount}>{avatarReading ? '读取头像中…' : savingAccount ? '保存中…' : '保存修改'}</Button></div>
          </form>
        </Modal>
      )}

      {apiKeyAccount && (
        <Modal title={`${apiKeyAccount.displayName} · API Key`} onClose={() => setApiKeyAccount(null)}>
          <div className="modal-form">
            {apiKeyUnavailable ? <div className="key-unavailable"><strong>原 API Key 无法恢复</strong><p>该账号创建于可重复查看功能上线前。重置后原 Key 会立即失效，请同步更新 AI 系统的配置。</p></div> : <div className="api-key-result"><span>API Key</span><code>{revealedAccountApiKey || '正在解密…'}</code>{revealedAccountApiKey && <CopyButton value={revealedAccountApiKey} onCopy={show} label="复制 API Key" />}</div>}
            <div className="modal-actions"><Button type="button" variant="secondary" onClick={() => setApiKeyAccount(null)}>关闭</Button>{apiKeyUnavailable && <Button type="button" variant="danger" onClick={() => void resetAccountApiKey()}>重置 API Key</Button>}</div>
          </div>
        </Modal>
      )}

      {detailTicket && <TicketDetailModal ticket={detailTicket} onClose={() => setDetailTicket(null)} />}
      {toast && <div className="toast" role="status">{toast}</div>}
    </div>
  );
}

function TicketTable({
  tickets,
  showProject = false,
  compact = false,
  isFiltered = false,
  emptyDesc,
  onResetFilter,
  onInspect,
}: {
  tickets: Ticket[];
  showProject?: boolean;
  compact?: boolean;
  isFiltered?: boolean;
  emptyDesc?: string;
  onResetFilter?: () => void;
  onInspect?: (ticket: Ticket) => void;
}) {
  if (!tickets.length) {
    return isFiltered && onResetFilter
      ? <Empty title="没有符合筛选条件的工单" action={<Button variant="secondary" onClick={onResetFilter}>重置筛选</Button>}>请尝试切换项目、工单状态或清空搜索关键词。</Empty>
      : <Empty title="还没有工单">{emptyDesc ?? '当 AI 发起人工协助请求后，工单将显示在这里。'}</Empty>;
  }
  const inlineProject = compact && showProject;
  const columnProject = !compact && showProject;
  return (
    <div className="table-scroll">
      <table className={compact ? 'table-compact' : ''}>
        <thead>
          <tr>
            {!compact && <th>序号</th>}
            <th>工单</th>
            {columnProject && <th>所属项目</th>}
            <th>AI</th>
            <th>状态</th>
            <th>企业成员</th>
            <th>创建时间</th>
            {onInspect && <th className="col-action">操作</th>}
          </tr>
        </thead>
        <tbody>
          {tickets.map((ticket, idx) => (
            <tr key={ticket.id}>
              {!compact && <td className="muted-cell">{idx + 1}</td>}
              <td>
                <div className="ticket-title-cell">
                  <b title={ticket.title}>{ticket.title}</b>
                  <small title={`${ticket.id.slice(0, 8)}${inlineProject && ticket.projectName ? ` · ${ticket.projectName}` : ''}`}>{ticket.id.slice(0, 8)}{inlineProject && ticket.projectName ? ` · ${ticket.projectName}` : ''}</small>
                </div>
              </td>
              {columnProject && <td><span className="cell-clamp-2 sm" title={ticket.projectName ?? '--'}>{ticket.projectName ?? '--'}</span></td>}
              <td>{ticket.robotName ? <span className="cell-clamp-2 sm" title={ticket.robotName}>{ticket.robotName}</span> : <span className="muted-cell">--</span>}</td>
              <td className={compact ? 'ticket-status-cell' : 'nowrap'}><div className="ticket-status-badges"><StatusBadge ticket={ticket} /><TicketAssignmentBadge ticket={ticket} />{ticket.type === 'APPROVAL' && <span className="approval-type">审批</span>}</div></td>
              <td>{ticket.assigneeName ? <span className="cell-clamp-2 sm" title={ticket.assigneeName}>{ticket.assigneeName}</span> : <span className="muted-cell">--</span>}</td>
              <td className="nowrap muted-cell">{formatTime(ticket.createdAt)}</td>
              {onInspect && (
                <td className="col-action">
                  <button type="button" className="table-op-btn" onClick={() => onInspect(ticket)}>
                    <Icon name="eye" size={14} /><span>查看对话</span>
                  </button>
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function TicketDetailModal({ ticket, onClose }: { ticket: Ticket; onClose: () => void }) {
  const [detail, setDetail] = useState<Ticket>(ticket);
  const [messages, setMessages] = useState<Message[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError('');
    api<{ ticket: Ticket; messages: Message[] }>(`/api/tickets/${ticket.id}`)
      .then(data => {
        if (!active) return;
        setDetail(prev => ({ ...prev, ...data.ticket }));
        setMessages(data.messages);
      })
      .catch(err => {
        if (!active) return;
        setError(err instanceof Error ? err.message : '加载工单详情失败');
      })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [ticket.id]);

  return (
    <Modal title={`工单详情 · ${ticket.id.slice(0, 8)}`} onClose={onClose} wide>
      <div className="ticket-detail-body">
        <div className="ticket-detail-summary">
          <div className="ticket-detail-head">
            <h4>{detail.title}</h4>
            <StatusBadge ticket={detail} />
            <TicketAssignmentBadge ticket={detail} />
          </div>
          <div className="ticket-detail-meta">
            {detail.projectName && <span>项目：{detail.projectName}</span>}
            <span>AI：{detail.robotName ?? '--'}</span>
            <span>处理账号：{detail.assigneeName ?? '未分配'}</span>
            <span>创建：{formatTime(detail.createdAt)}</span>
            {detail.closedAt && <span>结束：{formatTime(detail.closedAt)}</span>}
          </div>
          {detail.closeReason && <div className="closed-banner compact">{detail.closeReason}</div>}
        </div>
        <div className="ticket-detail-messages">
          {loading ? (
            <div className="loading compact">正在加载对话记录…</div>
          ) : error ? (
            <div className="form-error">{error}</div>
          ) : !messages.length ? (
            <Empty title="暂无消息记录">该工单尚未产生对话内容。</Empty>
          ) : (
            messages.map(msg => (
              <div className={`detail-msg ${msg.senderType.toLowerCase()}`} key={msg.id}>
                <div className="detail-msg-head">
                  <b>{msg.senderName}</b>
                  <span className="detail-msg-role">{msg.senderType === 'ROBOT' ? 'AI' : msg.senderType === 'AGENT' ? '企业成员' : '系统'}</span>
                  <time>{formatTime(msg.createdAt)}</time>
                </div>
                {msg.content && <div className="detail-msg-content">{msg.content}</div>}
                <MessageAttachments files={msg.attachments} canDownload onError={setError} />
              </div>
            ))
          )}
        </div>
        <div className="modal-actions"><Button type="button" variant="secondary" onClick={onClose}>关闭</Button></div>
      </div>
    </Modal>
  );
}

function Modal({ title, onClose, children, wide = false, className }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean; className?: string }) {
  return (
    <div className="modal-backdrop" onMouseDown={e => e.target === e.currentTarget && onClose()}>
      <div className={`modal${wide ? ' modal-wide' : ''}${className ? ` ${className}` : ''}`} role="dialog" aria-modal="true" aria-label={title}>
        <div className="modal-head">
          <h3>{title}</h3>
          <button type="button" onClick={onClose} aria-label="关闭弹窗"><Icon name="close" size={18} /></button>
        </div>
        {children}
      </div>
    </div>
  );
}

type AgentScope = 'all' | 'waiting' | 'processing' | 'closed';

function parseTicketCloseInfo(ticket: Ticket | null) {
  if (!ticket || !ticket.status.startsWith('CLOSED')) return null;
  const reason = (ticket.closeReason ?? '').trim();
  if (reason.startsWith('AI 主动结束：')) {
    return {
      actor: 'AI' as const,
      label: 'AI 已主动结束工单',
      detail: reason.slice('AI 主动结束：'.length).trim() || 'AI 未提供额外说明',
    };
  }
  if (ticket.status === 'CLOSED_TIMEOUT') {
    return {
      actor: 'TIMEOUT' as const,
      label: '已超时结束',
      detail: reason || '长时间无新消息，系统自动结束',
    };
  }
  return {
    actor: 'AGENT' as const,
    label: '已主动结束',
    detail: reason || '企业成员已主动结束工单',
  };
}

function AgentApp({ account, onLogout, onUpdate }: { account: Account; onLogout: () => void; onUpdate: (account: Account) => void }) {
  const [newTicketOpen, setNewTicketOpen] = useState(false);
  const isAdmin = account.role === 'ADMIN';
  const permissionStamp = JSON.stringify(account.permissions ?? []);
  const canViewWork = hasPermission(account, 'public.read') || hasPermission(account, 'ticket.read');
  const [projects, setProjects] = useState<Project[]>([]);
  const [projectId, setProjectId] = useState(() => isAdmin ? new URLSearchParams(window.location.search).get('projectId') || 'all' : account.projectId!);
  const [accountMenu, setAccountMenu] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const accountMenuRef = useRef<HTMLDivElement | null>(null);
  const { toast, show } = useToast();
  const [scope, setScope] = useState<AgentScope>('waiting');
  const [tickets, setTickets] = useState<Ticket[]>([]);
  const [activeTicket, setActiveTicket] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [keyword, setKeyword] = useState('');
  const [statusFilter, setStatusFilter] = useState<'' | Ticket['status']>('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [pagination, setPagination] = useState<TicketPage['pagination']>({ page: 1, pageSize: 10, total: 0, totalPages: 1 });
  const [searchKeyword, setSearchKeyword] = useState('');
  const ticketListRef = useRef<HTMLDivElement>(null);
  const loadRequestRef = useRef(0);
  const loadRef = useRef<((silent?: boolean) => Promise<void>) | null>(null);
  const queryRef = useRef({ scope, page, projectId });
  queryRef.current = { scope, page, projectId };
  const [socket, setSocket] = useState<Socket | null>(null);
  const sessionToken = auth.token();
  const accountRef = useRef(account);
  accountRef.current = account;

  const load = useCallback(async (silent = false) => {
    const requestId = ++loadRequestRef.current;
    if (!silent) setLoading(true);
    try {
      const query = new URLSearchParams({ scope, page: String(page), pageSize: String(pageSize), keyword: searchKeyword });
      if (isAdmin && projectId !== 'all') query.set('projectId', projectId);
      if (scope === 'closed' && statusFilter) query.set('status', statusFilter);
      const data = await api<TicketPage>(`/api/tickets?${query}`);
      if (requestId !== loadRequestRef.current) return;
      setTickets(data.tickets);
      setPagination(data.pagination);
      if (data.pagination.page !== page) setPage(data.pagination.page);
    } catch (error) {
      if (!silent && requestId === loadRequestRef.current) show(error instanceof Error ? error.message : '加载失败');
    } finally {
      if (requestId === loadRequestRef.current) setLoading(false);
    }
  }, [scope, page, pageSize, searchKeyword, statusFilter, isAdmin, projectId, show, permissionStamp]);
  loadRef.current = load;

  useEffect(() => {
    if (!isAdmin) return;
    let active = true;
    void api<{ projects: Project[] }>('/api/projects').then(data => { if (active) setProjects(data.projects); })
      .catch(error => { if (active) show(error instanceof Error ? error.message : '加载项目失败'); });
    return () => { active = false; };
  }, [isAdmin, show]);

  useEffect(() => {
    if (keyword.trim() === searchKeyword) return;
    const timer = window.setTimeout(() => { setSearchKeyword(keyword.trim()); setPage(1); }, 300);
    return () => window.clearTimeout(timer);
  }, [keyword, searchKeyword]);
  useEffect(() => { ticketListRef.current?.scrollTo({ top: 0 }); }, [page, pageSize, scope, searchKeyword, statusFilter]);
  useEffect(() => () => { loadRequestRef.current++; }, []);

  useEffect(() => {
    if (!accountMenu) return;
    const onPointerDown = (event: MouseEvent) => {
      if (accountMenuRef.current && !accountMenuRef.current.contains(event.target as Node)) setAccountMenu(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setAccountMenu(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [accountMenu]);

  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    const connection = io({ auth: { token: sessionToken } });
    let active = true;
    setSocket(connection);
    const refresh = () => void loadRef.current?.(true);
    const refreshInbox = () => {
      const query = queryRef.current;
      if ((query.scope === 'all' || query.scope === 'waiting') && query.page > 1) setPage(1);
      else refresh();
    };
    const onIncoming = (ticket: Ticket) => {
      const inProject = isAdmin ? queryRef.current.projectId === 'all' || ticket.projectId === queryRef.current.projectId : ticket.projectId === account.projectId;
      const visibleWaiting = ticket.status === 'WAITING' && inProject
        && (!ticket.assigneeId || ticket.assigneeId === account.id);
      if (visibleWaiting) refreshInbox();
      else refresh();
    };
    connection.on('connect', () => {
      refreshInbox();
      void api<{ account: Account }>('/api/auth/me').then(result => { if (active) onUpdate(result.account); }).catch(() => {});
    });
    connection.on('ticket.created', onIncoming);
    connection.on('ticket.updated', onIncoming);
    connection.on('ticket.accepted', refresh);
    connection.on('ticket.closed', refresh);
    connection.on('message.created', refresh);
    connection.on('account.permissions.updated', (event: { account: Account }) => {
      if (!active) return;
      loadRequestRef.current++;
      setTickets([]); setPagination({ page: 1, pageSize, total: 0, totalPages: 1 });
      setActiveTicket(null); setNewTicketOpen(false); setPage(1); setScope('waiting');
      onUpdate(event.account);
    });
    connection.on('account.profile.updated', (profile: AccountProfile) => {
      setTickets(current => current.map(ticket => updateTicketProfile(ticket, profile)));
      if (profile.id === account.id) onUpdate({ ...accountRef.current, ...profile });
    });
    // Reconcile missed events after returning to the page, and changes made outside the API.
    const refreshVisible = () => { if (document.visibilityState === 'visible') refresh(); };
    window.addEventListener('focus', refreshVisible);
    document.addEventListener('visibilitychange', refreshVisible);
    const timer = window.setInterval(refreshVisible, 15000);
    return () => {
      active = false;
      window.removeEventListener('focus', refreshVisible);
      document.removeEventListener('visibilitychange', refreshVisible);
      window.clearInterval(timer);
      connection.disconnect();
    };
  }, [account.id, account.projectId, isAdmin, sessionToken]);

  async function accept(ticket: Ticket) {
    try {
      await api(`/api/tickets/${ticket.id}/accept`, { method: 'POST' });
      setPage(1);
      if (scope === 'all') void load();
      else setScope('processing');
      setActiveTicket(ticket.id);
      show('已开始处理');
    } catch (error) {
      if (error instanceof ApiError && error.code === 'TICKET_ALREADY_ACCEPTED') void load();
      show(error instanceof Error ? error.message : '开始处理失败');
    }
  }

  const titles: Record<AgentScope, [string, string]> = {
    all: ['全部工单', '包含待处理及你负责的处理中、已结束工单'],
    waiting: ['待处理工单', '可先点击工单预览完整内容，再开始处理'],
    processing: ['处理中', '正在与 AI 对话协作，无消息时按项目设置自动结束'],
    closed: ['已结束', '历史协助记录（含 AI 解决说明与结束原因）'],
  };
  const hasFilter = Boolean(keyword.trim() || (scope === 'closed' && statusFilter));
  const tabs: Array<[AgentScope, string]> = [
    ['all', '全部'],
    ['waiting', '待处理'],
    ['processing', '处理中'],
    ['closed', '已结束'],
  ];

  return (
    <div className="agent-shell">
      <header className="agent-top">
        <div className="logo">
          <span className="logo-mark"><BrandLogo size={32} /></span>
          <div><b className="logo-text">Blank Desk</b><small className="logo-sub">协同工作台</small></div>
        </div>
        <div className="header-right">
          {isAdmin && <a className="workbench-link" href="/admin">管理后台</a>}
          {hasPermission(account, 'ticket.create') && <Button type="button" variant="outlineBlue" size="sm" onClick={() => setNewTicketOpen(true)}><Icon name="plus" size={14} />发起工单</Button>}
          <span className="agent-online"><i />在线</span>
          <div className="account-menu-wrap" ref={accountMenuRef}>
            <button
              className={`header-user account-menu-trigger${accountMenu ? ' open' : ''}`}
              type="button"
              aria-haspopup="menu"
              aria-expanded={accountMenu}
              onClick={() => setAccountMenu(value => !value)}
            >
              <Avatar name={account.displayName} url={account.avatarUrl} color={account.avatarColor} small />
              <span className="account-menu-name">{account.displayName}</span>
              <Icon name="chevronDown" size={14} className="account-menu-chevron" />
            </button>
            {accountMenu && (
              <div className="account-menu" role="menu">
                <div className="account-menu-head">
                  <b>{account.displayName}</b>
                </div>
                <button type="button" role="menuitem" onClick={() => { setSettingsOpen(true); setAccountMenu(false); }}>
                  <Icon name="user" size={14} /><span>账号设置</span>
                </button>
                <button type="button" role="menuitem" className="danger-item" onClick={() => { setAccountMenu(false); onLogout(); }}>
                  <Icon name="logout" size={14} /><span>退出登录</span>
                </button>
              </div>
            )}
          </div>
          <button type="button" className="header-logout desktop-only-logout" onClick={onLogout}>
            <Icon name="logout" size={15} />
            <span>退出</span>
          </button>
        </div>
      </header>
      {newTicketOpen && hasPermission(account, 'ticket.create') && <Modal title="向 AI 发起工单" onClose={() => setNewTicketOpen(false)} wide className="collaboration-modal"><NewCollaborationTicket account={account} projects={projects} initialProjectId={projectId} onClose={() => setNewTicketOpen(false)} onCreated={ticket => { setNewTicketOpen(false); setProjectId(isAdmin ? ticket.projectId : projectId); setScope('processing'); setPage(1); setActiveTicket(ticket.id); void load(); show('对话工单已发起'); }} /></Modal>}
      {settingsOpen && (
        <Modal title="账号设置" onClose={() => setSettingsOpen(false)} wide>
          <AccountSettings key={account.id} account={account} onUpdate={onUpdate} />
        </Modal>
      )}
      <main className={`agent-workspace${canViewWork ? '' : ' no-ticket-access'}`}>
        {canViewWork && <aside className={`agent-ticket-panel${isAdmin ? ' with-project-filter' : ''}`}>
          {isAdmin && <label className="agent-project-filter">所属项目<SelectField value={projectId} onChange={value => { setProjectId(value); setPage(1); setActiveTicket(null); }} options={[{ value: 'all', label: '全部项目' }, ...projects.map(project => ({ value: project.id, label: project.name }))]} /></label>}
          <div className="agent-title">
            <div><span className="agent-title-eyebrow">INBOX</span><h1>{titles[scope][0]}</h1><p>{titles[scope][1]}</p></div>
            <button type="button" className="icon-refresh" onClick={() => void load()} title="刷新工单" aria-label="刷新工单">
              <Icon name="refresh" size={15} className={loading ? 'spin-icon' : ''} />
            </button>
          </div>
          <nav className="agent-tabs" aria-label="工单状态切换">
            {tabs.filter(([key]) => key === 'closed' ? hasPermission(account, 'history.read') : key === 'processing' ? hasPermission(account, 'ticket.read') : true).map(([key, label]) => (
              <button type="button" key={key} className={scope === key ? 'active' : ''} onClick={() => { setScope(key); setPage(1); setStatusFilter(''); setActiveTicket(null); }}>
                <span>{label}</span>{scope === key && <em>{pagination.total}</em>}
              </button>
            ))}
          </nav>
          <div className="agent-toolbar">
            <div className="search-input-wrap">
              <Icon name="search" size={14} className="search-icon" />
              <input className="agent-search" value={keyword} maxLength={200} onChange={e => setKeyword(e.target.value)} placeholder="搜索全部工单、AI 或摘要…" />
              {keyword && <button type="button" className="search-clear" onClick={() => setKeyword('')} aria-label="清空搜索"><Icon name="close" size={13} /></button>}
            </div>
            {scope === 'closed' && (
              <SelectField
                value={statusFilter}
                onChange={next => { setStatusFilter(next as '' | Ticket['status']); setPage(1); }}
                ariaLabel="状态筛选"
                options={[
                  { value: '', label: '全部' },
                  { value: 'CLOSED_MANUAL', label: '已主动结束' },
                  { value: 'CLOSED_TIMEOUT', label: '已超时结束' },
                ]}
              />
            )}
          </div>
          <div className="agent-ticket-list" ref={ticketListRef} aria-busy={loading}>
            {loading ? <div className="loading">正在加载工单…</div> : !tickets.length ? (
              hasFilter ? <Empty title="没有匹配的工单" action={<Button variant="secondary" onClick={() => { setKeyword(''); setStatusFilter(''); }}>清空筛选</Button>}>请修改搜索或筛选条件。</Empty>
                : <Empty title={scope === 'waiting' ? '暂时没有待处理工单' : '这里还没有工单'} action={<Button variant="secondary" onClick={() => void load()}>刷新</Button>}>AI 发起的工单会自动出现在这里。</Empty>
            ) : tickets.map(ticket => {
              const aiResolved = ticket.closeReason?.startsWith('AI 主动结束：');
              return (
                <article className={`ticket-card compact ticket-list-item${activeTicket === ticket.id ? ' active' : ''}`} key={ticket.id}>
                  <button type="button" className="ticket-card-open" onClick={() => setActiveTicket(ticket.id)}>
                    <div className="ticket-list-item-head">
                      <div className="ticket-list-badges">
                        <StatusBadge ticket={ticket} />
                        {ticket.initiatorId === account.id && <span className="approval-type">我发起的</span>}
                        <TicketAssignmentBadge ticket={ticket} />
                        {ticket.type === 'APPROVAL' && <span className="approval-type">审批</span>}
                        {aiResolved && <span className="ai-resolved-pill">AI 已解决</span>}
                      </div>
                      <time title={formatTime(ticket.lastMessageAt || ticket.createdAt)}>{formatRelativeTime(ticket.lastMessageAt || ticket.createdAt)}</time>
                    </div>
                    <h3>{ticket.title}</h3>
                    <p>{ticket.lastMessage || '暂无消息内容'}</p>
                    <div className="ticket-list-item-foot">
                      <Avatar small name={ticket.robotName ?? 'AI'} url={ticket.robotAvatarUrl} color={ticket.robotAvatarColor} />
                      <span><b>{ticket.robotName ?? 'AI'}</b><small>{isAdmin ? `${ticket.projectName} · ` : ''}{ticket.id.slice(0, 8)}</small></span>
                      <Icon name="arrowRight" size={14} />
                    </div>
                  </button>
                  {ticket.status === 'WAITING' && (
                    <div className="ticket-quick-bar">
                      <button type="button" className="ticket-quick-preview" onClick={() => setActiveTicket(ticket.id)}>查看</button>
                    </div>
                  )}
                </article>
              );
            })}
          </div>
          <nav className="agent-pagination" aria-label="工单列表分页">
            <span className="agent-pagination-total" title={pagination.total > 0 ? `当前第 ${(pagination.page - 1) * pagination.pageSize + 1}–${Math.min(pagination.page * pagination.pageSize, pagination.total)} 条，共 ${pagination.total} 条` : '共 0 条'}>
              共 {pagination.total} 条
            </span>
            <div className="agent-pagination-right">
              <SelectField
                value={String(pageSize)}
                onChange={value => { setPageSize(Number(value)); setPage(1); }}
                disabled={loading}
                ariaLabel="每页工单数量"
                options={[10, 20, 50].map(value => ({ value: String(value), label: `${value} 条/页` }))}
              />
              <div className="agent-pagination-controls">
                {pagination.page > 1 && (
                  <button type="button" disabled={loading} onClick={() => setPage(pagination.page - 1)} title="上一页" aria-label="上一页工单">
                    <Icon name="arrowLeft" size={13} />
                  </button>
                )}
                <span aria-live="polite">{pagination.page}/{pagination.totalPages}</span>
                {pagination.page < pagination.totalPages && (
                  <button type="button" disabled={loading} onClick={() => setPage(pagination.page + 1)} title="下一页" aria-label="下一页工单">
                    <Icon name="arrowRight" size={13} />
                  </button>
                )}
              </div>
            </div>
          </nav>
        </aside>}
        <section className="agent-conversation-panel">
          {!canViewWork ? <Empty title="当前角色没有工单查看权限">可以通过账号设置管理个人资料，业务权限请联系管理员。</Empty> : activeTicket ? <ChatPage key={activeTicket} embedded ticketId={activeTicket} ticketSummary={tickets.find(item => item.id === activeTicket) ?? null} account={account} socket={socket} onAccept={accept} onBack={() => { setActiveTicket(null); void load(); }} show={show} />
            : <div className="conversation-empty"><div className="conversation-empty-icon"><Icon name="tickets" size={22} /></div><h2>选择一张工单开始协作</h2><p>点击左侧工单即可查看 AI 的问题摘要与完整对话。待处理工单支持先预览上下文，确认后再点击“开始处理”。</p><div className="conversation-empty-hint"><span><kbd>Enter</kbd> 发送回复</span><span><kbd>Shift</kbd> + <kbd>Enter</kbd> 换行</span></div></div>}
        </section>
      </main>
      {toast && <div className="toast" role="status">{toast}</div>}
    </div>
  );
}

function ChatPage({ ticketId, ticketSummary, account, socket, onAccept, onBack, show, embedded = false }: {
  ticketId: string;
  ticketSummary?: Ticket | null;
  account: Account;
  socket: Socket | null;
  onAccept: (ticket: Ticket) => Promise<void>;
  onBack: () => void;
  show: (value: string) => void;
  embedded?: boolean;
}) {
  const [ticket, setTicket] = useState<Ticket | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [content, setContent] = useState('');
  const [sending, setSending] = useState(false);
  const [accepting, setAccepting] = useState(false);
  const [closing, setClosing] = useState(false);
  const [confirmClose, setConfirmClose] = useState(false);
  const [routeAction, setRouteAction] = useState<'transfer' | 'release' | null>(null);
  const [routeRole, setRouteRole] = useState<'AGENT' | 'ROBOT' | null>(null);
  const [routeTarget, setRouteTarget] = useState<DirectoryAccount | null>(null);
  const [routing, setRouting] = useState(false);
  const [decisionOption, setDecisionOption] = useState('');
  const [decisionInput, setDecisionInput] = useState('');
  const isOtherDecision = decisionOption === '其他';
  const [detailsOpen, setDetailsOpen] = useState(() => typeof window === 'undefined' ? true : window.innerWidth > 1180);
  const [loading, setLoading] = useState(true);
  const [now, setNow] = useState(Date.now());
  const endRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const closed = ticket?.status.startsWith('CLOSED');
  const waiting = ticket?.status === 'WAITING';
  const participant = ticket?.status === 'PROCESSING' && (ticket.assigneeId === account.id || ticket.initiatorId === account.id);
  const canReply = participant && hasPermission(account, ticket?.type === 'APPROVAL' ? 'approval.decide' : 'chat.reply');
  const uploads = useAttachments(ticket?.projectId, Boolean(canReply && canSendFiles(account)), ticketId), messageRequestKey = useRequestKey(), decisionRequestKey = useRequestKey();
  const ownsProcessing = ticket?.status === 'PROCESSING' && ticket.assigneeId === account.id;
  const transferMember = hasPermission(account, 'transfer.member');
  const transferAi = hasPermission(account, 'transfer.ai');
  const canRoute = ownsProcessing && (transferMember || transferAi);
  const canAccept = waiting && hasPermission(account, ticket?.type === 'APPROVAL' ? 'approval.accept' : 'chat.accept') && (Boolean(ticket?.assigneeId) || hasPermission(account, 'public.read'));
  const idleMinutes = ticket?.idleTimeoutMinutes ?? 20;
  const remaining = useMemo(() => ticket?.expiresAt ? Math.max(0, new Date(ticket.expiresAt).getTime() - now) : 0, [ticket?.expiresAt, now]);
  const remainingUrgent = ticket?.status === 'PROCESSING' && remaining <= 180_000;
  const remainingPct = useMemo(() => Math.min(100, Math.max(0, Math.round((remaining / (idleMinutes * 60_000)) * 100))), [remaining, idleMinutes]);
  const remainingText = `${String(Math.floor(remaining / 60000)).padStart(2, '0')}:${String(Math.floor((remaining % 60000) / 1000)).padStart(2, '0')}`;
  const closeInfo = useMemo(() => parseTicketCloseInfo(ticket), [ticket]);
  const ticketSummaryRef = useRef(ticketSummary);
  ticketSummaryRef.current = ticketSummary;
  const ticketDetailsRef = useRef<Ticket | null>(null);
  const mergeSummary = useCallback((value: Ticket): Ticket => {
    const previous = ticketDetailsRef.current?.id === value.id ? ticketDetailsRef.current : ticketSummaryRef.current;
    const merged = mergeTicketDetails(value, previous);
    ticketDetailsRef.current = merged;
    return merged;
  }, []);

  const loadRequestRef = useRef(0);
  const load = useCallback(async (silent = false) => {
    const requestId = ++loadRequestRef.current;
    if (!silent) setLoading(true);
    try {
      const data = await api<{ ticket: Ticket; messages: Message[] }>(`/api/tickets/${ticketId}`);
      if (requestId !== loadRequestRef.current) return;
      setTicket(mergeSummary(data.ticket));
      setMessages(data.messages);
    } catch (error) {
      if (requestId === loadRequestRef.current) show(error instanceof Error ? error.message : '加载对话失败');
    } finally {
      if (requestId === loadRequestRef.current) setLoading(false);
    }
  }, [ticketId, mergeSummary, show]);

  useEffect(() => { void load(); }, [load]);
  useEffect(() => () => { loadRequestRef.current++; }, []);
  useEffect(() => { setDecisionOption(''); setDecisionInput(''); setContent(''); }, [ticketId]);
  useEffect(() => { const timer = window.setInterval(() => setNow(Date.now()), 1000); return () => window.clearInterval(timer); }, []);
  useEffect(() => { endRef.current?.scrollIntoView({ behavior: 'smooth' }); }, [messages, ticket?.status]);
  useEffect(() => {
    if (!socket) return;
    const join = () => socket.emit('ticket.join', ticketId);
    const onConnect = () => { join(); void load(true); };
    if (socket.connected) join();
    socket.on('connect', onConnect);
    const onMessage = (event: { message: Message; ticket: Ticket }) => {
      if (event.message.ticketId !== ticketId) return;
      setMessages(current => current.some(item => item.id === event.message.id) ? current : [...current, event.message]);
      setTicket(mergeSummary(event.ticket));
    };
    const onClosed = (value: Ticket) => {
      if (value.id !== ticketId) return;
      if (!hasPermission(account, 'history.read')) { onBack(); return; }
      setTicket(mergeSummary(value));
      if (value.closeReason?.startsWith('AI 主动结束：')) {
        void load();
      }
    };
    const onUpdated = (value: Ticket) => {
      if (value.id !== ticketId) return;
      if (value.assigneeId && value.assigneeId !== account.id && value.initiatorId !== account.id) { show('工单已转给其他企业成员'); onBack(); }
      else { join(); void load(true); }
    };
    const onProfileUpdated = (profile: AccountProfile) => {
      setMessages(current => updateMessageProfiles(current, profile));
      if (ticketDetailsRef.current) ticketDetailsRef.current = updateTicketProfile(ticketDetailsRef.current, profile);
      setTicket(current => current ? updateTicketProfile(current, profile) : current);
    };
    socket.on('message.created', onMessage);
    socket.on('ticket.closed', onClosed);
    socket.on('ticket.updated', onUpdated);
    socket.on('account.profile.updated', onProfileUpdated);
    return () => {
      socket.off('connect', onConnect);
      socket.off('message.created', onMessage);
      socket.off('ticket.closed', onClosed);
      socket.off('ticket.updated', onUpdated);
      socket.off('account.profile.updated', onProfileUpdated);
    };
  }, [socket, ticketId, mergeSummary, load]);
  useEffect(() => {
    if (socket?.connected && ticket?.status === 'PROCESSING' && ticket.assigneeId === account.id) socket.emit('ticket.join', ticketId);
  }, [socket, ticketId, ticket?.status, ticket?.assigneeId, account.id]);

  async function send(event: FormEvent) {
    event.preventDefault();
    if ((!content.trim() && !uploads.readyIds.length) || uploads.blocked || sending || !canReply) return;
    setSending(true);
    try {
      const body = { content: content.trim(), attachmentIds: uploads.readyIds };
      const data = await api<{ message: Message; ticket: Ticket }>(`/api/tickets/${ticketId}/messages`, {
        method: 'POST',
        headers: { 'Idempotency-Key': messageRequestKey.get(body) }, body: JSON.stringify(body),
      });
      setMessages(current => current.some(item => item.id === data.message.id) ? current : [...current, data.message]);
      setTicket(mergeSummary(data.ticket));
      setContent('');
      uploads.clearSent();
      messageRequestKey.reset();
      if (textareaRef.current) textareaRef.current.style.height = 'auto';
    } catch (error) {
      show(error instanceof Error ? error.message : '发送失败');
    } finally {
      setSending(false);
    }
  }

  async function acceptFromConversation() {
    if (!ticket || accepting) return;
    setAccepting(true);
    try {
      await onAccept(ticket);
      await load();
    } finally {
      setAccepting(false);
    }
  }

  async function confirmAndClose() {
    setClosing(true);
    try {
      const result = await api<{ ticket: Ticket }>(`/api/tickets/${ticketId}/close`, { method: 'POST' });
      setTicket(mergeSummary(result.ticket));
      setConfirmClose(false);
      show('工单已主动结束');
    } catch (error) {
      show(error instanceof Error ? error.message : '结束失败');
    } finally {
      setClosing(false);
    }
  }

  function openRoute(action: 'transfer' | 'release') {
    setRouteAction(action);
    setRouteRole(transferMember && transferAi ? null : transferMember ? 'AGENT' : transferAi ? 'ROBOT' : null);
    setRouteTarget(null);
  }

  async function confirmRoute() {
    if (!routeAction || routing || (routeAction === 'transfer' && (!routeRole || !routeTarget))) return;
    setRouting(true);
    try {
      await api(`/api/tickets/${ticketId}/${routeAction}`, { method: 'POST', body: JSON.stringify(routeAction === 'transfer' ? { targetAccountId: routeTarget!.id } : {}) });
      setRouteAction(null); show(routeAction === 'transfer' ? '工单已转交' : '工单已释放'); onBack();
    } catch (error) { show(error instanceof Error ? error.message : '操作失败'); } finally { setRouting(false); }
  }

  async function submitDecision(event: FormEvent) {
    event.preventDefault();
    if (sending || uploads.blocked || !canReply) return;
    if (!decisionOption) return show('请选择一项审批选项');
    if (isOtherDecision && !decisionInput.trim()) return show('选择“其他”时必须填写内容');
    setSending(true);
    try {
      const body = { option: decisionOption, input: isOtherDecision ? decisionInput.trim() : '', attachmentIds: uploads.readyIds };
      await api(`/api/tickets/${ticketId}/decision`, { method: 'POST', headers: { 'Idempotency-Key': decisionRequestKey.get(body) }, body: JSON.stringify(body) });
      uploads.clearSent();
      decisionRequestKey.reset();
      await load(); show('审批结果已提交并回传 AI');
    } catch (error) { show(error instanceof Error ? error.message : '审批失败'); } finally { setSending(false); }
  }

  async function copyMessageContent(text: string) {
    try {
      await writeClipboard(text);
      show('消息已复制到剪贴板');
    } catch {
      show('复制失败，请手动选择');
    }
  }

  const lastRobotMsgId = useMemo(() => {
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      if (messages[i].senderType === 'ROBOT') return messages[i].id;
    }
    return null;
  }, [messages]);

  return (
    <div className={`chat-page${embedded ? ' embedded' : ''}${detailsOpen ? ' details-open' : ' details-closed'}`}>
      <header className="chat-head">
        <button type="button" className="chat-back" onClick={onBack} aria-label="返回工单列表"><Icon name="arrowLeft" size={18} /></button>
        <Avatar name={ticket?.robotName ?? 'AI'} url={ticket?.robotAvatarUrl} color={ticket?.robotAvatarColor} />
        <div className="chat-identity">
          <h2>{ticket?.title ?? '正在加载…'}</h2>
          <div>
            {ticket && <StatusBadge ticket={ticket} />}
            {ticket && <TicketAssignmentBadge ticket={ticket} />}
            {ticket?.projectName && <span className="chat-meta-tag">{ticket.projectName}</span>}
            <span>{ticket?.robotName ?? 'AI'}</span>
            <span>{ticket?.id.slice(0, 8)}</span>
          </div>
        </div>
        <div className="chat-head-actions">
          {canRoute && <Button type="button" size="sm" variant="secondary" onClick={() => void openRoute('transfer')}>转单</Button>}
          {ownsProcessing && hasPermission(account, 'ticket.release') && <Button type="button" size="sm" variant="secondary" onClick={() => void openRoute('release')}>释放工单</Button>}
          <button type="button" className={`context-toggle${detailsOpen ? ' active' : ''}`} onClick={() => setDetailsOpen(value => !value)}><Icon name="docs" size={15} /><span>工单信息</span></button>
          {participant && hasPermission(account, 'ticket.close') && <Button type="button" size="sm" variant="danger" onClick={() => setConfirmClose(true)}>结束工单</Button>}
        </div>
      </header>
      {ticket?.status === 'PROCESSING' && (
        <div className={`idle-banner${remainingUrgent ? ' urgent' : ''}`}>
          <Icon name="clock" size={16} />
          <div>
            <b>{remainingUrgent ? '即将超时自动结束' : `${idleMinutes} 分钟无消息自动结束`}</b>
            <small>任意一方发送消息后重新计时</small>
          </div>
          <div className="idle-meter">
            <div className="idle-meter-bar"><span style={{ width: `${remainingPct}%` }} /></div>
            <strong>{remainingText}</strong>
          </div>
        </div>
      )}
      {waiting && ticket && (
        <div className="waiting-banner">
          <Icon name="waiting" size={16} />
          <span>预览模式：可先完整阅读 AI 的求助内容，点击下方「开始处理」后即可回复并锁定工单。{ticket.waitingExpiresAt && ` 待处理截止：${formatTime(ticket.waitingExpiresAt)}`}</span>
        </div>
      )}
      {closed && closeInfo && (
        closeInfo.actor === 'AI' ? (
          <div className="ai-resolution-banner" role="status">
            <div className="ai-resolution-head">
              <span className="ai-resolution-badge"><Icon name="check" size={13} /><span>{closeInfo.label}</span></span>
              {ticket?.closedAt && <time>结束于 {formatTime(ticket.closedAt)}</time>}
            </div>
            <p className="ai-resolution-text"><b>AI 解决说明：</b>{closeInfo.detail}</p>
          </div>
        ) : (
          <div className="closed-banner">
            <b>{closeInfo.label}</b>
            <span> · {closeInfo.detail}</span>
            {ticket?.closedAt && <time> · {formatTime(ticket.closedAt)}</time>}
          </div>
        )
      )}
      <main className="messages" aria-live="polite">
        <div className="conversation-start"><span>{formatTime(ticket?.createdAt)}</span><p>{ticket?.initiatorName || 'AI'} 发起了协作工单</p></div>
        {loading && !messages.length ? (
          <div className="loading">正在加载对话…</div>
        ) : (
          messages.map(message => {
            if (message.senderType === 'SYSTEM') {
              return <div className="system-message" key={message.id}><span>{message.content}</span><time>{formatTime(message.createdAt)}</time></div>;
            }
            const mine = message.senderId === account.id;
            const peerAgent = message.senderType === 'AGENT' && !mine;
            const isAiFinalClose = Boolean(closeInfo?.actor === 'AI' && message.id === lastRobotMsgId);
            return (
              <div className={`message-row${mine ? ' mine' : peerAgent ? ' peer-agent' : ''}${isAiFinalClose ? ' ai-final' : ''}`} key={message.id}>
                <Avatar name={message.senderName} url={mine ? account.avatarUrl : message.senderAvatarUrl ?? (message.senderType === 'ROBOT' ? ticket?.robotAvatarUrl : null)} color={mine ? account.avatarColor : message.senderAvatarColor ?? (message.senderType === 'ROBOT' ? ticket?.robotAvatarColor : undefined)} />
                <div>
                  <div className="message-name">
                    <span>{message.senderName}</span>
                    {isAiFinalClose && <em className="msg-tag resolution">AI 解决说明 · 最终回复</em>}
                    <time>{formatTime(message.createdAt)}</time>
                    {message.content && <button type="button" className="msg-copy-btn" onClick={() => void copyMessageContent(message.content)} title="复制内容" aria-label="复制消息内容"><Icon name="copy" size={12} /></button>}
                  </div>
                  {message.content && <div className="bubble">{message.content}</div>}
                  <MessageAttachments files={message.attachments} canDownload={hasPermission(account, 'file.download')} onError={show} />
                </div>
              </div>
            );
          })
        )}
        {ticket?.type === 'APPROVAL' && (
          <section className="approval-card" aria-label="人工审批工单">
            <div className="approval-card-head">
              <span className="approval-type">人工审批</span>
              <span className={`approval-state-note${ticket.decision ? ' done' : closed ? ' closed' : waiting ? ' preview' : ' active'}`}>
                {ticket.decision ? '已完成审批' : closed ? '未结论已结束' : waiting ? '预览待处理' : '待提交结论'}
              </span>
            </div>
            <h3>{ticket.title}</h3>
            {messages.find(message => message.senderType === 'ROBOT')?.content && (
              <p className="approval-desc">{messages.find(message => message.senderType === 'ROBOT')?.content}</p>
            )}
            {ticket.decision ? (
              <div className="approval-result">
                <div className="approval-result-head">
                  <b>已提交审批结果</b>
                  <small>{formatTime(ticket.decision.decidedAt)}</small>
                </div>
                <div className="approval-result-body">
                  <div>
                    <span>审批结论</span>
                    <strong className="approval-decision-pill">{ticket.decision.option || '自定义意见'}</strong>
                  </div>
                  {ticket.decision.input && (
                    <div>
                      <span>{ticket.decision.option === '其他' ? '其他内容' : '说明（历史记录）'}</span>
                      <p>{ticket.decision.input}</p>
                    </div>
                  )}
                  <div>
                    <span>工单状态</span>
                    <StatusBadge ticket={ticket} />
                  </div>
                </div>
              </div>
            ) : closed ? (
              <div className="approval-closed-notice">
                <b>未提交审批结论</b>
                <p>该审批工单已结束（{closeInfo?.label ?? '已关闭'}），未产生有效审批结论，不能视为已批准。</p>
              </div>
            ) : canReply ? (
              <form className="approval-form" onSubmit={submitDecision}>
                <fieldset disabled={!canReply || sending}>
                  <div className="approval-fieldset-head">
                    <span>请选择一项审批选项（必选）</span>
                    {decisionOption && canReply && (
                      <button type="button" className="table-op-btn" onClick={() => { setDecisionOption(''); setDecisionInput(''); }}>清空选项</button>
                    )}
                  </div>
                  <div className="approval-options">
                    {ticket.options.map((option, index) => (
                      <label className={`approval-option${decisionOption === option ? ' selected' : ''}${!canReply ? ' disabled' : ''}`} key={option}>
                        <input type="radio" name="approvalOption" value={option} required checked={decisionOption === option} onChange={() => { setDecisionOption(option); if (option !== '其他') setDecisionInput(''); }} />
                        <span><small>{index + 1}</small><em>{option}</em></span>
                      </label>
                    ))}
                  </div>
                  {isOtherDecision && <label className="approval-input-label">
                    <span>其他内容（必填）</span>
                    <textarea
                      rows={2}
                      value={decisionInput}
                      maxLength={2000}
                      required
                      onChange={event => setDecisionInput(event.target.value)}
                      placeholder="请输入你的处理意见"
                    />
                  </label>}
                  {canSendFiles(account) && <AttachmentPicker uploads={uploads} disabled={sending} />}
                  {canReply ? (
                    <div className="approval-actions">
                      <Button type="submit" disabled={sending || uploads.blocked || !decisionOption || (isOtherDecision && !decisionInput.trim())}>
                        {sending ? '正在提交…' : uploads.uploading ? '文件上传中…' : '提交审批结果并结束'}
                      </Button>
                    </div>
                  ) : (
                    <div className="approval-preview-hint">当前为预览模式，请点击下方「开始处理」后再提交审批结论。</div>
                  )}
                </fieldset>
              </form>
            ) : <div className="approval-preview-hint"><p>审批选项：{ticket.options.join(' / ')}</p><p>{waiting ? '开始处理后可按角色权限提交结论。' : '当前角色没有提交审批结论的权限。'}</p></div>}
          </section>
        )}
        {closed && closeInfo && (
          <div className={`conversation-end${closeInfo.actor === 'AI' ? ' ai-ended' : ''}`}>
            <span>{closeInfo.label} · {formatTime(ticket?.closedAt || ticket?.lastMessageAt)}</span>
          </div>
        )}
        <div ref={endRef} />
      </main>
      {waiting ? (
        <div className="composer composer-waiting">
          {canAccept ? <Button type="button" onClick={() => void acceptFromConversation()} disabled={accepting || !ticket}>
            {accepting ? '正在开始…' : '开始处理'}
          </Button> : <span>当前角色仅可查看此工单</span>}
        </div>
      ) : ticket?.type === 'APPROVAL' ? <div className="composer approval-composer">{closed ? '审批工单已结束' : canReply ? '请在上方审批卡片选择一项；选择“其他”时需填写内容，再提交结果。' : '当前角色仅可查看审批内容'}</div> : !canReply ? <div className="composer approval-composer">{closed ? '工单已结束' : '当前角色没有回复权限'}</div> : (
        <form className="composer" onSubmit={send}>
          <div className="composer-title"><b>回复 AI</b><span><kbd>Enter</kbd> 发送 · <kbd>Shift</kbd> + <kbd>Enter</kbd> 换行</span></div>
          <div className="composer-editor">
            <textarea
              ref={textareaRef}
              rows={2}
              value={content}
              onChange={e => {
                setContent(e.target.value);
                e.currentTarget.style.height = 'auto';
                e.currentTarget.style.height = `${Math.min(e.currentTarget.scrollHeight, 160)}px`;
              }}
              placeholder={closed ? '工单已结束，无法继续回复' : '输入明确的决策、补充信息或操作指引…'}
              disabled={!canReply}
              onKeyDown={e => {
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  e.currentTarget.form?.requestSubmit();
                }
              }}
            />
            <Button type="submit" disabled={!canReply || sending || uploads.blocked || (!content.trim() && !uploads.readyIds.length)}>
              <Icon name="send" size={14} /><span>{sending ? '发送中' : uploads.uploading ? '上传中' : '发送回复'}</span>
            </Button>
          </div>
          {canSendFiles(account) && <AttachmentPicker uploads={uploads} disabled={sending} />}
        </form>
      )}
      {detailsOpen && ticket && (
        <>
          <div className="context-backdrop" onClick={() => setDetailsOpen(false)} aria-hidden="true" />
          <aside className="ticket-context-panel">
            <div className="context-head"><div><span>CONTEXT</span><h3>工单信息</h3></div><button type="button" onClick={() => setDetailsOpen(false)} aria-label="关闭工单信息"><Icon name="close" size={16} /></button></div>
            <div className="context-requester">
              <Avatar name={ticket.robotName ?? 'AI'} url={ticket.robotAvatarUrl} color={ticket.robotAvatarColor} />
              <div><b>{ticket.robotName ?? 'AI'}</b><span>关联 AI</span></div>
              <StatusBadge ticket={ticket} />
            </div>
            {ticket.status === 'PROCESSING' && (
              <div className={`context-sla${remainingUrgent ? ' urgent' : ''}`}>
                <div><Icon name="clock" size={15} /><span>{idleMinutes} 分钟无消息自动结束</span></div>
                <strong>{remainingText}</strong>
                <div className="sla-progress"><span style={{ width: `${remainingPct}%` }} /></div>
                <small>{remainingUrgent ? '即将超时，发送消息可立即重置计时' : '任意一方发送消息后重新计时'}</small>
              </div>
            )}
            <section className="context-section">
              <h4>基本信息</h4>
              <dl>
                <div><dt>所属项目</dt><dd title={ticket.projectName ?? '--'}>{ticket.projectName ?? '--'}</dd></div>
                <div><dt>AI</dt><dd title={ticket.robotName ?? '--'}>{ticket.robotName ?? '--'}</dd></div>
                <div><dt>发起账号</dt><dd>{ticket.initiatorName || ticket.robotName}</dd></div>
                <div><dt>接收账号</dt><dd>{ticket.targetName || '项目企业成员公共待处理'}</dd></div>
                <div><dt>处理账号</dt><dd>{ticket.assigneeName ?? (ticket.assigneeId === account.id ? account.displayName : '尚未分配')}</dd></div>
                <div><dt>创建时间</dt><dd>{formatTime(ticket.createdAt)}</dd></div>
                <div><dt>更新时间</dt><dd>{formatTime(ticket.lastMessageAt)}</dd></div>
                {ticket.closedAt && <div><dt>结束时间</dt><dd>{formatTime(ticket.closedAt)}</dd></div>}
              </dl>
            </section>
            <section className="context-section">
              <h4>工单编号</h4>
              <div className="context-ticket-id"><code>{ticket.id}</code><CopyButton value={ticket.id} onCopy={show} label="复制" /></div>
            </section>
            {(closeInfo || ticket.closeReason) && (
              <section className="context-section">
                <h4>关闭原因</h4>
                <div className={`context-close-box${closeInfo?.actor === 'AI' ? ' ai' : ''}`}>
                  {closeInfo && <b>{closeInfo.label}</b>}
                  <p className="context-note">{closeInfo ? closeInfo.detail : ticket.closeReason}</p>
                </div>
              </section>
            )}
          </aside>
        </>
      )}
      {routeAction && (
        <Modal
          title={routeAction === 'transfer' ? '转交工单' : '释放工单'}
          wide={routeAction === 'transfer'}
          className={routeAction === 'transfer' ? 'collaboration-modal' : undefined}
          onClose={() => !routing && setRouteAction(null)}
        >
          {routeAction === 'transfer' ? (
            <form
              className="collaboration-modal-form"
              onSubmit={event => {
                event.preventDefault();
                void confirmRoute();
              }}
            >
              <div className="modal-scroll-body">
                <p className="modal-subtitle">可转给同项目企业成员或 AI：转给企业成员后进入对方的「待处理(转单)」；转给 AI 后直接进入处理中，完整历史对话与流转记录均会保留。</p>
                {transferMember && transferAi && <div className="transfer-role-section">
                  <span className="collaboration-field-label"><i>*</i>选择转单角色</span>
                  <div className="role-switch transfer-role-switch" role="group" aria-label="选择转单账号类型">
                    <button
                      type="button"
                      className={routeRole === 'AGENT' ? 'active' : ''}
                      aria-pressed={routeRole === 'AGENT'}
                      disabled={routing}
                      onClick={() => { if (routeRole !== 'AGENT') { setRouteRole('AGENT'); setRouteTarget(null); } }}
                    >
                      <Icon name="user" size={15} />
                      <span>
                        <b>企业成员</b>
                        <small>进入对方待处理</small>
                      </span>
                    </button>
                    <button
                      type="button"
                      className={routeRole === 'ROBOT' ? 'active' : ''}
                      aria-pressed={routeRole === 'ROBOT'}
                      disabled={routing}
                      onClick={() => { if (routeRole !== 'ROBOT') { setRouteRole('ROBOT'); setRouteTarget(null); } }}
                    >
                      <Icon name="processing" size={15} />
                      <span>
                        <b>AI</b>
                        <small>直接进入处理中</small>
                      </span>
                    </button>
                  </div>
                </div>}
                {routeRole ? (
                  <AccountPicker
                    key={`${ticketId}:${routeRole}`}
                    endpoint={`/api/tickets/${ticketId}/transfer-targets?role=${routeRole}`}
                    label={routeRole === 'ROBOT' ? '转单接收 AI' : '转单接收企业成员'}
                    emptyText={`当前项目暂无可转交的正常${routeRole === 'ROBOT' ? ' AI' : '企业成员'}。`}
                    value={routeTarget}
                    onChange={setRouteTarget}
                    disabled={routing}
                  />
                ) : (
                  <div className="transfer-role-placeholder">
                    <div className="transfer-role-placeholder-icon">
                      <Icon name="accounts" size={20} />
                    </div>
                    <b>请先选择「企业成员」或「AI」</b>
                    <p>选择角色后将加载同项目可转交账号列表，支持按账号、昵称和说明搜索。</p>
                  </div>
                )}
              </div>
              <div className="modal-footer">
                <Button type="button" variant="secondary" disabled={routing} onClick={() => setRouteAction(null)}>取消</Button>
                <Button type="submit" variant="primary" disabled={routing || !routeRole || !routeTarget}>
                  {routing ? '处理中…' : '确认转交'}
                </Button>
              </div>
            </form>
          ) : (
            <div className="modal-form">
              <div className="confirm-dialog-body">
                <DangerOrbitBadge />
                <div>
                  <strong>确定释放工单回到公共待处理池？</strong>
                  <p className="confirm-copy">释放后工单将回到项目公共待处理列表，同项目内其他企业成员均可查看完整历史消息并开始处理。</p>
                </div>
              </div>
              <div className="modal-actions">
                <Button type="button" variant="secondary" disabled={routing} onClick={() => setRouteAction(null)}>取消</Button>
                <Button type="button" variant="outlineBlue" disabled={routing} onClick={() => void confirmRoute()}>
                  {routing ? '处理中…' : '确认释放'}
                </Button>
              </div>
            </div>
          )}
        </Modal>
      )}
      {confirmClose && (
        <Modal title="提示" onClose={() => !closing && setConfirmClose(false)}>
          <div className="modal-form">
            <div className="confirm-dialog-body">
              <DangerOrbitBadge />
              <div>
                <strong>确定主动结束工单吗？</strong>
                <p className="confirm-copy">结束「{ticket?.title}」后，双方将无法继续发送消息。</p>
              </div>
            </div>
            <div className="modal-actions">
              <Button type="button" variant="secondary" onClick={() => setConfirmClose(false)} disabled={closing}>取消</Button>
              <Button type="button" variant="danger" onClick={() => void confirmAndClose()} disabled={closing}>{closing ? '正在结束…' : '确认结束'}</Button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}

export default function App() {
  const [adminAgentUrl] = useState(() => window.location.pathname === '/agent' ? `/agent${window.location.search}` : null);
  const [account, setAccount] = useState<Account | null>(null);
  const [checking, setChecking] = useState(Boolean(auth.token()));
  useEffect(() => {
    if (!auth.token()) {
      window.history.replaceState({}, '', '/login');
      return;
    }
    api<{ account: Account }>('/api/auth/me')
      .then(result => {
        setAccount(result.account);
        window.history.replaceState({}, '', result.account.role === 'ADMIN' ? adminAgentUrl ?? '/admin' : '/agent');
      })
      .catch(() => {
        auth.clear();
        window.history.replaceState({}, '', '/login');
      })
      .finally(() => setChecking(false));
  }, []);
  function completeLogin(nextAccount: Account) {
    setAccount(nextAccount);
    window.history.replaceState({}, '', nextAccount.role === 'ADMIN' ? adminAgentUrl ?? '/admin' : '/agent');
  }
  function logout() {
    auth.clear();
    setAccount(null);
    window.history.replaceState({}, '', '/login');
  }
  if (checking) return <div className="splash"><div className="brand-mark"><BrandLogo size={40} /></div><span>正在连接 Blank Desk…</span></div>;
  if (!account) return <Login onLogin={completeLogin} />;
  return account.role === 'ADMIN' && !adminAgentUrl ? <AdminConsole account={account} onLogout={logout} onUpdate={setAccount} /> : <AgentApp account={account} onLogout={logout} onUpdate={setAccount} />;
}
