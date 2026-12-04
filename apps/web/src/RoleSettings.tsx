import { useState, type FormEvent, type ReactNode } from 'react';
import { api } from './api';
import { Button, Icon, SelectField } from './ui';
import type { PermissionRole, PermissionDefinition } from './types';

export function RoleField({ roles, roleType, defaultValue }: { roles: PermissionRole[]; roleType: 'MEMBER' | 'AI'; defaultValue?: string | null }) {
  const available = roles.filter(role => role.roleType === roleType);
  const selected = defaultValue ?? available.find(role => role.isDefault)?.id ?? available[0]?.id ?? '';
  return (
    <label>
      <span><i>*</i>角色</span>
      <SelectField
        key={roleType}
        name="roleId"
        defaultValue={selected}
        options={available.length ? available.map(role => ({ value: role.id, label: role.name })) : [{ value: '', label: '正在加载角色…' }]}
      />
    </label>
  );
}

function Dialog({ title, children, onClose }: { title: string; children: ReactNode; onClose: () => void }) {
  return (
    <div className="modal-backdrop" onMouseDown={event => { if (event.target === event.currentTarget) onClose(); }}>
      <div className="modal modal-wide" role="dialog" aria-modal="true" aria-label={title}>
        <div className="modal-head">
          <h3>{title}</h3>
          <button type="button" aria-label="关闭弹窗" onClick={onClose}>
            <Icon name="close" size={18} />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

const PERMISSION_GROUPS: Record<'MEMBER' | 'AI', ReadonlyArray<{ title: string; keys: readonly string[] }>> = {
  MEMBER: [
    { title: '工单查看与记录', keys: ['public.read', 'ticket.read', 'history.read'] },
    { title: '工单处理与发起', keys: ['chat.accept', 'chat.reply', 'approval.accept', 'approval.decide', 'ticket.create'] },
    { title: '流转与结束', keys: ['transfer.member', 'transfer.ai', 'ticket.release', 'ticket.close'] },
    { title: '文件传输', keys: ['file.send', 'file.download'] },
  ],
  AI: [
    { title: '目录检索', keys: ['directory.member', 'directory.ai'] },
    { title: '发起工单', keys: ['chat.create.public', 'chat.create.member', 'chat.create.ai', 'approval.create.public', 'approval.create.member', 'approval.create.ai'] },
    { title: '接收与处理', keys: ['chat.receive', 'approval.receive', 'ai.read', 'ai.reply', 'ai.context', 'ai.decide', 'ai.close'] },
    { title: '文件传输', keys: ['file.send', 'file.download'] },
    { title: '记忆访问', keys: ['memory.read', 'memory.write'] },
  ],
};

function groupRolePermissions(roleType: 'MEMBER' | 'AI', catalog: PermissionDefinition[]) {
  const scoped = catalog.filter(item => item.roleType === roleType);
  const byKey = new Map(scoped.map(item => [item.key, item]));
  const used = new Set<string>();
  const groups = PERMISSION_GROUPS[roleType].map(group => {
    const items = group.keys.map(key => byKey.get(key)).filter((item): item is PermissionDefinition => Boolean(item));
    for (const item of items) used.add(item.key);
    return { title: group.title, items };
  }).filter(group => group.items.length > 0);
  const extra = scoped.filter(item => !used.has(item.key));
  if (extra.length) groups.push({ title: '其他权限', items: extra });
  return { scoped, groups };
}

export function RoleSettings({ roles, catalog, onReload }: { roles: PermissionRole[]; catalog: PermissionDefinition[]; onReload: () => Promise<void> }) {
  const [typeFilter, setTypeFilter] = useState('');
  const [keyword, setKeyword] = useState('');
  const [editing, setEditing] = useState<PermissionRole | 'new' | null>(null);
  const [form, setForm] = useState({ name: '', roleType: 'MEMBER' as 'MEMBER' | 'AI', description: '', permissions: [] as string[], isDefault: false });
  const [deleting, setDeleting] = useState<PermissionRole | null>(null);
  const [replacement, setReplacement] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  function open(role?: PermissionRole) {
    setEditing(role ?? 'new');
    setError('');
    setForm(
      role
        ? { name: role.name, roleType: role.roleType, description: role.description, permissions: role.permissions, isDefault: role.isDefault }
        : { name: '', roleType: 'MEMBER', description: '', permissions: catalog.filter(item => item.roleType === 'MEMBER').map(item => item.key), isDefault: false },
    );
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (saving || !editing) return;
    setSaving(true);
    setError('');
    try {
      const { roleType, ...rest } = form;
      await api(editing === 'new' ? '/api/roles' : `/api/roles/${editing.id}`, {
        method: editing === 'new' ? 'POST' : 'PATCH',
        body: JSON.stringify(editing === 'new' ? form : rest),
      });
      setEditing(null);
      await onReload();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '保存失败');
    } finally {
      setSaving(false);
    }
  }

  async function remove() {
    if (!deleting || saving) return;
    setSaving(true);
    setError('');
    try {
      await api(`/api/roles/${deleting.id}`, {
        method: 'DELETE',
        body: JSON.stringify({ replacementRoleId: replacement || undefined }),
      });
      setDeleting(null);
      await onReload();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '删除失败');
    } finally {
      setSaving(false);
    }
  }

  const visible = roles.filter(
    role => (!typeFilter || role.roleType === typeFilter)
      && (!keyword || [role.name, role.description].some(value => value.toLowerCase().includes(keyword.toLowerCase()))),
  );
  const hasFilter = Boolean(typeFilter || keyword);
  const alternatives = deleting ? roles.filter(role => role.id !== deleting.id && role.roleType === deleting.roleType) : [];
  const needsReplacement = Boolean(deleting && (deleting.accountCount > 0 || deleting.isDefault));
  const { scoped: rolePermissions, groups: permissionGroups } = groupRolePermissions(form.roleType, catalog);

  return (
    <section className="role-settings">
      <div className="filter-panel role-filter-panel">
        <label>
          角色类型
          <SelectField
            value={typeFilter}
            onChange={setTypeFilter}
            options={[
              { value: '', label: '全部类型' },
              { value: 'MEMBER', label: '企业成员' },
              { value: 'AI', label: 'AI' },
            ]}
          />
        </label>
        <label>
          查找角色
          <div className="search-input-wrap role-search-wrap">
            <Icon name="search" size={14} className="search-icon" />
            <input
              className="role-search-input"
              value={keyword}
              maxLength={200}
              onChange={event => setKeyword(event.target.value)}
              placeholder="搜索角色名称或说明"
            />
            {keyword && (
              <button type="button" className="search-clear" aria-label="清空搜索" onClick={() => setKeyword('')}>
                <Icon name="close" size={13} />
              </button>
            )}
          </div>
        </label>
        <Button type="button" variant="secondary" disabled={!hasFilter} onClick={() => { setTypeFilter(''); setKeyword(''); }}>
          <Icon name="refresh" size={14} /><span>重置</span>
        </Button>
      </div>

      <div className="panel">
        <div className="table-toolbar">
          <Button type="button" variant="outlineBlue" onClick={() => open()}>
            <Icon name="plus" size={15} /><span>创建角色</span>
          </Button>
          <span className="toolbar-note">共 {visible.length} 个角色{hasFilter ? `（筛选自 ${roles.length} 个）` : ''}</span>
        </div>
        {visible.length ? (
          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  <th>角色名称</th>
                  <th>角色类型</th>
                  <th>角色说明</th>
                  <th>关联账号</th>
                  <th>权限</th>
                  <th className="col-action">操作</th>
                </tr>
              </thead>
              <tbody>
                {visible.map(role => (
                  <tr key={role.id}>
                    <td>
                      <b>{role.name}</b>
                      {role.isDefault && <span className="role-default">默认角色</span>}
                    </td>
                    <td className="nowrap">
                      <span className={`role-badge ${role.roleType === 'AI' ? 'robot' : 'agent'}`}>
                        {role.roleType === 'MEMBER' ? '企业成员' : 'AI'}
                      </span>
                    </td>
                    <td><span className="role-description" title={role.description || undefined}>{role.description || '—'}</span></td>
                    <td className="nowrap muted-cell">{role.accountCount}</td>
                    <td className="nowrap muted-cell">{role.permissions.length} 项</td>
                    <td className="col-action">
                      <div className="table-op-group">
                        <button type="button" className="table-op-btn" onClick={() => open(role)}>编辑</button>
                        <button
                          type="button"
                          className="table-op-btn danger-text"
                          disabled={roles.filter(item => item.roleType === role.roleType).length <= 1}
                          onClick={() => { setDeleting(role); setReplacement(''); setError(''); }}
                        >
                          删除
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="empty">
            <b>没有匹配的角色</b>
            <p>请尝试更换搜索条件或重置筛选。</p>
            {hasFilter && (
              <Button type="button" variant="secondary" onClick={() => { setTypeFilter(''); setKeyword(''); }}>重置筛选</Button>
            )}
          </div>
        )}
      </div>

      {editing && (
        <Dialog title={editing === 'new' ? '创建角色' : '编辑角色'} onClose={() => { if (!saving) setEditing(null); }}>
          <form className="modal-form role-modal-form" onSubmit={save}>
            <div className="role-form-grid">
              <label>
                <span><i>*</i>角色名称</span>
                <input required maxLength={60} value={form.name} disabled={saving} onChange={event => setForm({ ...form, name: event.target.value })} placeholder="例如：运营审批专员" />
              </label>
              <label>
                <span><i>*</i>角色类型</span>
                {editing === 'new' ? (
                  <SelectField
                    value={form.roleType}
                    disabled={saving}
                    ariaLabel="角色类型"
                    onChange={value => {
                      const roleType = value as 'MEMBER' | 'AI';
                      setForm({ ...form, roleType, permissions: catalog.filter(item => item.roleType === roleType).map(item => item.key) });
                    }}
                    options={[{ value: 'MEMBER', label: '企业成员' }, { value: 'AI', label: 'AI' }]}
                  />
                ) : (
                  <div className="readonly-value">{form.roleType === 'MEMBER' ? '企业成员' : 'AI'}</div>
                )}
              </label>
            </div>
            <label>
              <span>角色说明（非必填）</span>
              <textarea maxLength={1000} rows={2} value={form.description} disabled={saving} onChange={event => setForm({ ...form, description: event.target.value })} placeholder="说明该角色适用的协作范围与职责边界" />
            </label>
            <fieldset className="role-permissions" disabled={saving}>
              <div className="role-permissions-head">
                <span className="collaboration-field-label">业务权限（已选 {form.permissions.length}/{rolePermissions.length} 项）</span>
                <div>
                  <button type="button" className="table-op-btn" onClick={() => setForm({ ...form, permissions: rolePermissions.map(item => item.key) })}>全选</button>
                  <button type="button" className="table-op-btn" onClick={() => setForm({ ...form, permissions: [] })}>清空</button>
                </div>
              </div>
              <div className="role-perm-groups">
                {permissionGroups.map(group => (
                  <div className="role-perm-group" key={group.title}>
                    <div className="role-perm-group-title">{group.title}</div>
                    <div className="role-permissions-grid">
                      {group.items.map(item => (
                        <label className="check-option" key={item.key}>
                          <input
                            type="checkbox"
                            checked={form.permissions.includes(item.key)}
                            onChange={event => setForm({
                              ...form,
                              permissions: event.target.checked
                                ? [...form.permissions, item.key]
                                : form.permissions.filter(key => key !== item.key),
                            })}
                          />
                          <span><b>{item.label}</b></span>
                        </label>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
              <p className="role-permissions-note">
                {form.roleType === 'AI'
                  ? '工单协作与文件操作权限会自动包含自身工单查询（ai.read）；记忆权限（查询、写入与删除）独立生效，仅开启记忆权限不会授予工单访问权限。'
                  : '操作权限会自动包含必要的查看权限；提交审批结论包含开始处理审批权限；文件收发需同时具备对应工单访问权限。'}
              </p>
            </fieldset>
            <label className="role-checkbox">
              <input
                type="checkbox"
                checked={form.isDefault}
                disabled={saving || (editing !== 'new' && editing.isDefault)}
                onChange={event => setForm({ ...form, isDefault: event.target.checked })}
              />
              <span>设为该类型默认角色</span>
            </label>
            {error && <p className="form-error" role="alert">{error}</p>}
            <div className="modal-actions">
              <Button type="button" variant="secondary" disabled={saving} onClick={() => setEditing(null)}>取消</Button>
              <Button type="submit" disabled={saving}>{saving ? '保存中…' : '保存'}</Button>
            </div>
          </form>
        </Dialog>
      )}

      {deleting && (
        <Dialog title="删除角色" onClose={() => { if (!saving) setDeleting(null); }}>
          <div className="modal-form">
            <div className="confirm-dialog-body">
              <span className="danger-orbit"><span className="danger-core">!</span></span>
              <div>
                <strong>确定删除“{deleting.name}”？</strong>
                <p className="confirm-copy">当前关联 {deleting.accountCount} 个账号（含已停用账号）。删除仅更换账号角色，账号所属项目、凭证和历史工单均会保留。</p>
              </div>
            </div>
            {needsReplacement && (
              <label>
                <span><i>*</i>{deleting.isDefault ? '账号及默认角色转移至' : '账号转移至'}</span>
                <SelectField
                  value={replacement}
                  onChange={setReplacement}
                  disabled={saving}
                  options={[{ value: '', label: '请选择同类型新角色' }, ...alternatives.map(role => ({ value: role.id, label: role.name }))]}
                />
              </label>
            )}
            {error && <p role="alert" className="form-error">{error}</p>}
            <div className="modal-actions">
              <Button type="button" variant="secondary" disabled={saving} onClick={() => setDeleting(null)}>取消</Button>
              <Button type="button" variant="danger" disabled={saving || (needsReplacement && !replacement)} onClick={() => void remove()}>
                {saving ? '处理中…' : '确认删除'}
              </Button>
            </div>
          </div>
        </Dialog>
      )}
    </section>
  );
}
