import { FormEvent, useState } from 'react';
import { api } from '../api';
import { Notice, useAction } from '../ui';

const minLength = 12;

// Đổi mật khẩu tài khoản quản trị username/password (POST /api/web/password).
// Server đăng xuất mọi phiên khác của tài khoản sau khi đổi.
export function ChangePasswordForm({ onDone }: { onDone?: () => void }) {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const { busy, message, run } = useAction();
  const mismatch = confirm !== '' && confirm !== next;

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (next.length < minLength || mismatch) return;
    void run(() => api('/password', 'POST', { current, next }), 'Đã đổi mật khẩu').then((ok) => {
      if (!ok) return;
      setCurrent(''); setNext(''); setConfirm('');
      onDone?.();
    });
  };

  return (
    <form className="grid-form" onSubmit={submit}>
      <label>Mật khẩu hiện tại
        <input type="password" autoComplete="current-password" required value={current} onChange={(e) => setCurrent(e.target.value)} />
      </label>
      <label>Mật khẩu mới (≥ {minLength} ký tự)
        <input type="password" autoComplete="new-password" required minLength={minLength} value={next} onChange={(e) => setNext(e.target.value)} />
      </label>
      <label>Nhập lại mật khẩu mới
        <input type="password" autoComplete="new-password" required value={confirm} onChange={(e) => setConfirm(e.target.value)}
          aria-invalid={mismatch} />
      </label>
      <button type="submit" disabled={busy || next.length < minLength || confirm !== next}>Đổi mật khẩu</button>
      {mismatch && <p className="notice error">Mật khẩu nhập lại không khớp.</p>}
      <Notice message={message} />
    </form>
  );
}
