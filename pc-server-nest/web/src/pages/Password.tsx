import Button from '@cloudscape-design/components/button';
import Form from '@cloudscape-design/components/form';
import FormField from '@cloudscape-design/components/form-field';
import Input from '@cloudscape-design/components/input';
import SpaceBetween from '@cloudscape-design/components/space-between';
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
      <Form actions={<Button variant="primary" formAction="submit" loading={busy} disabled={!ready}>Đổi mật khẩu</Button>}>
        <SpaceBetween size="m">
          <FormField label="Mật khẩu hiện tại">
            <Input type="password" autoComplete="current-password" value={current} onChange={({ detail }) => setCurrent(detail.value)} />
          </FormField>
          <FormField label="Mật khẩu mới" constraintText={`Tối thiểu ${minLength} ký tự.`}
            errorText={tooShort ? `Mật khẩu mới cần ít nhất ${minLength} ký tự.` : undefined}>
            <Input type="password" autoComplete="new-password" value={next} onChange={({ detail }) => setNext(detail.value)} />
          </FormField>
          <FormField label="Nhập lại mật khẩu mới" errorText={mismatch ? 'Mật khẩu nhập lại không khớp.' : undefined}>
            <Input type="password" autoComplete="new-password" value={confirm} invalid={mismatch}
              onChange={({ detail }) => setConfirm(detail.value)} />
          </FormField>
          <Notice message={message} />
        </SpaceBetween>
      </Form>
    </form>
  );
}
