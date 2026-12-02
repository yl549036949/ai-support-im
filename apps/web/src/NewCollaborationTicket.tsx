import { useState, type FormEvent } from 'react';
import { api } from './api';
import { AccountPicker } from './AccountPicker';
import { Button, SelectField } from './ui';
import type { Account, DirectoryAccount, Project, Ticket } from './types';
import { AttachmentPicker, canSendFiles, useAttachments, useRequestKey } from './Attachments';

export function NewCollaborationTicket({ account, projects, initialProjectId, onCreated, onClose }: {
  account: Account; projects: Project[]; initialProjectId: string; onCreated: (ticket: Ticket) => void; onClose: () => void;
}) {
  const activeProjects = projects.filter(project => project.status === 'ACTIVE');
  const [projectId, setProjectId] = useState(
    account.role === 'ADMIN'
      ? (initialProjectId === 'all' ? activeProjects[0]?.id ?? '' : initialProjectId)
      : account.projectId!,
  );
  const [selectedTarget, setSelectedTarget] = useState<DirectoryAccount | null>(null);
  const [title, setTitle] = useState('');
  const [content, setContent] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const uploads = useAttachments(projectId, canSendFiles(account)), requestKey = useRequestKey();

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (saving || uploads.blocked || !selectedTarget || !projectId) return;
    setSaving(true);
    setError('');
    try {
      const body = { projectId, targetAccountId: selectedTarget.id, title: title.trim(), content: content.trim(), type: 'CHAT', attachmentIds: uploads.readyIds };
      const result = await api<{ ticket: Ticket }>('/api/tickets', {
        method: 'POST',
        headers: { 'Idempotency-Key': requestKey.get(body) }, body: JSON.stringify(body),
      });
      uploads.clearSent();
      requestKey.reset();
      onCreated(result.ticket);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '发起工单失败');
    } finally {
      setSaving(false);
    }
  }

  return (
    <form className="collaboration-modal-form collaboration-create-form" onSubmit={submit}>
      <div className="modal-scroll-body">
        <p className="modal-subtitle">向项目内指定 AI 发起对话工单，提交后直接进入处理中；人工发起仅支持对话。</p>

        {account.role === 'ADMIN' && (
          <div className="collaboration-field">
            <span className="collaboration-field-label"><i>*</i>所属项目</span>
            {activeProjects.length > 0 ? (
              <SelectField
                value={projectId}
                disabled={saving}
                ariaLabel="所属项目"
                onChange={nextProjectId => {
                  if (nextProjectId !== projectId) {
                    setProjectId(nextProjectId);
                    setSelectedTarget(null);
                  }
                }}
                options={activeProjects.map(project => ({ value: project.id, label: project.name }))}
              />
            ) : (
              <div className="transfer-role-placeholder compact">
                <b>暂无可用项目</b>
                <p>请先在项目管理中创建并启用正常状态的项目。</p>
              </div>
            )}
          </div>
        )}

        {projectId ? (
          <AccountPicker
            key={projectId}
            endpoint={`/api/collaboration/accounts?projectId=${encodeURIComponent(projectId)}`}
            label="接收 AI"
            emptyText="当前项目暂无可用 AI，请在账号管理中创建。"
            value={selectedTarget}
            onChange={setSelectedTarget}
            disabled={saving}
          />
        ) : (
          account.role !== 'ADMIN' && (
            <div className="transfer-role-placeholder compact">
              <b>未关联所属项目</b>
              <p>当前账号尚未分配可用项目，请联系管理员检查账号配置。</p>
            </div>
          )
        )}

        <label className="collaboration-field">
          <span className="collaboration-field-label"><i>*</i>工单标题</span>
          <input
            required
            value={title}
            onChange={event => setTitle(event.target.value)}
            maxLength={120}
            disabled={saving}
            placeholder="简明描述需要协作的问题或事项"
          />
        </label>

        <label className="collaboration-field">
          <span className="collaboration-field-label"><i>*</i>内容</span>
          <textarea
            required
            value={content}
            onChange={event => setContent(event.target.value)}
            maxLength={10000}
            rows={3}
            disabled={saving}
            placeholder="告诉 AI 需要协作的内容、背景单号或期望结论"
          />
        </label>

        {canSendFiles(account) && <AttachmentPicker uploads={uploads} disabled={saving || !projectId} />}
        {error && <p className="form-error" role="alert">{error}</p>}
      </div>

      <div className="modal-footer">
        <Button type="button" variant="secondary" disabled={saving} onClick={onClose}>取消</Button>
        <Button type="submit" variant="primary" disabled={saving || uploads.blocked || !selectedTarget || !title.trim() || !content.trim()}>
          {saving ? '提交中…' : uploads.uploading ? '文件上传中…' : '发起对话工单'}
        </Button>
      </div>
    </form>
  );
}
