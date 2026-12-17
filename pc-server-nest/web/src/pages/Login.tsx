import Box from '@cloudscape-design/components/box';
import Button from '@cloudscape-design/components/button';
import Container from '@cloudscape-design/components/container';
import ExpandableSection from '@cloudscape-design/components/expandable-section';
import Form from '@cloudscape-design/components/form';
import FormField from '@cloudscape-design/components/form-field';
import Header from '@cloudscape-design/components/header';
import Input from '@cloudscape-design/components/input';
import SpaceBetween from '@cloudscape-design/components/space-between';
import { FormEvent, ReactNode, useState } from 'react';
import { api, ApiError, logout } from '../api';
import { ChangePasswordForm } from './Password';

// Đăng nhập quản trị bằng username/password (POST /api/web/login), cùng cookie phiên với Discord.
function AdminLoginForm() {
  const [username, setUsername] = useState('admin');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!username.trim() || !password) return;
    setBusy(true);
    setError('');
    try {
      await api('/login', 'POST', { username: username.trim(), password });
      location.href = '/app/';
    } catch (cause) {
      setError(cause instanceof ApiError ? cause.message : 'Không đăng nhập được');
      setBusy(false);
    }
  };

  return (
    <form onSubmit={(event) => void submit(event)}>
      <Form errorText={error || undefined}
        actions={<Button formAction="submit" loading={busy} disabled={!username.trim() || !password}>Đăng nhập quản trị</Button>}>
        <SpaceBetween size="m">
          <FormField label="Tên đăng nhập">
            <Input autoComplete="username" value={username} onChange={({ detail }) => setUsername(detail.value)} />
          </FormField>
          <FormField label="Mật khẩu">
            <Input type="password" autoComplete="current-password" value={password} onChange={({ detail }) => setPassword(detail.value)} />
          </FormField>
        </SpaceBetween>
      </Form>
    </form>
  );
}

// Khung trang ngoài AppLayout (chưa đăng nhập / bắt đổi mật khẩu): 1 hộp giữa màn hình.
function Centered({ title, description, children }: { title: string; description: ReactNode; children: ReactNode }) {
  return (
    <main className="login">
      <Container header={<Header variant="h1" description={description}>{title}</Header>}>
        <SpaceBetween size="l">{children}</SpaceBetween>
      </Container>
    </main>
  );
}

export function LoginPage({ signedIn, noRoles }: { signedIn: boolean; noRoles: boolean }) {
  if (noRoles) {
    return (
      <Centered title="PC Cloud" description="Tài khoản này không còn quyền nào (lời mời đã bị thu hồi). Liên hệ quản trị nếu cần.">
        <Button onClick={() => void logout()}>Đăng xuất</Button>
      </Centered>
    );
  }
  return (
    <Centered title="PC Cloud" description="Đăng nhập bằng tài khoản Discord đã được quản trị mời (người thuê, chủ máy hoặc quản trị).">
      {signedIn ? <Button variant="primary" href="/app/">Vào trang quản lý</Button>
        : <Button variant="primary" href="/pilot/login">Đăng nhập bằng Discord</Button>}
      <Box color="text-body-secondary" fontSize="body-s">
        Chủ máy liên kết PC mới bằng nút đăng nhập trên biểu tượng PC Cloud ở khay hệ thống của PC đó.
      </Box>
      {!signedIn && (
        <ExpandableSection headerText="Quản trị đăng nhập bằng mật khẩu">
          <AdminLoginForm />
        </ExpandableSection>
      )}
    </Centered>
  );
}

// Tài khoản quản trị còn mật khẩu ban đầu: server chặn mọi API khác cho tới khi đổi.
export function ForcePasswordPage() {
  return (
    <Centered title="Đổi mật khẩu quản trị"
      description="Đây là lần đăng nhập đầu (hoặc mật khẩu vừa được đặt lại). Đặt mật khẩu mới để tiếp tục.">
      <ChangePasswordForm onDone={() => { location.href = '/app/'; }} />
      <Button variant="link" onClick={() => void logout()}>Đăng xuất</Button>
    </Centered>
  );
}
