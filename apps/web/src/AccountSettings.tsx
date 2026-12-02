import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { api, auth } from './api';
import type { Account } from './types';

function copyTextFallback(value: string): boolean {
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

async function copySecretText(value: string): Promise<boolean> {
  if (window.isSecureContext && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(value);
      return true;
    } catch {
      // Fallback below when clipboard API is blocked.
    }
  }
  return copyTextFallback(value);
}

export function Avatar({
  name,
  url,
  color,
  small = false,
}: {
  name: string;
  url?: string | null;
  color?: string;
  small?: boolean;
}) {
  return (
    <span className={`profile-avatar${small ? ' small' : ''}`} style={{ backgroundColor: color || '#0147EB' }}>
      {url ? <img src={url} alt={`${name}的头像`} /> : Array.from(name.trim())[0] || '?'}
    </span>
  );
}

export function AvatarInput({
  value,
  onChange,
  name = '默认',
  color,
  onReadingChange,
  disabled = false,
}: {
  value: string | null;
  onChange: (value: string | null) => void;
  name?: string;
  color?: string;
  onReadingChange?: (reading: boolean) => void;
  disabled?: boolean;
}) {
  const [error, setError] = useState('');
  const [reading, setReading] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const readerRef = useRef<FileReader | null>(null);
  useEffect(() => () => {
    if (readerRef.current) {
      readerRef.current.onload = null;
      readerRef.current.onerror = null;
      readerRef.current.abort();
    }
    onReadingChange?.(false);
  }, [onReadingChange]);

  return (
    <div className="avatar-input">
      <Avatar name={name} url={value} color={color} />
      <div className="avatar-input-controls">
        <div className="avatar-input-actions">
          <label className="button secondary sm avatar-upload-btn">
            <input
              ref={inputRef}
              type="file"
              accept=".png,.jpg,.jpeg,.webp,image/png,image/jpeg,image/webp"
              aria-label="上传头像"
              disabled={disabled}
              onChange={event => {
                const file = event.target.files?.[0];
                if (!file) return;
                if (readerRef.current) {
                  readerRef.current.onload = null;
                  readerRef.current.onerror = null;
                  readerRef.current.abort();
                }
                setReading(false);
                onReadingChange?.(false);
                if (file.size > 200 * 1024 || !['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) {
                  setError('请选择 200KB 以内的 PNG、JPEG 或 WebP 图片');
                  event.target.value = '';
                  return;
                }
                setError('');
                const reader = new FileReader();
                readerRef.current = reader;
                setReading(true);
                onReadingChange?.(true);
                reader.onload = () => {
                  onChange(String(reader.result));
                  setReading(false);
                  onReadingChange?.(false);
                };
                reader.onerror = () => {
                  setError('读取头像失败，请重新选择图片');
                  setReading(false);
                  onReadingChange?.(false);
                };
                reader.readAsDataURL(file);
              }}
            />
            <span>{reading ? '读取中…' : value ? '更换头像' : '上传头像'}</span>
          </label>
          {value && (
            <button
              type="button"
              className="table-op-btn danger-text"
              disabled={reading || disabled}
              onClick={() => {
                setError('');
                if (inputRef.current) inputRef.current.value = '';
                onChange(null);
              }}
            >
              移除头像
            </button>
          )}
        </div>
        <small>支持 PNG、JPEG、WebP，200KB 以内；未上传时使用昵称首字与系统色块</small>
        {error && <p className="form-error">{error}</p>}
      </div>
    </div>
  );
}

function TotpSetupModal({
  onClose,
  onBound,
}: {
  onClose: () => void;
  onBound: (account: Account) => void;
}) {
  const [generating, setGenerating] = useState(true);
  const [setupError, setSetupError] = useState('');
  const [setup, setSetup] = useState<{ secret: string; qrCode: string; expiresAt: number } | null>(null);
  const [remainingSeconds, setRemainingSeconds] = useState(0);
  const [code, setCode] = useState('');
  const [binding, setBinding] = useState(false);
  const [bindError, setBindError] = useState('');
  const [copied, setCopied] = useState(false);

  const loadSetup = useCallback(async () => {
    setGenerating(true);
    setSetupError('');
    setBindError('');
    setCode('');
    try {
      const data = await api<{ secret: string; qrCode: string; expiresIn: number }>('/api/account/totp/setup', {
        method: 'POST',
        body: '{}',
      });
      const ttl = Math.max(1, Number(data.expiresIn || 600));
      setSetup({ secret: data.secret, qrCode: data.qrCode, expiresAt: Date.now() + ttl * 1000 });
      setRemainingSeconds(ttl);
    } catch (reason) {
      setSetup(null);
      setSetupError(reason instanceof Error ? reason.message : '生成密钥失败，请重试');
    } finally {
      setGenerating(false);
    }
  }, []);

  useEffect(() => {
    void loadSetup();
  }, [loadSetup]);

  useEffect(() => {
    if (!setup) return;
    const tick = () => setRemainingSeconds(Math.max(0, Math.ceil((setup.expiresAt - Date.now()) / 1000)));
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [setup]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !binding) onClose();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [binding, onClose]);

  const expired = Boolean(setup && remainingSeconds <= 0);
  const remainingLabel = `${Math.floor(remainingSeconds / 60)}:${String(remainingSeconds % 60).padStart(2, '0')}`;

  async function handleBind(event: FormEvent) {
    event.preventDefault();
    if (!setup || expired || binding) return;
    const normalized = code.replace(/\D/g, '').slice(0, 6);
    if (normalized.length !== 6) {
      setBindError('请输入 6 位数字验证码');
      return;
    }
    setBinding(true);
    setBindError('');
    try {
      const result = await api<{ token: string; account: Account }>('/api/account/totp/bind', {
        method: 'POST',
        body: JSON.stringify({ code: normalized }),
      });
      auth.save(result.token);
      onBound(result.account);
    } catch (reason) {
      setBindError(reason instanceof Error ? reason.message : '验证失败，请核对动态验证码');
    } finally {
      setBinding(false);
    }
  }

  async function handleCopySecret() {
    if (!setup) return;
    if (await copySecretText(setup.secret)) {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    }
  }

  return (
    <div
      className="modal-backdrop totp-modal-backdrop"
      onMouseDown={event => {
        if (event.target === event.currentTarget && !binding) onClose();
      }}
    >
      <div className="modal" role="dialog" aria-modal="true" aria-label="绑定谷歌验证码">
        <div className="modal-head">
          <h3>绑定谷歌验证码</h3>
          <button type="button" onClick={onClose} disabled={binding} aria-label="关闭弹窗">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <line x1="18" y1="6" x2="6" y2="18" />
              <line x1="6" y1="6" x2="18" y2="18" />
            </svg>
          </button>
        </div>
        <form className="modal-form totp-modal-form" onSubmit={handleBind}>
          {generating ? (
            <div className="loading compact">正在生成密钥和二维码…</div>
          ) : setupError ? (
            <div className="totp-error-box">
              <p className="form-error" role="alert">{setupError}</p>
              <div className="modal-actions">
                <ButtonFallback type="button" variant="secondary" onClick={onClose}>取消</ButtonFallback>
                <ButtonFallback type="button" variant="primary" onClick={() => void loadSetup()}>重新生成</ButtonFallback>
              </div>
            </div>
          ) : setup && (
            <>
              <div className="totp-steps-intro">
                <p>请使用 Google Authenticator（或兼容 TOTP 验证器）扫描二维码，或手动复制下方密钥添加后，再输入 6 位动态验证码完成绑定。</p>
              </div>
              <div className="totp-qr-panel">
                <div className={`totp-qr-frame${expired ? ' expired' : ''}`}>
                  <img src={setup.qrCode} alt="谷歌验证码绑定二维码" />
                </div>
                <div className="totp-secret-box">
                  <div className="totp-secret-head">
                    <span>手动配置密钥</span>
                    <button
                      type="button"
                      className="table-op-btn"
                      disabled={generating || binding}
                      onClick={() => void loadSetup()}
                    >
                      重新生成
                    </button>
                  </div>
                  <div className="totp-secret-copy-row">
                    <code>{setup.secret}</code>
                    <button type="button" className={`copy-button${copied ? ' copied' : ''}`} onClick={() => void handleCopySecret()}>
                      {copied ? '已复制' : '复制密钥'}
                    </button>
                  </div>
                  {expired ? (
                    <p className="form-error" role="alert">当前密钥已过期（超过 10 分钟），请点击「重新生成」获取新二维码。</p>
                  ) : (
                    <small className="totp-expiry-note">密钥有效期剩余 <strong>{remainingLabel}</strong>，验证成功前不会生效。</small>
                  )}
                </div>
              </div>
              <label>
                <span><i>*</i>6 位动态验证码</span>
                <input
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  maxLength={6}
                  value={code}
                  disabled={expired || binding}
                  onChange={event => {
                    setCode(event.target.value.replace(/\D/g, '').slice(0, 6));
                    if (bindError) setBindError('');
                  }}
                  placeholder="请输入验证器生成的 6 位数字"
                  autoFocus
                />
              </label>
              {bindError && <p className="form-error" role="alert">{bindError}</p>}
              <div className="modal-actions">
                <ButtonFallback type="button" variant="secondary" disabled={binding} onClick={onClose}>取消</ButtonFallback>
                <ButtonFallback type="submit" variant="primary" disabled={binding || expired || code.length !== 6}>
                  {binding ? '保存中…' : '保存'}
                </ButtonFallback>
              </div>
            </>
          )}
        </form>
      </div>
    </div>
  );
}

function ButtonFallback({
  children,
  variant = 'primary',
  ...props
}: React.ButtonHTMLAttributes<HTMLButtonElement> & { variant?: 'primary' | 'secondary' | 'outlineBlue' }) {
  return <button className={`button ${variant}`} {...props}>{children}</button>;
}

export function AccountSettings({ account, onUpdate }: { account: Account; onUpdate: (account: Account) => void }) {
  const [editing, setEditing] = useState(false);
  const [displayName, setDisplayName] = useState(account.displayName);
  const [description, setDescription] = useState(account.description ?? '');
  const [avatarUrl, setAvatarUrl] = useState<string | null>(account.avatarUrl);
  const [avatarDirty, setAvatarDirty] = useState(false);
  const [avatarReading, setAvatarReading] = useState(false);
  const [newPassword, setNewPassword] = useState('');
  const [currentPassword, setCurrentPassword] = useState('');
  const [passwordCode, setPasswordCode] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [totpModalOpen, setTotpModalOpen] = useState(false);

  useEffect(() => {
    if (!editing) {
      setDisplayName(account.displayName);
      setDescription(account.description ?? '');
      setAvatarUrl(account.avatarUrl);
      setAvatarDirty(false);
    }
  }, [account.displayName, account.description, account.avatarUrl, editing]);

  function enterEdit() {
    setDisplayName(account.displayName);
    setDescription(account.description ?? '');
    setAvatarUrl(account.avatarUrl);
    setAvatarDirty(false);
    setNewPassword('');
    setCurrentPassword('');
    setPasswordCode('');
    setError('');
    setNotice('');
    setEditing(true);
  }

  function cancelEdit() {
    setDisplayName(account.displayName);
    setDescription(account.description ?? '');
    setAvatarUrl(account.avatarUrl);
    setAvatarDirty(false);
    setNewPassword('');
    setCurrentPassword('');
    setPasswordCode('');
    setError('');
    setEditing(false);
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving || avatarReading) return;
    const trimmedName = displayName.trim();
    if (!trimmedName) {
      setError('请输入昵称 / 展示名称');
      return;
    }
    if (newPassword && !currentPassword) {
      setError('修改密码需要填写当前密码');
      return;
    }
    if (newPassword && account.totpEnabled && passwordCode.replace(/\D/g, '').length !== 6) {
      setError('修改密码需要填写 6 位谷歌验证码');
      return;
    }

    setSaving(true);
    setError('');
    setNotice('');
    try {
      const payload: {
        displayName: string;
        description?: string;
        avatarUrl?: string | null;
        password?: string;
        currentPassword?: string;
        code?: string;
      } = {
        displayName: trimmedName,
      };
      if (description.trim() !== (account.description ?? '')) payload.description = description.trim();
      if (avatarDirty) payload.avatarUrl = avatarUrl;
      if (newPassword) {
        payload.password = newPassword;
        payload.currentPassword = currentPassword;
        if (account.totpEnabled) payload.code = passwordCode.replace(/\D/g, '');
      }
      const result = await api<{ account: Account; token?: string }>('/api/account/settings', {
        method: 'PATCH',
        body: JSON.stringify(payload),
      });
      if (result.token) auth.save(result.token);
      onUpdate(result.account);
      setEditing(false);
      setNewPassword('');
      setCurrentPassword('');
      setPasswordCode('');
      setNotice(newPassword ? '账号资料与登录密码已更新' : '账号资料已保存');
    } catch (value) {
      setError(value instanceof Error ? value.message : '保存失败');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="account-settings">
      {notice && <div className="settings-banner success" role="status">{notice}</div>}

      <section className="settings-card">
        <div className="settings-card-head">
          <div>
            <h3>基本资料与密码</h3>
            <p>管理头像、展示名称与登录密码；登录账号创建后固定不可修改</p>
          </div>
          {!editing && (
            <ButtonFallback type="button" variant="secondary" onClick={enterEdit}>
              编辑
            </ButtonFallback>
          )}
        </div>

        {!editing ? (
          <dl className="settings-readonly-grid">
            <div>
              <dt>账号角色</dt>
              <dd>{account.role === 'ADMIN' ? '系统管理员' : '企业成员'}</dd>
            </div>
            <div>
              <dt>昵称 / 展示名称</dt>
              <dd><Avatar name={account.displayName} url={account.avatarUrl} color={account.avatarColor} small />{account.displayName}</dd>
            </div>
            <div>
              <dt>登录账号</dt>
              <dd>
                <code>{account.username}</code>
                <span className="settings-muted-tag">固定不可修改</span>
              </dd>
            </div>
            <div>
              <dt>密码状态</dt>
              <dd>已设置<span className="settings-muted-tag">点击「编辑」可修改</span></dd>
            </div>
            <div><dt>账号说明</dt><dd>{account.description || '未填写'}</dd></div>
          </dl>
        ) : (
          <form className="modal-form horizontal-form settings-edit-form" onSubmit={save}>
            <div className="horizontal-form-row">
              <span>头像</span>
              <AvatarInput
                value={avatarUrl}
                onChange={value => { setAvatarUrl(value); setAvatarDirty(true); }}
                onReadingChange={setAvatarReading}
                name={displayName.trim() || account.displayName}
                color={account.avatarColor}
                disabled={saving}
              />
            </div>
            <label>
              <span><i>*</i>昵称 / 展示名称</span>
              <input
                value={displayName}
                onChange={event => setDisplayName(event.target.value)}
                maxLength={40}
                disabled={saving}
                required
              />
            </label>
            <label><span>说明（非必填）</span><textarea value={description} onChange={event => setDescription(event.target.value)} maxLength={1000} rows={3} disabled={saving} placeholder="账号的职责、擅长事项或适用场景" /></label>
            <label>
              <span>登录账号</span>
              <div className="readonly-value account-readonly">
                <code>{account.username}</code>
                <small>固定账号，不可修改</small>
              </div>
            </label>
            <label>
              <span>新密码</span>
              <input
                type="password"
                value={newPassword}
                onChange={event => {
                  setNewPassword(event.target.value);
                  if (!event.target.value) {
                    setCurrentPassword('');
                    setPasswordCode('');
                  }
                }}
                minLength={6}
                maxLength={100}
                autoComplete="new-password"
                disabled={saving}
                placeholder="留空表示不修改密码"
              />
            </label>
            {newPassword.length > 0 && (
              <>
                <label>
                  <span><i>*</i>当前密码</span>
                  <input
                    type="password"
                    value={currentPassword}
                    onChange={event => setCurrentPassword(event.target.value)}
                    autoComplete="current-password"
                    disabled={saving}
                    placeholder="修改密码需验证当前密码"
                    required
                  />
                </label>
                {account.totpEnabled && (
                  <label>
                    <span><i>*</i>谷歌验证码</span>
                    <input
                      inputMode="numeric"
                      autoComplete="one-time-code"
                      maxLength={6}
                      value={passwordCode}
                      onChange={event => setPasswordCode(event.target.value.replace(/\D/g, '').slice(0, 6))}
                      disabled={saving}
                      placeholder="请输入 6 位动态验证码"
                      required
                    />
                  </label>
                )}
              </>
            )}
            {error && <p className="form-error" role="alert">{error}</p>}
            <div className="modal-actions">
              <ButtonFallback type="button" variant="secondary" disabled={saving} onClick={cancelEdit}>
                取消
              </ButtonFallback>
              <ButtonFallback type="submit" variant="primary" disabled={saving || avatarReading || !displayName.trim()}>
                {avatarReading ? '读取头像中…' : saving ? '保存中…' : '保存'}
              </ButtonFallback>
            </div>
          </form>
        )}
      </section>

      <section className="settings-card totp-settings">
        <div className="settings-card-head">
          <div>
            <div className="totp-title-row">
              <h3>谷歌验证码</h3>
              <span className={`status ${account.totpEnabled ? 'waiting' : 'closed_manual'}`}>
                {account.totpEnabled ? '已绑定' : '未绑定'}
              </span>
            </div>
            <p>
              {account.totpEnabled
                ? '已开启两步验证，登录与修改密码时均需校验 6 位动态验证码。'
                : '绑定 Google Authenticator 后，可为登录和修改密码增加 6 位动态验证码保护。'}
            </p>
          </div>
          {!account.totpEnabled && (
            <ButtonFallback
              type="button"
              variant="outlineBlue"
              disabled={saving}
              onClick={() => {
                setNotice('');
                setTotpModalOpen(true);
              }}
            >
              绑定 / 配置
            </ButtonFallback>
          )}
        </div>
      </section>

      {totpModalOpen && (
        <TotpSetupModal
          onClose={() => setTotpModalOpen(false)}
          onBound={nextAccount => {
            onUpdate(nextAccount);
            setTotpModalOpen(false);
            setNotice('谷歌验证码已绑定，后续登录及修改密码需要动态验证码');
          }}
        />
      )}
    </div>
  );
}
