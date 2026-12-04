import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { api } from './api';
import { Button, Icon, SelectField } from './ui';
import type { Project } from './types';
import './memory.css';

interface Space {
  id: string;
  name: string;
  kind: 'AI' | 'SHARED';
  ownerId: string | null;
  projectId: string | null;
  status: 'ACTIVE' | 'DISABLED';
  keyPrefix: string | null;
  hasKey: boolean;
}
interface Memory {
  id: string;
  memory: string;
  metadata: object;
  createdAt?: string;
  updatedAt?: string;
  score?: number;
}
interface ConfirmState {
  title: string;
  summary: string;
  detail: string;
  confirmLabel: string;
  danger?: boolean;
  run: () => Promise<void>;
}

function formatMemoryTime(value?: string) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
}

function Dialog({
  title,
  children,
  close,
  error,
  wide = false,
}: {
  title: string;
  children: ReactNode;
  close: () => void;
  error?: string;
  wide?: boolean;
}) {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') close();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [close]);

  return (
    <div className="modal-backdrop" onMouseDown={event => { if (event.target === event.currentTarget) close(); }}>
      <div className={`modal${wide ? ' modal-wide' : ''}`} role="dialog" aria-modal="true" aria-label={title}>
        <div className="modal-head">
          <h3>{title}</h3>
          <button type="button" onClick={close} aria-label="关闭弹窗">
            <Icon name="close" size={18} />
          </button>
        </div>
        {error && <p className="form-error memory-dialog-error" role="alert">{error}</p>}
        {children}
      </div>
    </div>
  );
}

