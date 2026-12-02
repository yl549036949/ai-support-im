import { useEffect, useRef, useState } from 'react';
import { api, auth } from './api';
import { hasPermission } from './permissions';
import { Button, Icon } from './ui';
import type { Account, FileAttachment, FilePolicy } from './types';

export function fileSize(bytes: number) { return bytes < 1024 ? `${bytes} B` : bytes < 1048576 ? `${(bytes / 1024).toFixed(1)} KB` : `${(bytes / 1048576).toFixed(1)} MB`; }
function requestId() { return globalThis.crypto?.randomUUID?.() ?? `request-${Date.now()}-${Math.random().toString(36).slice(2)}`; }
export function useRequestKey() {
  const previous = useRef({ payload: '', key: '' });
  const get = (payload: unknown) => {
    const value = JSON.stringify(payload);
    if (previous.current.payload !== value || !previous.current.key) previous.current = { payload: value, key: requestId() };
    return previous.current.key;
  };
  return { get, reset: () => { previous.current = { payload: '', key: '' }; } };
}
type Upload = { key: string; source: File; progress: number; status: 'uploading' | 'ready' | 'error'; file?: FileAttachment; error?: string };
export function useAttachments(projectId: string | null | undefined, enabled: boolean, draftScope?: string) {
  const [entries, setEntries] = useState<Upload[]>([]), [policy, setPolicy] = useState<FilePolicy | null>(null), [error, setError] = useState('');
  const current = useRef<Upload[]>([]), requests = useRef(new Map<string, XMLHttpRequest>()), alive = useRef(true), generation = useRef(0);
  const commit = (value: Upload[]) => { current.current = value; if (alive.current) setEntries(value); };
  const update = (key: string, value: Partial<Upload>) => commit(current.current.map(item => item.key === key ? { ...item, ...value } : item));
  useEffect(() => {
    alive.current = true; generation.current++; commit([]); setPolicy(null); setError('');
    const version = generation.current;
    if (enabled) void api<{ policy: FilePolicy }>('/api/files/policy').then(result => { if (alive.current && generation.current === version) setPolicy(result.policy); }).catch(reason => { if (alive.current && generation.current === version) setError(reason.message); });
    return () => {
      alive.current = false;
      for (const xhr of requests.current.values()) xhr.abort(); requests.current.clear();
      for (const entry of current.current) if (entry.file) void api(`/api/files/${entry.file.id}`, { method: 'DELETE' }).catch(() => {});
      current.current = [];
    };
  }, [projectId, draftScope, enabled]);
  function upload(entry: Upload) {
    if (!projectId || !enabled) return;
    update(entry.key, { status: 'uploading', progress: 0, error: undefined });
    const xhr = new XMLHttpRequest(); requests.current.set(entry.key, xhr);
    xhr.open('POST', `/api/projects/${encodeURIComponent(projectId)}/files`);
    xhr.timeout = 600000;
    const token = auth.token(); if (token) xhr.setRequestHeader('Authorization', `Bearer ${token}`);
    xhr.setRequestHeader('Idempotency-Key', entry.key);
    xhr.upload.onprogress = event => { if (event.lengthComputable) update(entry.key, { progress: Math.min(99, Math.round(event.loaded / event.total * 100)) }); };
    const fail = (message: string) => { requests.current.delete(entry.key); update(entry.key, { status: 'error', error: message }); };
    xhr.onerror = () => fail('网络中断，请重试'); xhr.ontimeout = () => fail('上传超时，请重试'); xhr.onabort = () => requests.current.delete(entry.key);
    xhr.onload = () => {
      requests.current.delete(entry.key);
      let result: { file?: FileAttachment; message?: string } = {};
      try { result = JSON.parse(xhr.responseText) as typeof result; } catch { /* Reverse proxy may return a non-JSON error. */ }
      if (xhr.status >= 200 && xhr.status < 300 && result.file) {
        if (!current.current.some(item => item.key === entry.key)) { void api(`/api/files/${result.file.id}`, { method: 'DELETE' }).catch(() => {}); return; }
        update(entry.key, { file: result.file, status: 'ready', progress: 100 });
      } else fail(result.message ?? `上传失败（HTTP ${xhr.status}）`);
    };
    const form = new FormData(); form.append('file', entry.source); xhr.send(form);
  }
  async function add(files: FileList | File[]) {
    if (!projectId || !enabled) return;
    const selected = Array.from(files), version = generation.current;
    setError('');
    try {
      const latest = (await api<{ policy: FilePolicy }>('/api/files/policy')).policy;
      if (!alive.current || generation.current !== version) return; setPolicy(latest);
      if (selected.length + current.current.length > latest.maxFilesPerMessage) return setError(`每条消息最多 ${latest.maxFilesPerMessage} 个文件`);
      for (const source of selected) {
        const extension = source.name.split('.').at(-1)?.toLowerCase() ?? '';
        if (!latest.allowedExtensions.includes(extension)) return setError(`不支持 ${source.name} 的文件格式`);
        if (!source.size || source.size > latest.maxFileSizeMb * 1048576) return setError(`${source.name} 需为非空且不超过 ${latest.maxFileSizeMb} MB 的文件`);
      }
      const added = selected.map(source => ({ key: requestId(), source, progress: 0, status: 'uploading' as const }));
      commit([...current.current, ...added]); added.forEach(upload);
    } catch (reason) { setError(reason instanceof Error ? reason.message : '读取文件设置失败'); }
  }
  function remove(key: string) {
    const entry = current.current.find(item => item.key === key);
    requests.current.get(key)?.abort(); requests.current.delete(key);
    commit(current.current.filter(item => item.key !== key));
    if (entry?.file) void api(`/api/files/${entry.file.id}`, { method: 'DELETE' }).catch(() => {});
  }
  return {
    entries, policy, error, add, remove, retry: upload, clearSent: () => commit([]),
    readyIds: entries.flatMap(item => item.file && item.status === 'ready' ? [item.file.id] : []),
    blocked: entries.some(item => item.status !== 'ready'),
    uploading: entries.some(item => item.status === 'uploading'),
  };
}
type FileIconKind = 'markdown' | 'text' | 'log' | 'word' | 'pdf' | 'table' | 'sheet' | 'slide' | 'image' | 'other';
const FILE_ICON_MAP: Record<string, FileIconKind> = {
  md: 'markdown', markdown: 'markdown',
  txt: 'text', rtf: 'text',
  log: 'log',
  doc: 'word', docx: 'word', odt: 'word', wps: 'word',
  pdf: 'pdf',
  csv: 'table', tsv: 'table',
  xls: 'sheet', xlsx: 'sheet', ods: 'sheet', et: 'sheet',
  ppt: 'slide', pptx: 'slide', odp: 'slide', dps: 'slide',
  png: 'image', jpg: 'image', jpeg: 'image', webp: 'image',
};
function fileExtension(name: string) { return (name.split('.').at(-1) ?? '').toLowerCase(); }
function FileTypeIcon({ extension, small = false }: { extension: string; small?: boolean }) {
  const kind = FILE_ICON_MAP[extension.toLowerCase()] ?? 'other';
  const glyphSize = small ? 18 : 20;
  const svgProps = {
    width: glyphSize, height: glyphSize, viewBox: '0 0 24 24', fill: 'none',
    stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const,
    'aria-hidden': true as const,
  };
  const pageOutline = (
    <>
      <path d="M14 2H7a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V7z" />
      <path d="M14 2v5h5" />
    </>
  );
  return (
    <span className={`attachment-icon is-${kind}${small ? ' sm' : ''}`} aria-hidden="true">
      {kind === 'image' && (
        <svg {...svgProps}>
          <rect x="3" y="4" width="18" height="16" rx="2.5" />
          <circle cx="8.5" cy="9.5" r="1.5" fill="currentColor" stroke="none" />
          <path d="m21 16-4.5-4.5a1.2 1.2 0 0 0-1.7 0L7 19" />
        </svg>
      )}
      {kind === 'markdown' && (
        <svg {...svgProps}>
          {pageOutline}
          <path d="M8.5 16.5v-4.5l2 2.2 2-2.2v4.5" />
          <path d="M15.5 12v4.5m0 0-1.4-1.4m1.4 1.4 1.4-1.4" />
        </svg>
      )}
      {kind === 'text' && (
        <svg {...svgProps}>
          {pageOutline}
          <path d="M8.5 11.5h7M8.5 14.5h7M8.5 17.5h4.5" />
        </svg>
      )}
      {kind === 'log' && (
        <svg {...svgProps}>
          {pageOutline}
          <path d="m8.5 11.5 2.2 1.8-2.2 1.8" />
          <path d="M12.2 15.1h3.3M8.5 18h6.5" />
        </svg>
      )}
      {kind === 'word' && (
        <svg {...svgProps}>
          {pageOutline}
          <rect x="8.2" y="10" width="7.6" height="2" rx=".7" fill="currentColor" stroke="none" />
          <path d="M8.5 14.8h7M8.5 17.8h5" />
        </svg>
      )}
      {kind === 'pdf' && (
        <svg {...svgProps}>
          {pageOutline}
          <path d="M8.5 17.5v-6h2.3a1.8 1.8 0 0 1 0 3.6H8.5" />
          <path d="M14.2 11.8v5.7M14.2 14.4h1.6" />
        </svg>
      )}
      {kind === 'table' && (
        <svg {...svgProps}>
          {pageOutline}
          <rect x="8" y="10.5" width="8" height="7" rx="1" />
          <path d="M12 10.5v7M8 14h8" />
        </svg>
      )}
      {kind === 'sheet' && (
        <svg {...svgProps}>
          {pageOutline}
          <rect x="8" y="10.5" width="8" height="7" rx="1" />
          <path d="M8 13h8M10.7 13v4.5M13.3 13v4.5" />
        </svg>
      )}
      {kind === 'slide' && (
        <svg {...svgProps}>
          {pageOutline}
          <rect x="8" y="10.5" width="8" height="5.5" rx="1" />
          <path d="M12 16v2.2M10 18.2h4" />
        </svg>
      )}
      {kind === 'other' && (
        <svg {...svgProps}>
          {pageOutline}
          <path d="M9 13.5h6M9 16.5h4" />
        </svg>
      )}
    </span>
  );
}

