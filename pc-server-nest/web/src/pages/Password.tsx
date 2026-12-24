import { Button, Group, PasswordInput, Stack } from '@mantine/core';
import { FormEvent, useState } from 'react';
import { api } from '../api';
import { t } from '../lib/i18n';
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
    void run(() => api('/password', 'POST', { current, next }), t('password.changed')).then((ok) => {
      if (!ok) return;
      setCurrent(''); setNext(''); setConfirm('');
      onDone?.();
    });
  };

  return (
    <form onSubmit={submit}>
      <Stack gap="sm" maw={420}>
        <PasswordInput label={t('password.current')} autoComplete="current-password" value={current}
          onChange={(event) => setCurrent(event.currentTarget.value)} />
        <PasswordInput label={t('password.next')} description={t('password.rule', { count: minLength })} autoComplete="new-password" value={next}
          error={tooShort ? t('password.tooShort', { count: minLength }) : undefined}
          onChange={(event) => setNext(event.currentTarget.value)} />
        <PasswordInput label={t('password.repeat')} autoComplete="new-password" value={confirm}
          error={mismatch ? t('password.mismatch') : undefined}
          onChange={(event) => setConfirm(event.currentTarget.value)} />
        <Notice message={message} />
        <Group><Button type="submit" loading={busy} disabled={!ready}>{t('password.submit')}</Button></Group>
      </Stack>
    </form>
  );
}
