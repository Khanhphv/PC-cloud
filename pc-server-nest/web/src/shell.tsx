import { AppShell, Box, Burger, Group, Menu, NavLink, UnstyledButton } from '@mantine/core';
import { MouseEvent, ReactNode, useEffect, useState } from 'react';
import { api, logout } from './api';
import { LanguageSwitch } from './i18n';
import { Brand, Icon, IconName } from './icons';
import { useInfo } from './info';
import { Role, shortId } from './lib/format';
import { t } from './lib/i18n';
import { needsAttention } from './lib/pcs';
import { canStop } from './lib/sessions';
import type { Fleet, Session } from './pages/admin-types';
import { Pill, Tone, usePoll } from './ui';

export interface Me {
  discord_id: string | null;
  roles: Role[];
  kind: 'discord' | 'local';
  username: string | null;
  must_change: boolean;
}

interface NavItem { href: string; label: string; icon: IconName; count?: number; tone?: Tone }

// Khu theo vai trò; mỗi lúc chỉ hiện menu của khu đang mở, khu khác ở cuối menu ("Chuyển sang…").
const areas = (): Array<{ path: string; role: Role; label: string; heading: string }> => [
  { path: '/app/admin', role: 'admin', label: t('nav.admin'), heading: t('nav.admin') },
  { path: '/app/host', role: 'owner', label: t('nav.host'), heading: t('nav.hostRole') },
  { path: '/app/me', role: 'renter', label: t('nav.rent'), heading: t('nav.renterRole') },
];

// i18n: chỉ quản trị (luôn tiếng Việt)
// Công cụ vận hành server: cùng phiên + vai trò admin như các trang quản trị khác.
const adminTools: NavItem[] = [
  { href: '/app/admin/logs', label: 'Log server', icon: 'file' },
  { href: '/app/admin/device-logs', label: 'Log thiết bị', icon: 'file' },
  { href: '/app/admin/crashes', label: 'Crash', icon: 'alert' },
  { href: '/app/admin/updates', label: 'Cập nhật', icon: 'upload' },
];
// i18n: hết

// Router tối giản theo pathname: chỉ có vài trang, không cần thư viện router.
export function navigate(path: string, replace = false) {
  if (replace) history.replaceState(null, '', path);
  else history.pushState(null, '', path);
  dispatchEvent(new PopStateEvent('popstate'));
}

