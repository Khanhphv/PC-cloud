import { Button, Group, PasswordInput, Stack } from '@mantine/core';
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
  const tooShort = next !== '' && next.length < minLength;
  const ready = current !== '' && next.length >= minLength && confirm === next;

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!ready) return;
    void run(() => api('/password', 'POST', { current, next }), 'Đã đổi mật khẩu').then((ok) => {
      if (!ok) return;
      setCurrent(''); setNext(''); setConfirm('');
      onDone?.();
    });
  };

  return (
    <form onSubmit={submit}>
      <Stack gap="sm" maw={420}>
        <PasswordInput label="Mật khẩu hiện tại" autoComplete="current-password" value={current}
          onChange={(event) => setCurrent(event.currentTarget.value)} />
        <PasswordInput label="Mật khẩu mới" description={`Tối thiểu ${minLength} ký tự.`} autoComplete="new-password" value={next}
          error={tooShort ? `Mật khẩu mới cần ít nhất ${minLength} ký tự.` : undefined}
          onChange={(event) => setNext(event.currentTarget.value)} />
        <PasswordInput label="Nhập lại mật khẩu mới" autoComplete="new-password" value={confirm}
          error={mismatch ? 'Mật khẩu nhập lại không khớp.' : undefined}
          onChange={(event) => setConfirm(event.currentTarget.value)} />
        <Notice message={message} />
        <Group><Button type="submit" loading={busy} disabled={!ready}>Đổi mật khẩu</Button></Group>
      </Stack>
    </form>
  );
}
