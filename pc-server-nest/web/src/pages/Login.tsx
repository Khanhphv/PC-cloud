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

// Tài khoản Discord chưa có vai trò: tự nhận vai trò chủ máy ngay, thuê máy thì cần quản trị mời.
function ChooseRole() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const join = async () => {
    setBusy(true);
    setError('');
    try {
      await api('/host/join', 'POST');
      location.href = '/app/host';
    } catch (cause) {
      setError(cause instanceof ApiError ? cause.message : 'Không thực hiện được');
      setBusy(false);
    }
  };
  return (
    <Centered title="Chào mừng tới PC Cloud" description="Tài khoản Discord này chưa tham gia PC Cloud. Bạn muốn làm gì?">
      <Container header={<Header variant="h3" description="Có PC Windows + GPU NVIDIA? Cho người khác thuê chơi game từ xa khi bạn không dùng.">Cho thuê máy của tôi</Header>}>
        <SpaceBetween size="s">
          <Button variant="primary" loading={busy} onClick={() => void join()}>Cho thuê máy của tôi</Button>
          {error && <Box color="text-status-error">{error}</Box>}
        </SpaceBetween>
      </Container>
      <Container header={<Header variant="h3">Thuê máy chơi game</Header>}>
        <Box>Tải app <a href="/download/client">PC Cloud cho Windows</a> và đăng nhập Discord trong app. Giai đoạn thử nghiệm cần quản trị mời; gửi Discord ID của bạn cho quản trị.</Box>
      </Container>
      <Button onClick={() => void logout()}>Đăng xuất</Button>
    </Centered>
  );
}

export function LoginPage({ signedIn, noRoles }: { signedIn: boolean; noRoles: boolean }) {
  if (noRoles) return <ChooseRole />;
  return (
    <Centered title="PC Cloud" description="Thuê máy chơi game từ xa, hoặc cho thuê PC của bạn.">
      {signedIn ? <Button variant="primary" href="/app/">Vào trang quản lý</Button>
        : <Button variant="primary" href="/pilot/login">Đăng nhập bằng Discord</Button>}
      <Box color="text-body-secondary" fontSize="body-s">
        Chủ máy: đăng nhập rồi chọn "Cho thuê máy của tôi" để tải bộ cài. Người thuê dùng app PC Cloud trên Windows.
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
