import { Anchor, Button, Collapse, Divider, Paper, PasswordInput, Stack, Text, TextInput, Title, UnstyledButton } from '@mantine/core';
import { FormEvent, ReactNode, useState } from 'react';
import { api, ApiError, logout } from '../api';
import { Brand, Icon } from '../icons';
import { Callout, ErrorText } from '../ui';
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
      <Stack gap="sm" pt="sm">
        <TextInput label="Tên đăng nhập" autoComplete="username" value={username} onChange={(event) => setUsername(event.currentTarget.value)} />
        <PasswordInput label="Mật khẩu" autoComplete="current-password" value={password} onChange={(event) => setPassword(event.currentTarget.value)} />
        <ErrorText>{error}</ErrorText>
        <Button type="submit" variant="default" loading={busy} disabled={!username.trim() || !password}>Đăng nhập quản trị</Button>
      </Stack>
    </form>
  );
}

// Khung trang ngoài AppShell (chưa đăng nhập / bắt đổi mật khẩu): giới thiệu bên trái, nội dung bên phải.
function Split({ title, description, children }: { title: string; description: ReactNode; children: ReactNode }) {
  return (
    <div className="login">
      <aside className="login-intro">
        <Brand large />
        <div>
          <div className="eyebrow">Dành cho chủ máy và quản trị</div>
          <p className="login-headline">Mọi PC cho thuê của bạn, trên một trang.</p>
          <Text c="dimmed" fz={17} mt="md">Theo dõi trạng thái, đặt giá, bật tắt cho thuê và xác nhận dọn máy sau mỗi phiên.</Text>
        </div>
      </aside>
      <main className="login-main">
        <Stack gap={20} className="login-box">
          <div>
            <Title order={1} fz={30} lh={1.2}>{title}</Title>
            <Text c="dimmed" mt={8}>{description}</Text>
          </div>
          {children}
        </Stack>
      </main>
    </div>
  );
}

// Nút tự nhận vai trò chủ máy (POST /host/join).
function JoinHost(props: { variant?: 'default' }) {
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
  return <><ErrorText>{error}</ErrorText><Button mt="xs" {...props} loading={busy} onClick={() => void join()}>Cho thuê máy của tôi</Button></>;
}

// Người thuê chơi bằng app, web chỉ dẫn tới chỗ tải (chốt 2026-12-18).
export function RenterPage({ owner }: { owner: boolean }) {
  return (
    <Split title="Chơi bằng app PC Cloud" description="Chọn máy, bắt đầu chơi và xem giờ còn lại đều ở trong app trên Windows. Đăng nhập cùng tài khoản Discord này.">
      <Button component="a" href="/download/client" size="md">Tải app PC Cloud</Button>
      <Paper withBorder radius="lg" p="md">
        <Title order={2} fz={18}>Có PC muốn cho thuê?</Title>
        <Text c="dimmed" fz={13} mt={4}>PC Windows + GPU NVIDIA cho người khác thuê được khi bạn không dùng.</Text>
        {owner ? <Button component="a" href="/app/host" variant="default" mt="xs">Vào PC của tôi</Button> : <JoinHost variant="default" />}
      </Paper>
      <Button variant="subtle" color="gray" onClick={() => void logout()}>Đăng xuất</Button>
    </Split>
  );
}

// Tài khoản Discord chưa có vai trò: tự nhận vai trò chủ máy ngay, thuê máy thì cần quản trị mời.
function ChooseRole() {
  return (
    <Split title="Chào mừng tới PC Cloud" description="Tài khoản Discord này chưa tham gia PC Cloud. Bạn muốn làm gì?">
      <Paper withBorder radius="lg" p="md">
        <Title order={2} fz={18}>Cho thuê máy của tôi</Title>
        <Text c="dimmed" fz={13} mt={4} mb="sm">Có PC Windows + GPU NVIDIA? Cho người khác thuê chơi game từ xa khi bạn không dùng.</Text>
        <JoinHost />
      </Paper>
      <Paper withBorder radius="lg" p="md">
        <Title order={2} fz={18}>Thuê máy chơi game</Title>
        <Text fz={13} mt={4}>
          Tải app <Anchor href="/download/client" inherit>PC Cloud cho Windows</Anchor> và đăng nhập Discord trong app. Giai đoạn thử nghiệm
          cần quản trị mời; gửi Discord ID của bạn cho quản trị.
        </Text>
      </Paper>
      <Button variant="default" onClick={() => void logout()}>Đăng xuất</Button>
    </Split>
  );
}

export function LoginPage({ signedIn, noRoles }: { signedIn: boolean; noRoles: boolean }) {
  const [passwordOpen, setPasswordOpen] = useState(false);
  if (noRoles) return <ChooseRole />;
  return (
    <Split title="Đăng nhập" description="Chủ máy dùng tài khoản Discord đã kích hoạt PC trên tray.">
      {signedIn ? <Button component="a" href="/app/" size="md">Vào trang quản lý</Button> : (
        <>
          <Button component="a" href="/pilot/login" size="md" color="#16150f" rightSection={<Icon name="chevron" size={16} />}>Đăng nhập bằng Discord</Button>
          <Divider label="HOẶC" />
          <Paper withBorder radius="lg" p="md">
            <UnstyledButton className={passwordOpen ? 'disclosure open' : 'disclosure'} aria-expanded={passwordOpen}
              onClick={() => setPasswordOpen(!passwordOpen)}>
              <b>Quản trị đăng nhập bằng mật khẩu</b><Icon name="chevron" size={16} />
            </UnstyledButton>
            <Collapse expanded={passwordOpen}><AdminLoginForm /></Collapse>
          </Paper>
        </>
      )}
      <Callout tone="blue" title="Bạn là người thuê?">
        Chơi bằng app PC Cloud trên Windows, không cần đăng nhập web. <Anchor href="/download/client" inherit fw={600}>Tải app PC Cloud</Anchor>
      </Callout>
      <Text c="dimmed" fz={13}>Muốn cho thuê PC mà chưa có máy nào? Đăng nhập rồi chọn "Cho thuê máy của tôi" để tải bộ cài.</Text>
    </Split>
  );
}

// Tài khoản quản trị còn mật khẩu ban đầu: server chặn mọi API khác cho tới khi đổi.
export function ForcePasswordPage() {
  return (
    <Split title="Đổi mật khẩu quản trị"
      description="Đây là lần đăng nhập đầu (hoặc mật khẩu vừa được đặt lại). Đặt mật khẩu mới để tiếp tục.">
      <ChangePasswordForm onDone={() => { location.href = '/app/'; }} />
      <Button variant="default" onClick={() => void logout()}>Đăng xuất</Button>
    </Split>
  );
}
