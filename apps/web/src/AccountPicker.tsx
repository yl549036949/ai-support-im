import { useEffect, useId, useState } from 'react';
import { api } from './api';
import { Avatar } from './AccountSettings';
import { Button, Icon, SelectField } from './ui';
import type { AccountDirectoryPage, DirectoryAccount } from './types';

/** Both collaboration dialogs use the same server-paged directory and selection behavior. */
export function AccountPicker({ endpoint, label, emptyText, value, onChange, disabled = false }: {
  endpoint: string; label: string; emptyText: string; value: DirectoryAccount | null;
  onChange: (account: DirectoryAccount) => void; disabled?: boolean;
}) {
  const radioName = useId();
  const searchId = useId();
  const [query, setQuery] = useState({ keyword: '', page: 1, pageSize: 10 });
  const [retry, setRetry] = useState(0);
  const requestKey = JSON.stringify([endpoint, query, retry]);
  const [result, setResult] = useState<{ key: string; data?: AccountDirectoryPage; error?: string }>({ key: '' });
  const loading = result.key !== requestKey;
  const data = !loading ? result.data : undefined;

  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    const timer = window.setTimeout(() => {
      const [path, search] = endpoint.split('?');
      const parameters = new URLSearchParams(search);
      parameters.set('keyword', query.keyword);
      parameters.set('page', String(query.page));
      parameters.set('pageSize', String(query.pageSize));
      void api<AccountDirectoryPage>(`${path}?${parameters}`, { signal: controller.signal })
        .then(nextData => { if (active) setResult({ key: requestKey, data: nextData }); })
        .catch(error => { if (active) setResult({ key: requestKey, error: error instanceof Error ? error.message : '读取账号失败' }); });
    }, 200);
    return () => { active = false; controller.abort(); window.clearTimeout(timer); };
  }, [endpoint, query, requestKey]);

  const pagination = data?.pagination;
  const footerPagination = pagination ?? (!result.error ? result.data?.pagination : undefined);
  const rangeTitle = footerPagination && footerPagination.total > 0
    ? `当前第 ${(footerPagination.page - 1) * footerPagination.pageSize + 1}–${Math.min(footerPagination.page * footerPagination.pageSize, footerPagination.total)} 条，共 ${footerPagination.total} 条`
    : '共 0 条';

  return (
    <div className="account-picker">
      <div className="account-picker-header">
        <label className="collaboration-field-label" htmlFor={searchId}><i>*</i>{label}</label>
        <span className="account-picker-hint">支持账号、昵称或说明搜索</span>
      </div>

      <div className={`account-picker-summary${value ? ' selected' : ''}`} aria-live="polite">
        {value ? (
          <>
            <Avatar small name={value.displayName} url={value.avatarUrl} color={value.avatarColor} />
            <div className="account-picker-summary-text">
              <b>已选：{value.displayName}</b>
              <span>{value.role === 'ROBOT' ? 'AI' : '企业成员'} · {value.username}</span>
            </div>
            <span className="account-picker-summary-badge"><Icon name="check" size={12} />已选中</span>
          </>
        ) : (
          <span className="account-picker-summary-empty">未选择{label}，点击下方账号即可选中（翻页或搜索后保留当前选择）</span>
        )}
      </div>

      <div className="search-input-wrap account-picker-search-wrap">
        <Icon name="search" size={14} className="search-icon" />
        <input
          id={searchId}
          className="account-picker-search"
          value={query.keyword}
          maxLength={200}
          disabled={disabled}
          onKeyDown={event => { if (event.key === 'Enter') event.preventDefault(); }}
          onChange={event => setQuery(current => ({ ...current, keyword: event.target.value, page: 1 }))}
          placeholder="搜索账号、昵称或说明"
        />
        {query.keyword && (
          <button
            type="button"
            className="search-clear"
            disabled={disabled}
            aria-label="清空搜索"
            onClick={() => setQuery(current => ({ ...current, keyword: '', page: 1 }))}
          >
            <Icon name="close" size={13} />
          </button>
        )}
      </div>

      <div className="account-picker-box">
        <div className="account-picker-list" role="radiogroup" aria-label={`选择${label}`} aria-busy={loading}>
          {loading ? (
            <div className="account-picker-state">
              <span className="account-picker-spinner" aria-hidden="true" />
              <span>正在加载{label}列表…</span>
            </div>
          ) : result.error ? (
            <div className="account-picker-state error" role="alert">
              <p>{result.error}</p>
              <Button type="button" variant="secondary" size="sm" disabled={disabled} onClick={() => setRetry(current => current + 1)}>
                <Icon name="refresh" size={13} />重试
              </Button>
            </div>
          ) : !data?.accounts.length ? (
            <div className="account-picker-state empty">
              <p>{query.keyword ? '未找到匹配账号，请调整搜索关键词或清空条件。' : emptyText}</p>
              {query.keyword && (
                <Button type="button" variant="secondary" size="sm" disabled={disabled} onClick={() => setQuery(current => ({ ...current, keyword: '', page: 1 }))}>
                  清空搜索
                </Button>
              )}
            </div>
          ) : (
            data.accounts.map(account => {
              const selected = value?.id === account.id;
              return (
                <label
                  key={account.id}
                  className={`account-option${selected ? ' selected' : ''}${disabled || loading ? ' disabled' : ''}`}
                >
                  <input
                    className="account-option-radio"
                    type="radio"
                    name={radioName}
                    value={account.id}
                    checked={selected}
                    disabled={disabled || loading}
                    onChange={() => onChange(account)}
                  />
                  <Avatar small name={account.displayName} url={account.avatarUrl} color={account.avatarColor} />
                  <div className="account-option-body">
                    <div className="account-option-top">
                      <b title={account.displayName}>{account.displayName}</b>
                      {account.roleInfo && <small title={account.roleInfo.description}>{account.roleInfo.name}</small>}
                      <span className={`role-badge compact ${account.role === 'ROBOT' ? 'robot' : 'agent'}`}>
                        {account.role === 'ROBOT' ? 'AI' : '企业成员'}
                      </span>
                      <code className="account-option-username" title={account.username}>{account.username}</code>
                    </div>
                    <p className={`account-option-desc${!account.description ? ' is-empty' : ''}`} title={account.description || undefined}>
                      {account.description || '暂无账号说明'}
                    </p>
                  </div>
                  {selected && (
                    <span className="account-option-check" aria-hidden="true">
                      <Icon name="check" size={14} />
                    </span>
                  )}
                </label>
              );
            })
          )}
        </div>

        <nav className="account-picker-pagination" aria-label={`${label}列表分页`}>
          <span className="agent-pagination-total" title={rangeTitle}>
            {result.error ? '加载失败' : footerPagination ? `共 ${footerPagination.total} 条` : '正在加载…'}
          </span>
          <div className="agent-pagination-right">
            <SelectField
              value={String(query.pageSize)}
              disabled={disabled || loading}
              ariaLabel={`${label}每页数量`}
              onChange={nextSize => setQuery(current => ({ ...current, pageSize: Number(nextSize), page: 1 }))}
              options={[10, 20, 50].map(size => ({ value: String(size), label: `${size} 条/页` }))}
            />
            <div className="agent-pagination-controls">
              {footerPagination && footerPagination.page > 1 && (
                <button
                  type="button"
                  disabled={disabled || loading || !pagination}
                  onClick={() => pagination && setQuery(current => ({ ...current, page: pagination.page - 1 }))}
                  title="上一页"
                  aria-label={`上一页${label}`}
                >
                  <Icon name="arrowLeft" size={13} />
                </button>
              )}
              <span aria-live="polite">{footerPagination ? `${footerPagination.page}/${footerPagination.totalPages}` : '--'}</span>
              {footerPagination && footerPagination.page < footerPagination.totalPages && (
                <button
                  type="button"
                  disabled={disabled || loading || !pagination}
                  onClick={() => pagination && setQuery(current => ({ ...current, page: pagination.page + 1 }))}
                  title="下一页"
                  aria-label={`下一页${label}`}
                >
                  <Icon name="arrowRight" size={13} />
                </button>
              )}
            </div>
          </div>
        </nav>
      </div>
    </div>
  );
}
