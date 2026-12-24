import { Anchor, Button, Collapse, Divider, Group, Paper, PasswordInput, Stack, Text, TextInput, Title, UnstyledButton } from '@mantine/core';
import { FormEvent, ReactNode, useState } from 'react';
import { api, ApiError, logout } from '../api';
import { LanguageSwitch, rich } from '../i18n';
import { Brand, Icon } from '../icons';
import { useInfo } from '../info';
import { t } from '../lib/i18n';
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
      setError(cause instanceof ApiError ? cause.message : t('login.failed'));
      setBusy(false);
    }
  };

  return (
    <form onSubmit={(event) => void submit(event)}>
      <Stack gap="sm" pt="sm">
        <TextInput label={t('login.username')} autoComplete="username" value={username} onChange={(event) => setUsername(event.currentTarget.value)} />
        <PasswordInput label={t('login.password')} autoComplete="current-password" value={password} onChange={(event) => setPassword(event.currentTarget.value)} />
        <ErrorText>{error}</ErrorText>
        <Button type="submit" variant="default" loading={busy} disabled={!username.trim() || !password}>{t('login.adminSubmit')}</Button>
      </Stack>
    </form>
  );
}

// Khung trang ngoài AppShell (chưa đăng nhập / bắt đổi mật khẩu): giới thiệu bên trái, nội dung bên phải.
function Split({ title, description, admin, children }: { title: string; description: ReactNode; admin?: boolean; children: ReactNode }) {
  return (
    <div className="login">
      <aside className="login-intro">
        <Brand large />
        <div>
          <div className="eyebrow">{t('login.eyebrow')}</div>
          <p className="login-headline">{t('login.headline')}</p>
          <Text c="dimmed" fz={17} mt="md">{t('login.intro')}</Text>
        </div>
      </aside>
      <main className="login-main">
        <Stack gap={20} className="login-box">
          {!admin && <Group justify="flex-end"><LanguageSwitch /></Group>}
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

// /terms là trang Nest render ngoài SPA: link thường, mở tab mới.
function TermsNote({ text }: { text: 'login.termsSignIn' | 'login.termsRentOut' }) {
  return <Text c="dimmed" fz={13} mt={4}>{rich(text, { link: <Anchor href="/terms" target="_blank" inherit>{t('site.terms')}</Anchor> })}</Text>;
}

// Nút tự nhận vai trò chủ máy (POST /host/join).
export function JoinHost(props: { variant?: 'default' }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const join = async () => {
    setBusy(true);
    setError('');
    try {
      await api('/host/join', 'POST');
      location.href = '/app/host';
    } catch (cause) {
      setError(cause instanceof ApiError ? cause.message : t('join.failed'));
      setBusy(false);
    }
  };
  return <><ErrorText>{error}</ErrorText><Button mt="xs" {...props} loading={busy} onClick={() => void join()}>{t('join.rentOut')}</Button></>;
}

// Tài khoản Discord chưa có vai trò: tự nhận vai trò chủ máy ngay, thuê máy thì cần quản trị mời.
function ChooseRole() {
  return (
    <Split title={t('join.title')} description={t('join.description')}>
      <Paper withBorder radius="lg" p="md">
        <Title order={2} fz={18}>{t('join.rentOut')}</Title>
        <Text c="dimmed" fz={13} mt={4} mb="sm">{t('join.rentOutText')}</Text>
        <JoinHost />
        <TermsNote text="login.termsRentOut" />
      </Paper>
      <Paper withBorder radius="lg" p="md">
        <Title order={2} fz={18}>{t('join.rent')}</Title>
        <Text fz={13} mt={4}>
          {rich('join.rentText', { link: <Anchor href="/download/client" inherit>{t('join.rentLink')}</Anchor> })}
        </Text>
      </Paper>
      <Button variant="default" onClick={() => void logout()}>{t('nav.logout')}</Button>
    </Split>
  );
}

export function LoginPage({ signedIn, noRoles }: { signedIn: boolean; noRoles: boolean }) {
  const [passwordOpen, setPasswordOpen] = useState(false);
  const payments = useInfo()?.payments;
  if (noRoles) return <ChooseRole />;
  return (
    <Split title={t('site.login')} description={t('login.description')}>
      {signedIn ? <Button component="a" href="/app/" size="md">{t('login.dashboard')}</Button> : (
        <>
          <Button component="a" href="/pilot/login" size="md" color="#16150f" rightSection={<Icon name="chevron" size={16} />}>{t('login.discord')}</Button>
          <TermsNote text="login.termsSignIn" />
          <Divider label={t('login.or')} />
          <Paper withBorder radius="lg" p="md">
            <UnstyledButton className={passwordOpen ? 'disclosure open' : 'disclosure'} aria-expanded={passwordOpen}
              onClick={() => setPasswordOpen(!passwordOpen)}>
              <b>{t('login.admin')}</b><Icon name="chevron" size={16} />
            </UnstyledButton>
            <Collapse expanded={passwordOpen}><AdminLoginForm /></Collapse>
          </Paper>
        </>
      )}
      <Callout tone="blue" title={t('login.renter')}>
        {rich(payments ? 'login.renterPaid' : 'login.renterFree', { link: <Anchor href="/download/client" inherit fw={600}>{t('hero.download')}</Anchor> })}
      </Callout>
      <Text c="dimmed" fz={13}>{t('login.ownerHint')}</Text>
    </Split>
  );
}

// Tài khoản quản trị còn mật khẩu ban đầu: server chặn mọi API khác cho tới khi đổi.
export function ForcePasswordPage() {
  return (
    <Split title={t('password.title')} description={t('password.description')} admin>
      <ChangePasswordForm onDone={() => { location.href = '/app/'; }} />
      <Button variant="default" onClick={() => void logout()}>{t('nav.logout')}</Button>
    </Split>
  );
}