// Link trong SPA thì đổi trang tại chỗ; link ngoài /app/ và Ctrl/Shift+click thì để trình duyệt xử lý.
export function follow(event: MouseEvent<HTMLElement>, href: string, done?: () => void) {
  if (!href.startsWith('/app/') || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  navigate(href);
  done?.();
}

export function Shell({ me, path, children }: { me: Me; path: string; children: ReactNode }) {
  const [opened, setOpened] = useState(false);
  const payments = !!useInfo()?.payments;
  const visible = areas().filter((area) => me.roles.includes(area.role));
  const current = visible.find((area) => path.startsWith(area.path)) ?? visible[0];
  const close = () => setOpened(false);
  const translated = current?.role !== 'admin'; // khu quản trị chỉ có tiếng Việt
  useEffect(() => { document.title = current ? `${current.label} · PC Cloud` : 'PC Cloud'; }, [current?.label]);
  const name = me.kind === 'local' ? me.username ?? 'admin' : shortId(me.discord_id ?? '');

  return (
    <AppShell header={{ height: 60 }} navbar={{ width: 250, breakpoint: 'sm', collapsed: { mobile: !opened } }} padding={{ base: 'md', sm: 'xl' }}>
      <AppShell.Header px="md">
        <Group h="100%" justify="space-between" wrap="nowrap">
          <Group gap="sm" wrap="nowrap">
            <Burger opened={opened} onClick={() => setOpened(!opened)} hiddenFrom="sm" size="sm" aria-label={opened ? t('nav.close') : t('nav.open')} />
            <a className="brand-link" href="/app/" onClick={(event) => follow(event, '/app/', close)}><Brand /></a>
          </Group>
          <Group gap="sm" wrap="nowrap">
            {translated && <Box visibleFrom="sm"><LanguageSwitch /></Box>}
            <Menu position="bottom-end">
              <Menu.Target>
                <UnstyledButton className="account" title={me.discord_id ? `Discord ${me.discord_id}` : undefined}>
                  <span className="account-name"><b>{name}</b><span>{current?.heading}</span></span>
                  <Icon name="users" />
                </UnstyledButton>
              </Menu.Target>
              <Menu.Dropdown><Menu.Item onClick={() => void logout()}>{t('nav.logout')}</Menu.Item></Menu.Dropdown>
            </Menu>
          </Group>
        </Group>
      </AppShell.Header>
      <AppShell.Navbar p="sm" bg="#faf8f4" aria-label={t('nav.label')}>
        <AppShell.Section grow style={{ overflowY: 'auto' }}>
          {current?.role === 'admin' ? <AdminNav path={path} onNavigate={close} />
            : current && <NavGroup heading={current.heading} path={path} onNavigate={close} items={current.role === 'owner' ? hostNav() : renterNav(payments)} />}
        </AppShell.Section>
        {/* Màn hẹp: thanh đầu trang không đủ chỗ cho ô ngôn ngữ. */}
        {translated && <AppShell.Section hiddenFrom="sm" px={12} pb="sm"><LanguageSwitch /></AppShell.Section>}
        {visible.length > 1 && (
          <AppShell.Section className="nav-switch">
            {visible.filter((area) => area !== current).map((area) => (
              <a key={area.path} href={area.path} onClick={(event) => follow(event, area.path, close)}>
                <Icon name="chevron" size={16} />{t('nav.switchTo', { area: area.label })}
              </a>
            ))}
          </AppShell.Section>
        )}
      </AppShell.Navbar>
      <AppShell.Main>{children}</AppShell.Main>
    </AppShell>
  );
}

// Doanh thu luôn có mặt: tắt thanh toán thì chủ máy vẫn phải xem được số tiền chưa trả.
const hostNav = (): NavItem[] => [
  { href: '/app/host', label: t('nav.host'), icon: 'screen' },
  { href: '/app/host/revenue', label: t('nav.revenue'), icon: 'wallet' },
];
const renterNav = (payments: boolean): NavItem[] => [
  payments ? { href: '/app/me', label: t('nav.wallet'), icon: 'wallet' } : { href: '/app/me', label: t('nav.history'), icon: 'clock' },
];

// i18n: chỉ quản trị (luôn tiếng Việt)
// Tách component để chỉ gọi API quản trị khi đang ở khu quản trị.
function AdminNav({ path, onNavigate }: { path: string; onNavigate: () => void }) {
  // Mỗi số một lời gọi: một API lỗi thì các số khác vẫn cập nhật.
  const sessions = usePoll(async () => (await api<Session[]>('/admin/sessions')).filter(canStop).length, 30_000).data;
  const fleet = usePoll(async () => (await api<Fleet>('/admin/pcs')).pcs.filter(needsAttention).length, 30_000).data;
  const finance = usePoll(async () => (await api<{ count: number }>('/admin/finance/pending')).count, 30_000).data;
  return (
    <>
      <NavGroup heading="Quản trị" path={path} onNavigate={onNavigate} items={[
        { href: '/app/admin/overview', label: 'Tổng quan', icon: 'home' },
        { href: '/app/admin/sessions', label: 'Phiên', icon: 'clock', count: sessions, tone: 'blue' },
        { href: '/app/admin/fleet', label: 'Đội máy', icon: 'screen', count: fleet, tone: 'yellow' },
        { href: '/app/admin/grants', label: 'Lượt thử', icon: 'ticket' },
        { href: '/app/admin/users', label: 'Người dùng', icon: 'users' },
        { href: '/app/admin/finance', label: 'Tài chính', icon: 'wallet', count: finance, tone: 'yellow' },
      ]} />
      <NavGroup heading="Công cụ server" path={path} onNavigate={onNavigate} items={adminTools} />
    </>
  );
}
// i18n: hết

function NavGroup({ heading, items, path, onNavigate }: { heading: string; items: NavItem[]; path: string; onNavigate: () => void }) {
  // Đường dẫn khớp dài nhất: /app/host/revenue không được tô sáng cả "PC của tôi".
  const best = items.filter((item) => path.startsWith(item.href)).sort((a, b) => b.href.length - a.href.length)[0];
  return (
    <div className="nav-group">
      <div className="eyebrow">{heading}</div>
      {items.map((item) => {
        const active = item === best;
        return (
          <NavLink key={item.href} href={item.href} label={item.label} active={active} aria-current={active ? 'page' : undefined}
            leftSection={<Icon name={item.icon} />} onClick={(event) => follow(event, item.href, onNavigate)}
            rightSection={item.count ? <Pill tone={item.tone ?? 'gray'} dot={false}>{item.count}</Pill> : undefined} />
        );
      })}
    </div>
  );
}