export function MemoryManagement({ projects, copy }: { projects: Project[]; copy: (value: string) => ReactNode }) {
  const [spaces, setSpaces] = useState<Space[]>([]);
  const [spacesLoading, setSpacesLoading] = useState(true);
  const [configuration, setConfiguration] = useState<{ enabled: boolean; configured: boolean } | null>(null);
  const [selected, setSelected] = useState('');
  const [filter, setFilter] = useState('');
  const [keyword, setKeyword] = useState('');
  const [query, setQuery] = useState('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [hasMore, setHasMore] = useState(false);
  const [memories, setMemories] = useState<Memory[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [dialogError, setDialogError] = useState('');
  const [busy, setBusy] = useState(false);
  const [key, setKey] = useState('');
  const [creating, setCreating] = useState(false);
  const [newSpaceName, setNewSpaceName] = useState('');
  const [editing, setEditing] = useState<Memory | 'new' | null>(null);
  const [text, setText] = useState('');
  const [confirm, setConfirm] = useState<ConfirmState | null>(null);
  const request = useRef(0);

  const projectMap = useMemo(() => new Map(projects.map(item => [item.id, item.name])), [projects]);
  const space = spaces.find(item => item.id === selected);
  const available = Boolean(configuration?.enabled && configuration.configured);
  const hasSpaceFilter = Boolean(filter || keyword.trim());
  const filteredSpaces = useMemo(() => {
    const q = keyword.trim().toLowerCase();
    return spaces.filter(s => (!filter || s.kind === filter) && (!q || s.name.toLowerCase().includes(q) || s.id.toLowerCase().includes(q)));
  }, [spaces, filter, keyword]);

  const errorMessage = (reason: unknown) => (reason instanceof Error ? reason.message : '操作失败');

  const loadSpaces = useCallback(async (initial = false) => {
    if (initial) setSpacesLoading(true);
    try {
      const [a, b] = await Promise.all([
        api<{ spaces: Space[] }>('/api/admin/memory/spaces'),
        api<{ configuration: { enabled: boolean; configured: boolean } }>('/api/admin/memory/status'),
      ]);
      setSpaces(a.spaces);
      setConfiguration(b.configuration);
    } finally {
      if (initial) setSpacesLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadSpaces(true).catch(reason => setError(errorMessage(reason)));
  }, [loadSpaces]);

  const loadMemories = useCallback(async (signal?: AbortSignal) => {
    const current = ++request.current;
    setMemories([]);
    setHasMore(false);
    if (!selected || !available) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError('');
    try {
      const base = `/api/admin/memory/spaces/${selected}/memories`;
      const result = search
        ? await api<{ memories: Memory[] }>(`${base}/search`, { method: 'POST', body: JSON.stringify({ query: search, limit: 50 }), signal })
        : await api<{ memories: Memory[]; pagination: { hasMore: boolean } }>(`${base}?page=${page}&pageSize=20`, { signal });
      if (request.current !== current) return;
      setMemories(result.memories);
      setHasMore('pagination' in result && Boolean((result.pagination as { hasMore: boolean }).hasMore));
    } catch (reason) {
      if (!signal?.aborted && request.current === current) setError(errorMessage(reason));
    } finally {
      if (request.current === current) setLoading(false);
    }
  }, [selected, available, search, page]);

  useEffect(() => {
    const abort = new AbortController();
    void loadMemories(abort.signal);
    return () => {
      abort.abort();
      ++request.current;
    };
  }, [loadMemories]);

  async function run(fn: () => Promise<void>, inDialog = false) {
    if (busy) return;
    setBusy(true);
    if (inDialog) setDialogError('');
    else setError('');
    try {
      await fn();
    } catch (reason) {
      const message = errorMessage(reason);
      if (inDialog) setDialogError(message);
      else setError(message);
    } finally {
      setBusy(false);
    }
  }

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmed = newSpaceName.trim();
    if (!trimmed) {
      setDialogError('请输入空间名称');
      return;
    }
    await run(async () => {
      const data = await api<{ space: Space; apiKey: string }>('/api/admin/memory/spaces', {
        method: 'POST',
        body: JSON.stringify({ name: trimmed }),
      });
      await loadSpaces();
      setSelected(data.space.id);
      setKey(data.apiKey);
      setNewSpaceName('');
      setCreating(false);
      setPage(1);
      setSearch('');
      setQuery('');
    }, true);
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!space || !editing) return;
    const trimmed = text.trim();
    if (!trimmed) {
      setDialogError('请输入记忆内容');
      return;
    }
    await run(async () => {
      const base = `/api/admin/memory/spaces/${space.id}/memories`;
      await api(editing === 'new' ? base : `${base}/${editing.id}`, {
        method: editing === 'new' ? 'POST' : 'PATCH',
        body: JSON.stringify(editing === 'new' ? { messages: [{ role: 'user', content: trimmed }], infer: false } : { text: trimmed }),
      });
      setEditing(null);
      await loadMemories();
    }, true);
  }

  function openCreate() {
    setNewSpaceName('');
    setDialogError('');
    setCreating(true);
  }

  function openEdit(target: Memory | 'new') {
    setText(target === 'new' ? '' : target.memory);
    setDialogError('');
    setEditing(target);
  }

  function openConfirm(next: ConfirmState) {
    setDialogError('');
    setConfirm(next);
  }

  function clearSearch() {
    setQuery('');
    setSearch('');
    setPage(1);
  }

  return (
    <section className="memory-management">
      <div className="page-title">
        <div>
          <h1>记忆管理</h1>
          <p>管理 AI 独立空间与共享空间，按接入方选择的 Key 保存和检索记忆</p>
        </div>
        <Button onClick={openCreate}>
          <Icon name="plus" size={15} />
          <span>创建共享空间</span>
        </Button>
      </div>

      {error && <p className="form-error memory-page-error" role="alert">{error}</p>}

      {configuration && !available && (
        <div className="memory-banner" role="status">
          <Icon name="info" size={16} />
          <div>
            <b>{!configuration.enabled ? '记忆服务尚未启用' : '记忆模型尚未配置完整'}</b>
            <p>
              请在「系统设置 → 记忆模型」中填写提炼模型与向量模型并启用服务。当前仍可管理共享空间与通用密钥；AI 使用自己的 API Key 首次调用记忆接口并通过权限校验后，会自动建立独立空间。
            </p>
          </div>
        </div>
      )}

      <div className="filter-panel memory-filter-panel">
        <label>
          空间类型
          <SelectField
            value={filter}
            onChange={setFilter}
            options={[
              { value: '', label: '全部类型' },
              { value: 'AI', label: 'AI 独立空间' },
              { value: 'SHARED', label: '共享空间' },
            ]}
          />
        </label>
        <label>
          空间名称
          <div className="search-input-wrap">
            <Icon name="search" size={14} className="search-icon" />
            <input
              className="role-search-input"
              value={keyword}
              onChange={event => setKeyword(event.target.value)}
              placeholder="搜索空间名称或 ID"
            />
            {keyword && (
              <button type="button" className="search-clear" onClick={() => setKeyword('')} aria-label="清空搜索">
                <Icon name="close" size={13} />
              </button>
            )}
          </div>
        </label>
        <div className="filter-actions-group">
          {hasSpaceFilter && (
            <Button type="button" variant="secondary" disabled={busy} onClick={() => { setFilter(''); setKeyword(''); }}>
              重置
            </Button>
          )}
          <Button type="button" variant="secondary" disabled={busy} onClick={() => void run(() => loadSpaces())}>
            <Icon name="refresh" size={14} />
            <span>刷新</span>
          </Button>
        </div>
      </div>

      <div className="memory-layout">
        <aside className="panel memory-spaces-panel" aria-label="记忆空间列表">
          <div className="memory-spaces-head">
            <b>记忆空间</b>
            <span>{hasSpaceFilter ? `${filteredSpaces.length} / ${spaces.length}` : `共 ${spaces.length} 个`}</span>
          </div>
          <div className="memory-spaces-list">
            {spacesLoading ? (
              <div className="loading compact" role="status">正在加载记忆空间…</div>
            ) : !spaces.length ? (
              <div className="memory-empty-block">
                <b>暂无记忆空间</b>
                <p>创建共享空间获取通用 Key，或等待 AI 首次调用记忆接口时自动建立独立空间。</p>
                <Button size="sm" variant="outlineBlue" onClick={openCreate}>创建共享空间</Button>
              </div>
            ) : !filteredSpaces.length ? (
              <div className="memory-empty-block">
                <b>没有匹配的空间</b>
                <p>请调整空间类型或清空名称关键词。</p>
                <Button size="sm" variant="secondary" onClick={() => { setFilter(''); setKeyword(''); }}>重置筛选</Button>
              </div>
            ) : (
              filteredSpaces.map(s => {
                const scopeText = s.projectId ? (projectMap.get(s.projectId) ?? s.projectId) : '跨项目共享';
                return (
                  <button
                    type="button"
                    className={`memory-space${s.id === selected ? ' selected' : ''}`}
                    key={s.id}
                    disabled={busy}
                    onClick={() => {
                      setSelected(s.id);
                      setKey('');
                      setQuery('');
                      setSearch('');
                      setPage(1);
                      setError('');
                    }}
                  >
                    <div className="memory-space-top">
                      <strong title={s.name}>{s.name}</strong>
                      <span className={`status ${s.status === 'ACTIVE' ? 'processing' : 'closed_timeout'}`}>
                        {s.status === 'ACTIVE' ? '启用' : '停用'}
                      </span>
                    </div>
                    <div className="memory-space-meta">
                      <span className={`role-badge compact ${s.kind === 'AI' ? 'robot' : 'agent'}`}>
                        {s.kind === 'AI' ? 'AI 独立' : '共享空间'}
                      </span>
                      <small title={scopeText}>{scopeText}</small>
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </aside>

        <div className="panel memory-content-panel">
          {!space ? (
            <div className="memory-empty-block large">
              <b>选择左侧空间查看详情</b>
              <p>选中 AI 独立空间或共享空间后，可查看空间 ID、管理通用接入密钥，以及浏览、搜索、添加、编辑和删除记忆。</p>
            </div>
          ) : (
            <div className="memory-content">
              <div className="memory-space-head">
                <div className="memory-space-title">
                  <div className="memory-space-title-row">
                    <h2>{space.name}</h2>
                    <span className={`role-badge compact ${space.kind === 'AI' ? 'robot' : 'agent'}`}>
                      {space.kind === 'AI' ? 'AI 独立空间' : '共享空间'}
                    </span>
                    <span className={`status ${space.status === 'ACTIVE' ? 'processing' : 'closed_timeout'}`}>
                      {space.status === 'ACTIVE' ? '已启用' : '已停用'}
                    </span>
                  </div>
                  <div className="memory-id-row">
                    <span>空间 ID</span>
                    <code title={space.id}>{space.id}</code>
                    {copy(space.id)}
                  </div>
                </div>
                <div className="memory-actions">
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={busy}
                    onClick={() => void run(async () => {
                      await api(`/api/admin/memory/spaces/${space.id}`, {
                        method: 'PATCH',
                        body: JSON.stringify({ status: space.status === 'ACTIVE' ? 'DISABLED' : 'ACTIVE' }),
                      });
                      await loadSpaces();
                    })}
                  >
                    {space.status === 'ACTIVE' ? '停用空间' : '启用空间'}
                  </Button>
                </div>
              </div>

              {space.kind === 'AI' ? (
                <div className="memory-info-box">
                  <Icon name="key" size={15} />
                  <p>使用该 AI 账号现有的 API Key 访问此独立空间。密钥重置和账号停用请在「账号管理」中操作，重置密钥或停用账号均保留既有记忆。</p>
                </div>
              ) : (
                <div className="memory-key-card">
                  <div className="memory-key-head">
                    <div className="memory-key-meta">
                      <span>通用 API Key</span>
                      <code className={space.hasKey ? '' : 'revoked'}>
                        {space.hasKey ? `${space.keyPrefix}…` : '已撤销'}
                      </code>
                    </div>
                    <div className="memory-actions">
                      {space.hasKey && (
                        <Button
                          variant="secondary"
                          size="sm"
                          disabled={busy}
                          onClick={() => void run(async () => {
                            const data = await api<{ apiKey: string }>(`/api/admin/memory/spaces/${space.id}/key`);
                            setKey(data.apiKey);
                          })}
                        >
                          查看 Key
                        </Button>
                      )}
                      <Button
                        variant="secondary"
                        size="sm"
                        disabled={busy}
                        onClick={() => openConfirm({
                          title: space.hasKey ? '重置通用 Key' : '生成通用 Key',
                          summary: space.hasKey ? `确定重置「${space.name}」的通用 Key？` : `确定为「${space.name}」重新生成通用 Key？`,
                          detail: space.hasKey ? '重置后原 Key 立即失效，接入程序需更换新 Key；空间与已保存记忆不受影响。' : '生成后可使用新 Key 访问此共享空间，原有记忆继续保留。',
                          confirmLabel: space.hasKey ? '确认重置' : '确认生成',
                          danger: space.hasKey,
                          run: async () => {
                            const data = await api<{ apiKey: string }>(`/api/admin/memory/spaces/${space.id}/key/reset`, { method: 'POST' });
                            setKey(data.apiKey);
                            await loadSpaces();
                          },
                        })}
                      >
                        {space.hasKey ? '重置 Key' : '生成 Key'}
                      </Button>
                      {space.hasKey && (
                        <Button
                          variant="danger"
                          size="sm"
                          disabled={busy}
                          onClick={() => openConfirm({
                            title: '撤销通用 Key',
                            summary: `确定撤销「${space.name}」的通用 Key？`,
                            detail: '撤销后所有使用此 Key 的程序均无法继续访问该空间，但空间和已保存记忆将继续保留，后续可随时重新生成。',
                            confirmLabel: '确认撤销',
                            danger: true,
                            run: async () => {
                              await api(`/api/admin/memory/spaces/${space.id}/key`, { method: 'DELETE' });
                              setKey('');
                              await loadSpaces();
                            },
                          })}
                        >
                          撤销 Key
                        </Button>
                      )}
                    </div>
                  </div>
                  {key && (
                    <div className="api-key-banner memory-key-banner">
                      <div className="banner-title">
                        <div className="banner-icon"><Icon name="key" size={16} /></div>
                        <div>
                          <b>通用记忆 Key（请妥善保管）</b>
                          <span>请求头携带 x-api-key 即可读写此共享空间</span>
                        </div>
                      </div>
                      <code>{key}</code>
                      <div className="memory-key-banner-ops">
                        {copy(key)}
                        <Button type="button" size="sm" variant="secondary" onClick={() => setKey('')}>隐藏</Button>
                      </div>
                    </div>
                  )}
                </div>
              )}

              <form
                className="memory-search-toolbar"
                onSubmit={event => {
                  event.preventDefault();
                  setSearch(query.trim());
                  setPage(1);
                }}
              >
                <div className="search-input-wrap memory-search-input">
                  <Icon name="search" size={14} className="search-icon" />
                  <input
                    className="role-search-input"
                    aria-label="搜索记忆"
                    value={query}
                    onChange={event => setQuery(event.target.value)}
                    placeholder={available ? '输入自然语言问题搜索相关记忆…' : '配置并启用记忆模型后支持语义搜索'}
                    disabled={!available}
                  />
                  {query && available && (
                    <button type="button" className="search-clear" onClick={clearSearch} aria-label="清空记忆搜索">
                      <Icon name="close" size={13} />
                    </button>
                  )}
                </div>
                <div className="memory-toolbar-actions">
                  <Button type="submit" variant="secondary" disabled={!available || busy || loading || !query.trim()}>搜索</Button>
                  <Button type="button" disabled={!available || busy} onClick={() => openEdit('new')}>
                    <Icon name="plus" size={14} />
                    <span>添加记忆</span>
                  </Button>
                </div>
              </form>

              {search && available && (
                <div className="memory-search-status">
                  <span>语义搜索“<b>{search}</b>” · 找到 {memories.length} 条结果</span>
                  <button type="button" className="table-op-btn" onClick={clearSearch}>返回全部列表</button>
                </div>
              )}

              {loading ? (
                <div className="loading compact" role="status">正在加载记忆…</div>
              ) : !available ? (
                <div className="memory-empty-block">
                  <b>配置模型后可查看和管理记忆</b>
                  <p>当前尚未启用或未配置完整模型，请前往「系统设置 → 记忆模型」完成配置。</p>
                </div>
              ) : !memories.length ? (
                search ? (
                  <div className="memory-empty-block">
                    <b>未找到相关记忆</b>
                    <p>没有匹配“{search}”的记忆内容，可尝试换个问法或返回完整列表。</p>
                    <Button size="sm" variant="secondary" onClick={clearSearch}>查看全部记忆</Button>
                  </div>
                ) : (
                  <div className="memory-empty-block">
                    <b>此空间暂无记忆</b>
                    <p>空间存在不代表已保存内容。可点击下方按钮手动写入原文记忆，或由接入方通过记忆接口保存。</p>
                    <Button size="sm" variant="outlineBlue" onClick={() => openEdit('new')}>
                      <Icon name="plus" size={14} />
                      <span>添加记忆</span>
                    </Button>
                  </div>
                )
              ) : (
                <div className="memory-records">
                  {memories.map(m => {
                    const metaEntries = Object.keys(m.metadata ?? {});
                    const timeText = formatMemoryTime(m.updatedAt || m.createdAt);
                    return (
                      <article className="memory-record" key={m.id}>
                        <p className="memory-record-text">{m.memory}</p>
                        {metaEntries.length > 0 && (
                          <details className="memory-metadata">
                            <summary>自定义数据（{metaEntries.length} 项）</summary>
                            <pre>{JSON.stringify(m.metadata, null, 2)}</pre>
                          </details>
                        )}
                        <div className="memory-record-foot">
                          <div className="memory-record-meta">
                            <code title={m.id}>{m.id}</code>
                            {typeof m.score === 'number' && (
                              <span className="memory-score">相关度 {m.score.toFixed(2)}</span>
                            )}
                            {timeText && <time>{timeText}</time>}
                          </div>
                          <div className="table-op-group">
                            <button type="button" className="table-op-btn" disabled={busy} onClick={() => openEdit(m)}>编辑</button>
                            <button
                              type="button"
                              className="table-op-btn danger-text"
                              disabled={busy}
                              onClick={() => openConfirm({
                                title: '删除记忆',
                                summary: '确定删除这条记忆？',
                                detail: '删除后无法通过记忆接口恢复，请确认是否继续。',
                                confirmLabel: '确认删除',
                                danger: true,
                                run: async () => {
                                  await api(`/api/admin/memory/spaces/${space.id}/memories/${m.id}`, { method: 'DELETE' });
                                  await loadMemories();
                                },
                              })}
                            >
                              删除
                            </button>
                          </div>
                        </div>
                      </article>
                    );
                  })}
                </div>
              )}

              {!search && available && (memories.length > 0 || page > 1) && (
                <div className="memory-pagination">
                  <span className="memory-pagination-info">第 {page} 页 · 每页 20 条</span>
                  <div className="memory-actions">
                    <Button variant="secondary" size="sm" disabled={page === 1 || loading || busy} onClick={() => setPage(p => p - 1)}>
                      上一页
                    </Button>
                    <Button variant="secondary" size="sm" disabled={!hasMore || page >= 200 || loading || busy} onClick={() => setPage(p => p + 1)}>
                      下一页
                    </Button>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {creating && (
        <Dialog error={dialogError} title="创建共享记忆空间" close={() => { if (!busy) setCreating(false); }}>
          <form onSubmit={create} className="modal-form memory-dialog-form">
            <label>
              <span><i>*</i>空间名称</span>
              <input
                name="name"
                value={newSpaceName}
                onChange={event => setNewSpaceName(event.target.value)}
                placeholder="例如：生产运维共享知识库"
                required
                maxLength={100}
                disabled={busy}
                autoFocus
              />
            </label>
            <p className="form-hint">创建后将生成一把通用 API Key。多个 AI 或外部程序使用同一把 Key，即可共同读写此共享空间，不会额外建立 AI 独立空间。</p>
            <div className="modal-actions">
              <Button type="button" variant="secondary" disabled={busy} onClick={() => setCreating(false)}>取消</Button>
              <Button type="submit" disabled={busy || !newSpaceName.trim()}>{busy ? '创建中…' : '确认创建'}</Button>
            </div>
          </form>
        </Dialog>
      )}

      {editing && (
        <Dialog error={dialogError} title={editing === 'new' ? '添加记忆' : '编辑记忆'} close={() => { if (!busy) setEditing(null); }} wide>
          <form onSubmit={save} className="modal-form memory-dialog-form">
            <label>
              <div className="memory-label-row">
                <span><i>*</i>记忆内容</span>
                <small>{text.length} / 10000</small>
              </div>
              <textarea
                value={text}
                onChange={event => setText(event.target.value)}
                placeholder="输入需要保存的明确记忆内容"
                required
                maxLength={10000}
                rows={7}
                disabled={busy}
                autoFocus
              />
            </label>
            <p className="form-hint">此处直接保存明确的原文内容；如需由提炼模型自动整理，请通过记忆写入接口并传 infer=true。</p>
            <div className="modal-actions">
              <Button type="button" variant="secondary" disabled={busy} onClick={() => setEditing(null)}>取消</Button>
              <Button type="submit" disabled={busy || !text.trim()}>{busy ? '保存中…' : '保存'}</Button>
            </div>
          </form>
        </Dialog>
      )}

      {confirm && (
        <Dialog error={dialogError} title={confirm.title} close={() => { if (!busy) setConfirm(null); }}>
          <div className="modal-form memory-dialog-form">
            <div className="confirm-dialog-body">
              {confirm.danger && <span className="danger-orbit"><span className="danger-core">!</span></span>}
              <div>
                <strong>{confirm.summary}</strong>
                <p className="confirm-copy">{confirm.detail}</p>
              </div>
            </div>
            <div className="modal-actions">
              <Button type="button" variant="secondary" disabled={busy} onClick={() => setConfirm(null)}>取消</Button>
              <Button
                type="button"
                variant={confirm.danger ? 'danger' : 'primary'}
                disabled={busy}
                onClick={() => void run(async () => { await confirm.run(); setConfirm(null); }, true)}
              >
                {busy ? '处理中…' : confirm.confirmLabel}
              </Button>
            </div>
          </div>
        </Dialog>
      )}
    </section>
  );
}