export function AttachmentPicker({ uploads, disabled = false }: { uploads: ReturnType<typeof useAttachments>; disabled?: boolean }) {
  const input = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  return (
    <div
      className={`attachment-picker${dragging ? ' dragging' : ''}`}
      onDragEnter={event => { event.preventDefault(); if (!disabled) setDragging(true); }}
      onDragOver={event => { event.preventDefault(); if (!disabled && !dragging) setDragging(true); }}
      onDragLeave={event => {
        if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
        setDragging(false);
      }}
      onDrop={event => {
        event.preventDefault();
        setDragging(false);
        if (!disabled) void uploads.add(event.dataTransfer.files);
      }}
    >
      <input
        ref={input}
        className="attachment-file-input"
        type="file"
        multiple
        aria-label="选择附件"
        accept={uploads.policy?.allowedExtensions.map(ext => `.${ext}`).join(',')}
        disabled={disabled}
        onChange={event => { if (event.target.files) void uploads.add(event.target.files); event.target.value = ''; }}
      />
      <div className="attachment-picker-head">
        <button type="button" className="attachment-add" disabled={disabled || !uploads.policy} onClick={() => input.current?.click()}>
          <Icon name="paperclip" size={14} /><span>添加文件</span>
        </button>
        <span className="attachment-limit">支持拖拽 · 单文件不超过 {uploads.policy?.maxFileSizeMb ?? 50} MB，最多 {uploads.policy?.maxFilesPerMessage ?? 5} 个</span>
      </div>
      {uploads.error && <p className="form-error attachment-error" role="alert">{uploads.error}</p>}
      {!!uploads.entries.length && (
        <div className="attachment-upload-list">
          {uploads.entries.map(entry => {
            const ext = entry.file?.extension ?? fileExtension(entry.source.name);
            return (
              <div className={`attachment-upload ${entry.status}`} key={entry.key}>
                <FileTypeIcon extension={ext} small />
                <div className="attachment-upload-body">
                  <b title={entry.source.name}>{entry.source.name}</b>
                  <small>{ext ? `${ext.toUpperCase()} · ` : ''}{fileSize(entry.source.size)} · {entry.status === 'ready' ? '待发送' : entry.status === 'error' ? entry.error : `上传中 ${entry.progress}%`}</small>
                  {entry.status === 'uploading' && (
                    <div className="attachment-progress" aria-hidden="true">
                      <i style={{ width: `${entry.progress}%` }} />
                    </div>
                  )}
                </div>
                {entry.status === 'error' && (
                  <button type="button" className="attachment-retry-btn" disabled={disabled} onClick={() => uploads.retry(entry)}>重试</button>
                )}
                <button type="button" className="attachment-remove-btn" disabled={disabled} aria-label={`移除 ${entry.source.name}`} onClick={() => uploads.remove(entry.key)}>
                  <Icon name="close" size={13} />
                </button>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
export function MessageAttachments({ files, canDownload, onError }: { files?: FileAttachment[]; canDownload: boolean; onError: (message: string) => void }) {
  const [downloading, setDownloading] = useState<string | null>(null);
  async function download(file: FileAttachment) {
    setDownloading(file.id);
    try {
      const response = await fetch(`/api/files/${encodeURIComponent(file.id)}/download`, { headers: { Authorization: `Bearer ${auth.token() ?? ''}` } });
      if (!response.ok) { const body = await response.json().catch(() => ({})) as { message?: string }; throw new Error(body.message ?? '下载失败'); }
      const url = URL.createObjectURL(await response.blob()), anchor = document.createElement('a');
      anchor.href = url; anchor.download = file.name; document.body.append(anchor); anchor.click(); anchor.remove(); setTimeout(() => URL.revokeObjectURL(url), 10000);
    } catch (reason) { onError(reason instanceof Error ? reason.message : '下载失败'); } finally { setDownloading(null); }
  }
  if (!files?.length) return null;
  return (
    <div className="message-attachments">
      {files.map(file => (
        <div className="message-attachment" key={file.id}>
          <FileTypeIcon extension={file.extension} />
          <div>
            <b title={file.name}>{file.name}</b>
            <small>{file.extension.toUpperCase()} · {fileSize(file.size)}</small>
          </div>
          {canDownload && (
            <button type="button" className="attachment-download-btn" disabled={downloading !== null} onClick={() => void download(file)}>
              {downloading === file.id ? '下载中…' : '下载'}
            </button>
          )}
        </div>
      ))}
    </div>
  );
}

const FORMAT_GROUPS = [
  { key: 'doc', title: '文档与文本', extensions: ['md', 'markdown', 'txt', 'log', 'rtf', 'doc', 'docx', 'odt', 'wps', 'pdf'] },
  { key: 'sheet', title: '表格与演示', extensions: ['csv', 'tsv', 'xls', 'xlsx', 'ods', 'et', 'ppt', 'pptx', 'odp', 'dps'] },
  { key: 'image', title: '图片', extensions: ['png', 'jpg', 'jpeg', 'webp'] },
] as const;

function groupFormats(formats: FilePolicy['formats']) {
  const known = new Set<string>(FORMAT_GROUPS.flatMap(group => [...group.extensions]));
  const groups = FORMAT_GROUPS.map(group => ({
    key: group.key,
    title: group.title,
    items: group.extensions
      .map(ext => formats.find(item => item.extension === ext))
      .filter((item): item is FilePolicy['formats'][number] => Boolean(item)),
  })).filter(group => group.items.length > 0);
  const extra = formats.filter(item => !known.has(item.extension));
  if (extra.length) groups.push({ key: 'other' as never, title: '其他格式' as never, items: extra });
  return groups;
}

export function FileSettings() {
  const [settings, setSettings] = useState<(Omit<FilePolicy, 'formats'> & { totalQuotaMb: number }) | null>(null);
  const [formats, setFormats] = useState<FilePolicy['formats']>([]), [usage, setUsage] = useState({ bytes: 0, files: 0 });
  const [editing, setEditing] = useState(false), [saving, setSaving] = useState(false), [error, setError] = useState('');
  const original = useRef(settings);
  useEffect(() => {
    let active = true;
    void api<{ settings: NonNullable<typeof settings>; formats: FilePolicy['formats']; usage: typeof usage }>('/api/settings/files')
      .then(result => {
        if (active) {
          setSettings(result.settings);
          original.current = result.settings;
          setFormats(result.formats);
          setUsage(result.usage);
        }
      })
      .catch(reason => { if (active) setError(reason.message); });
    return () => { active = false; };
  }, []);

  async function save() {
    setSaving(true);
    setError('');
    try {
      const result = await api<{ settings: NonNullable<typeof settings>; usage: typeof usage }>('/api/settings/files', {
        method: 'PATCH',
        body: JSON.stringify(settings),
      });
      setSettings(result.settings);
      original.current = result.settings;
      setUsage(result.usage);
      setEditing(false);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '保存失败');
    } finally {
      setSaving(false);
    }
  }

  const formatGroups = groupFormats(formats);
  const quotaBytes = Math.max(1, (settings?.totalQuotaMb ?? 5120) * 1048576);
  const usagePercent = Math.min(100, Math.round((usage.bytes / quotaBytes) * 100));
  const usageTone = usagePercent >= 95 ? 'danger' : usagePercent >= 80 ? 'warn' : '';

  return (
    <section className="settings-card file-settings">
      <div className="settings-card-head">
        <div>
          <h3>文件传输</h3>
          <p>管理附件大小上限、单条消息附件数、总存储额度及允许的文件格式</p>
        </div>
        {!editing && settings && (
          <Button type="button" variant="secondary" onClick={() => { setError(''); setEditing(true); }}>编辑</Button>
        )}
      </div>
      {error && <p className="form-error" role="alert">{error}</p>}
      {settings ? (
        <>
          <div className="file-usage-card">
            <div className="file-usage-head">
              <span>存储空间占用</span>
              <b>
                {fileSize(usage.bytes)} / {fileSize(settings.totalQuotaMb * 1048576)}
                <em> · {usage.files} 个文件（含待发送暂存）</em>
              </b>
              <span className={`file-usage-pct${usageTone ? ` ${usageTone}` : ''}`}>{usagePercent}%</span>
            </div>
            <div className="file-usage-bar" aria-hidden="true">
              <i className={usageTone} style={{ width: `${usage.bytes > 0 ? Math.max(2, usagePercent) : 0}%` }} />
            </div>
          </div>

          {!editing ? (
            <>
              <dl className="settings-readonly-grid file-readonly-metrics">
                <div><dt>单文件上限</dt><dd><b>{settings.maxFileSizeMb}</b> MB</dd></div>
                <div><dt>每条消息上限</dt><dd><b>{settings.maxFilesPerMessage}</b> 个附件</dd></div>
                <div><dt>总存储额度</dt><dd><b>{settings.totalQuotaMb}</b> MB</dd></div>
              </dl>
              <div className="file-format-readonly">
                <div className="file-format-readonly-head">
                  <span>允许的文件格式</span>
                  <small>已启用 {settings.allowedExtensions.length} / {formats.length} 种</small>
                </div>
                <div className="file-format-groups readonly">
                  {formatGroups.map(group => {
                    const enabledItems = group.items.filter(item => settings.allowedExtensions.includes(item.extension));
                    return (
                      <div className="file-format-group" key={group.key}>
                        <div className="file-format-group-head">
                          <b>{group.title}</b>
                          <small>{enabledItems.length} 项</small>
                        </div>
                        <div className="file-format-tags">
                          {enabledItems.length ? (
                            enabledItems.map(item => (
                              <span key={item.extension} title={item.label}>.{item.extension}</span>
                            ))
                          ) : (
                            <em className="file-format-none">未启用</em>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            </>
          ) : (
            <>
              <div className="file-settings-fields">
                <label>
                  <span>单文件上限</span>
                  <div className="input-with-unit">
                    <input type="number" min={1} max={500} disabled={saving} value={settings.maxFileSizeMb} onChange={event => setSettings({ ...settings, maxFileSizeMb: Number(event.target.value) })} />
                    <span>MB</span>
                  </div>
                </label>
                <label>
                  <span>每条消息附件数</span>
                  <div className="input-with-unit">
                    <input type="number" min={1} max={10} disabled={saving} value={settings.maxFilesPerMessage} onChange={event => setSettings({ ...settings, maxFilesPerMessage: Number(event.target.value) })} />
                    <span>个</span>
                  </div>
                </label>
                <label>
                  <span>总存储额度</span>
                  <div className="input-with-unit">
                    <input type="number" min={1} disabled={saving} value={settings.totalQuotaMb} onChange={event => setSettings({ ...settings, totalQuotaMb: Number(event.target.value) })} />
                    <span>MB</span>
                  </div>
                </label>
              </div>
              <fieldset className="file-format-options" disabled={saving}>
                <div className="file-format-options-head">
                  <span>支持的文件格式（已选 {settings.allowedExtensions.length} 项）</span>
                  <div>
                    <button type="button" className="table-op-btn" onClick={() => setSettings({ ...settings, allowedExtensions: formats.map(item => item.extension) })}>全选</button>
                    <button type="button" className="table-op-btn" onClick={() => setSettings({ ...settings, allowedExtensions: [] })}>清空</button>
                  </div>
                </div>
                <div className="file-format-groups">
                  {formatGroups.map(group => {
                    const groupExts = group.items.map(item => item.extension);
                    const allSelected = groupExts.every(ext => settings.allowedExtensions.includes(ext));
                    return (
                      <div className="file-format-group" key={group.key}>
                        <div className="file-format-group-head">
                          <b>{group.title}</b>
                          <button
                            type="button"
                            className="table-op-btn"
                            onClick={() => setSettings({
                              ...settings,
                              allowedExtensions: allSelected
                                ? settings.allowedExtensions.filter(ext => !groupExts.includes(ext))
                                : Array.from(new Set([...settings.allowedExtensions, ...groupExts])),
                            })}
                          >
                            {allSelected ? '取消本组' : '全选本组'}
                          </button>
                        </div>
                        <div className="file-format-check-grid">
                          {group.items.map(format => (
                            <label key={format.extension} title={format.label}>
                              <input
                                type="checkbox"
                                checked={settings.allowedExtensions.includes(format.extension)}
                                onChange={event => setSettings({
                                  ...settings,
                                  allowedExtensions: event.target.checked
                                    ? [...settings.allowedExtensions, format.extension]
                                    : settings.allowedExtensions.filter(ext => ext !== format.extension),
                                })}
                              />
                              <span>.{format.extension}</span>
                            </label>
                          ))}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </fieldset>
              <div className="modal-actions">
                <Button type="button" variant="secondary" disabled={saving} onClick={() => { setSettings(original.current); setEditing(false); setError(''); }}>取消</Button>
                <Button type="button" disabled={saving} onClick={() => void save()}>{saving ? '保存中…' : '保存'}</Button>
              </div>
            </>
          )}
        </>
      ) : (
        <div className="loading compact">正在加载文件设置…</div>
      )}
    </section>
  );
}
export const canSendFiles = (account: Account) => hasPermission(account, 'file.send');
