import { useEffect, useState, type FormEvent } from 'react';
import { api } from './api';
import { Button, Icon, SelectField } from './ui';
import './memory-settings.css';

interface Model {
  provider?: string;
  model: string;
  baseUrl: string;
  hasApiKey: boolean;
}
interface Settings {
  enabled: boolean;
  configured: boolean;
  source: string;
  updatedAt: string | null;
  embeddingLocked: boolean;
  llm: Model;
  embedding: Model & { dimensions: number | null };
}
interface Provider { value: string; label: string; baseUrl: string; models: string[] }

function formatSavedTime(value: string | null) {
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

export function MemorySettings() {
  const [saved, setSaved] = useState<Settings | null>(null);
  const [draft, setDraft] = useState<Settings | null>(null);
  const [providers, setProviders] = useState<Provider[]>([]);
  const [embeddingProviders, setEmbeddingProviders] = useState<Provider[]>([]);
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [keys, setKeys] = useState({ llm: '', embedding: '' });
  const [clear, setClear] = useState({ llm: false, embedding: false });
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    void api<{ settings: Settings; providers: Provider[]; embeddingProviders: Provider[] }>('/api/admin/memory/settings', { signal: controller.signal })
      .then(data => {
        setSaved(data.settings);
        setDraft(data.settings);
        setProviders(data.providers);
        setEmbeddingProviders(data.embeddingProviders);
      })
      .catch(reason => {
        if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : '加载记忆模型配置失败');
      });
    return () => controller.abort();
  }, []);

  function resetSecrets() {
    setKeys({ llm: '', embedding: '' });
    setClear({ llm: false, embedding: false });
  }
  function edit() {
    setDraft(saved);
    resetSecrets();
    setError('');
    setNotice('');
    setEditing(true);
  }
  function cancel() {
    setDraft(saved);
    resetSecrets();
    setError('');
    setEditing(false);
  }
  function field(group: 'llm' | 'embedding', name: 'model' | 'baseUrl', value: string) {
    setDraft(current => current && ({ ...current, [group]: { ...current[group], [name]: value } }));
  }
  function selectProvider(group: 'llm' | 'embedding', value: string) {
    const preset = (group === 'embedding' ? embeddingProviders : providers).find(p => p.value === value);
    const original = value === (saved?.[group].provider ?? 'openai');
    setDraft(current => current && ({ ...current, [group]: { ...current[group], provider: value,
      model: original ? saved![group].model : '', baseUrl: original ? saved![group].baseUrl : preset?.baseUrl ?? '',
      ...(group === 'embedding' ? { dimensions: original ? saved!.embedding.dimensions : null } : {}) } }));
    setKeys(current => ({ ...current, [group]: '' })); setClear(current => ({ ...current, [group]: false }));
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!draft || saving) return;
    setSaving(true);
    setError('');
    setNotice('');
    try {
      const model = (group: 'llm' | 'embedding') => ({
        model: draft[group].model,
        baseUrl: draft[group].baseUrl,
        provider: draft[group].provider ?? 'openai',
        ...(clear[group] ? { apiKey: null } : keys[group].trim() ? { apiKey: keys[group].trim() } : {}),
      });
      const result = await api<{ settings: Settings }>('/api/admin/memory/settings', {
        method: 'PATCH',
        body: JSON.stringify({
          enabled: draft.enabled,
          llm: model('llm'),
          embedding: { ...model('embedding'), dimensions: draft.embedding.dimensions },
        }),
      });
      setSaved(result.settings);
      setDraft(result.settings);
      resetSecrets();
      setEditing(false);
      setNotice('记忆模型配置已保存，新请求将立即使用新配置，无需重启服务。');
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '保存失败');
    } finally {
      setSaving(false);
    }
  }

  const savedTime = formatSavedTime(saved?.updatedAt ?? null);

  return (
    <section className="settings-card memory-model-settings">
      <div className="settings-card-head">
        <div>
          <h3>记忆模型</h3>
          <p>配置记忆服务开关、提炼模型和向量模型，支持兼容 OpenAI API 的模型服务；保存后新请求立即生效</p>
        </div>
        {!editing && saved && (
          <Button variant="secondary" size="sm" onClick={edit}>编辑记忆模型</Button>
        )}
      </div>

      {error && <p className="form-error" role="alert">{error}</p>}
      {notice && <div className="settings-banner success" role="status">{notice}</div>}

      {!saved || !draft ? (
        !error && <div className="loading compact" role="status">正在加载记忆模型配置…</div>
      ) : !editing ? (
        <>
          <div className="memory-status-strip">
            <div className="memory-status-item">
              <span>记忆服务</span>
              <div>
                <span className={`status ${saved.enabled ? 'processing' : 'closed_timeout'}`}>
                  {saved.enabled ? '已启用' : '未启用'}
                </span>
              </div>
            </div>
            <div className="memory-status-item">
              <span>配置状态</span>
              <div>
                <span className="settings-muted-tag">{saved.configured ? '配置已填写' : '待完善'}</span>
                {savedTime && <small>更新于 {savedTime}</small>}
              </div>
            </div>
          </div>

          <div className="memory-model-grid">
            {(['llm', 'embedding'] as const).map(group => {
              const isEmbedding = group === 'embedding';
              const providerPreset = (isEmbedding ? embeddingProviders : providers).find(p => p.value === (saved[group].provider ?? 'openai'));
              return (
                <div className="memory-model-summary" key={group}>
                  <div className="memory-model-summary-head">
                    <div>
                      <h4>{isEmbedding ? '向量模型' : '提炼模型'}</h4>
                      <p>{isEmbedding ? '将内容转换为向量，用于语义检索与原文保存' : '从输入对话中整理需要长期保留的记忆'}</p>
                    </div>
                    {isEmbedding && saved.embeddingLocked && (
                      <span className="memory-lock-badge" title="已有记忆时不可修改向量模型身份">
                        <Icon name="lock" size={11} />
                        <span>已锁定</span>
                      </span>
                    )}
                  </div>
                  <dl>
                    <div><dt>服务商</dt><dd>{providerPreset?.label ?? 'OpenAI / 兼容接口'}</dd></div>
                    <div>
                      <dt>模型名称</dt>
                      <dd className={saved[group].model ? '' : 'is-empty'}>
                        {saved[group].model || '未填写'}
                      </dd>
                    </div>
                    <div>
                      <dt>接口地址</dt>
                      <dd className={saved[group].baseUrl ? '' : 'is-empty'}>
                        {saved[group].baseUrl || providerPreset?.baseUrl || 'OpenAI 默认地址'}
                      </dd>
                    </div>
                    <div>
                      <dt>API Key</dt>
                      <dd>
                        <span className={`memory-secret-tag${saved[group].hasApiKey ? ' is-set' : ''}`}>
                          {saved[group].hasApiKey ? '已设置（不回显原值）' : '未设置'}
                        </span>
                      </dd>
                    </div>
                    {isEmbedding && (
                      <div>
                        <dt>向量维度</dt>
                        <dd className={saved.embedding.dimensions !== null ? '' : 'is-empty'}>
                          {saved.embedding.dimensions ?? '自动识别'}
                        </dd>
                      </div>
                    )}
                  </dl>
                </div>
              );
            })}
          </div>

          <p className="memory-model-help">
            {saved.configured
              ? '“配置已填写”仅表示已保存必要字段，不代表已验证模型连通性；模型密钥加密保存，页面不回显原值。'
              : '可先保存配置草稿；提炼模型与向量模型配置完整并启用后，记忆读写与搜索即可生效。'}
          </p>
        </>
      ) : (
        <form onSubmit={save} className="memory-model-form">
          <label className="memory-enable-box">
            <input
              type="checkbox"
              checked={draft.enabled}
              disabled={saving}
              onChange={event => setDraft({ ...draft, enabled: event.target.checked })}
            />
            <div>
              <b>启用记忆服务</b>
              <span>开启后，AI 与通用记忆 Key 即可调用记忆接口；关闭时记忆接口返回未启用提示</span>
            </div>
          </label>

          {saved.embeddingLocked && (
            <div className="memory-lock-notice" role="note">
              <Icon name="lock" size={14} />
              <span>已有记忆数据时，向量模型的服务商、模型名称、接口地址与维度已锁定，更换前需先迁移数据；仍可更新向量模型 API Key 和提炼模型。</span>
            </div>
          )}

          <div className="memory-model-grid">
            {(['llm', 'embedding'] as const).map(group => {
              const isEmbedding = group === 'embedding';
              const title = isEmbedding ? '向量模型' : '提炼模型';
              const locked = isEmbedding && saved.embeddingLocked;
              const choices = isEmbedding ? embeddingProviders : providers;
              const providerPreset = choices.find(p => p.value === (draft[group].provider ?? 'openai'));
              const providerChanged = (draft[group].provider ?? 'openai') !== (saved[group].provider ?? 'openai');
              const hasStoredKey = saved[group].hasApiKey && !providerChanged;
              return (
                <fieldset key={group} disabled={saving}>
                  <div className="memory-fieldset-head">
                    <div>
                      <h4>{title}</h4>
                      <p className="memory-model-help">{isEmbedding ? '用于原文保存、记忆搜索和内容更新' : '从输入内容中整理需要保存的记忆'}</p>
                    </div>
                    {locked && (
                      <span className="memory-lock-badge">
                        <Icon name="lock" size={11} />
                        <span>已锁定</span>
                      </span>
                    )}
                  </div>

                  <label><span>服务商</span><SelectField ariaLabel={`${title}服务商`} value={draft[group].provider ?? 'openai'} onChange={value => selectProvider(group, value)} options={choices.map(p => ({ value: p.value, label: p.label }))} disabled={saving || locked} /></label>
                  {providerChanged && <p className="memory-field-hint">切换服务商后需填写对应模型和 API Key，旧服务商的密钥不会沿用。</p>}
                  <label>
                    <span>模型名称</span>
                    <input
                      aria-label={`${title}名称`}
                      value={draft[group].model}
                      maxLength={200}
                      disabled={locked}
                      placeholder={`例如：${providerPreset?.models[0] ?? '模型 API ID'}`}
                      onChange={event => field(group, 'model', event.target.value)}
                    />
                  </label>

                  <label>
                    <span>接口地址</span>
                    <input
                      aria-label={`${title}接口地址`}
                      type="url"
                      value={draft[group].baseUrl}
                      maxLength={2000}
                      disabled={locked}
                      placeholder={providerPreset?.baseUrl}
                      onChange={event => field(group, 'baseUrl', event.target.value)}
                    />
                    <small className="memory-field-hint">留空使用 {providerPreset?.label ?? '所选服务商'} 默认地址，也可填写兼容接口地址。</small>
                  </label>

                  <label>
                    <div className="memory-key-label-row">
                      <span>API Key</span>
                      <small className={`memory-secret-tag${hasStoredKey ? ' is-set' : ''}`}>
                        {hasStoredKey ? '已设置' : '未设置'}
                      </small>
                    </div>
                    <input
                      aria-label={`${title} API Key`}
                      type="password"
                      autoComplete="new-password"
                      value={keys[group]}
                      maxLength={4096}
                      disabled={clear[group]}
                      placeholder={clear[group] ? '保存后将清除已保存的密钥' : hasStoredKey ? '已设置，留空表示保留原密钥' : '填写模型服务 API Key'}
                      onChange={event => setKeys({ ...keys, [group]: event.target.value })}
                    />
                  </label>

                  {hasStoredKey && (
                    <label className="memory-model-toggle">
                      <input
                        type="checkbox"
                        checked={clear[group]}
                        onChange={event => {
                          const checked = event.target.checked;
                          setClear({ ...clear, [group]: checked });
                          if (checked) setKeys({ ...keys, [group]: '' });
                        }}
                      />
                      <span>清除{title}已保存的密钥</span>
                    </label>
                  )}

                  {isEmbedding && (
                    <label>
                      <span>向量维度（可选）</span>
                      <input
                        aria-label="向量维度"
                        type="number"
                        min={1}
                        max={32768}
                        disabled={locked}
                        value={draft.embedding.dimensions ?? ''}
                        placeholder="留空自动识别"
                        onChange={event => setDraft({
                          ...draft,
                          embedding: { ...draft.embedding, dimensions: event.target.value ? Number(event.target.value) : null },
                        })}
                      />
                      <small className="memory-field-hint">仅在模型支持自定义维度时填写；留空使用模型默认维度。</small>
                    </label>
                  )}
                </fieldset>
              );
            })}
          </div>

          <p className="memory-model-help">
            密钥加密保存，页面不回显原值。同一服务商下留空保留原密钥，勾选“清除”才会删除；切换服务商会清除该模型的旧密钥。提炼模型和向量模型可使用不同服务商。无需鉴权的本地模型可将 API Key 留空。保存后新请求立即生效，无需重启；配置已填写不代表模型已连通。
          </p>

          <div className="modal-actions memory-model-actions">
            <Button type="button" variant="secondary" disabled={saving} onClick={cancel}>取消</Button>
            <Button type="submit" disabled={saving}>{saving ? '正在保存…' : '保存记忆配置'}</Button>
          </div>
        </form>
      )}
    </section>
  );
}
