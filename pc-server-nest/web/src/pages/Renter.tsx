import { Button, Group, Paper, SegmentedControl, Stack, Text, Title } from '@mantine/core';
import { useState } from 'react';
import { api } from '../api';
import { Icon } from '../icons';
import { useInfo } from '../info';
import { formatShort, formatTime, formatVnd } from '../lib/format';
import {
  endReason, entryLabel, FreeRow, freeStart, freeStatus, formatSigned, MoneyTone, PageOf, rentalMinutes, rentalMoney, RentalRow, rentalStatus,
} from '../lib/money';
import { allRows, PagedFooter, PagedTable, usePaged } from '../paged';
import { Callout, CopyId, DataTable, ErrorText, Page, Pill, Stat, usePoll } from '../ui';
import { JoinHost } from './Login';
import { TopupModal } from './RenterTopup';

export interface Wallet { enabled: boolean; balance: number; held: number; available: number }
export interface WalletEntry { id: number; kind: string; amount: number; at: number; reason: string; bank: string; reference: string; name: string }
interface Rental extends RentalRow { id: number; attempt: string; name: string; price: number; created_ms: number; ended_ms: number }
interface Free extends FreeRow { attempt: string; name: string }

// Khu người thuê: tiền và lịch sử. Chọn máy và chơi vẫn chỉ ở app.
export function RenterPage({ owner }: { owner: boolean }) {
  const { payments } = useInfo();
  const wallet = usePoll(() => api<Wallet>('/renter/wallet'), 15_000);
  const [tab, setTab] = useState('rentals');
  const [topup, setTopup] = useState(false);
  // Tắt thanh toán mà ví còn tiền thì vẫn phải cho người thuê thấy tiền của mình.
  const showMoney = payments || !!wallet.data?.balance || !!wallet.data?.held;
  return (
    <Page title={showMoney ? 'Ví và lịch sử thuê' : 'Lịch sử thuê'} description="Chọn máy và chơi trong app PC Cloud trên Windows, đăng nhập cùng tài khoản Discord này."
      actions={<Button component="a" href="/download/client" variant="default" leftSection={<Icon name="download" size={16} />}>Tải app PC Cloud</Button>}>
      {topup && <TopupModal onClose={() => setTopup(false)} onReceived={() => void wallet.refresh()} />}
      <ErrorText>{wallet.error}</ErrorText>
      {showMoney && (
        <Paper withBorder radius="lg" p="md" component="section" aria-label="Ví">
          <Group justify="space-between" align="center" gap="md">
            <div className="stats wallet-stats">
              <Stat label="Dùng được ngay" value={wallet.data && formatVnd(wallet.data.available)} />
              <Stat label="Đang giữ cho phiên thuê" value={wallet.data && formatVnd(wallet.data.held)} hint={wallet.data?.held ? 'phần không dùng sẽ trả lại' : undefined} />
            </div>
            {payments && <Button size="md" onClick={() => setTopup(true)} leftSection={<Icon name="plus" size={16} />}>Nạp tiền</Button>}
          </Group>
          <Text c="dimmed" fz={13} mt="sm">
            {payments ? 'Khi thuê, app giữ trước tiền cho thời lượng bạn chọn và chỉ trừ số phút đã dùng. Tiền trong ví chỉ dùng để thuê máy, không rút ra được.'
              : 'Đang tạm ngừng thu tiền. Số dư của bạn vẫn được giữ nguyên.'}
          </Text>
        </Paper>
      )}
      {showMoney && (
        <div className="scroll-x">
          <SegmentedControl aria-label="Chọn lịch sử" value={tab} onChange={setTab}
            data={[{ value: 'rentals', label: 'Lịch sử thuê' }, { value: 'entries', label: 'Nạp tiền và hoàn tiền' }]} />
        </div>
      )}
      <Stack gap="sm">{showMoney && tab === 'entries' ? <Entries /> : <Rentals money={showMoney} />}</Stack>
      {!owner && (
        <Paper withBorder radius="lg" p="md">
          <Title order={2} fz={18}>Có PC muốn cho thuê?</Title>
          <Text c="dimmed" fz={13} mt={4}>PC Windows + GPU NVIDIA cho người khác thuê được khi bạn không dùng.</Text>
          <JoinHost variant="default" />
        </Paper>
      )}
    </Page>
  );
}

interface Line { attempt: string; name: string; at: number; tone: MoneyTone; label: string; reason: string; minutes: string; price: string; money: string; note: string }

function rentalLine(rental: Rental): Line {
  const { tone, label } = rentalStatus(rental);
  const { text, note } = rentalMoney(rental);
  return {
    attempt: rental.attempt, name: rental.name, at: rental.started_ms || rental.created_ms, tone, label, reason: endReason(rental, true),
    minutes: rentalMinutes(rental), price: formatVnd(rental.price) + '/giờ', money: text, note,
  };
}

function freeLine(free: Free): Line {
  return {
    attempt: free.attempt, name: free.name, at: freeStart(free), ...freeStatus(free), reason: '',
    minutes: free.minutes + ' phút', price: 'Lượt miễn phí', money: '0 đ', note: '',
  };
}

function Rentals({ money }: { money: boolean }) {
  const paged = usePaged<Rental, PageOf<Rental> & { free: Free[] }>('/renter/rentals');
  const lines = paged.items && [...paged.items.map(rentalLine), ...paged.first!.free.map(freeLine)].sort((a, b) => b.at - a.at);
  return (
    <>
      <DataTable items={lines} trackBy="attempt" filter={false} pageSize={allRows} empty="Bạn chưa thuê máy nào." columns={[
        { id: 'at', header: 'Bắt đầu', cell: (l) => <span title={formatTime(l.at)}>{formatShort(l.at)}</span> },
        { id: 'pc', header: 'Máy', cell: (l) => <><b>{l.name}</b><div className="sub">{l.price}</div></> },
        { id: 'state', header: 'Trạng thái', cell: (l) => <><Pill tone={l.tone}>{l.label}</Pill>{l.reason && <div className="sub">{l.reason}</div>}</> },
        { id: 'minutes', header: money ? 'Đã dùng/đã đặt' : 'Thời lượng', cell: (l) => l.minutes },
        ...(money ? [{ id: 'money', header: 'Tiền', cell: (l: Line) => <><b>{l.money}</b>{l.note && <div className="sub">{l.note}</div>}</> }] : []),
        { id: 'attempt', header: 'Mã phiên', cell: (l) => <CopyId value={l.attempt} short={l.attempt.slice(0, 8)} /> },
      ]} />
      <PagedFooter paged={paged} />
      <Text c="dimmed" fz={13}>Cần hỗ trợ về một phiên thì gửi mã phiên cho quản trị. Lượt miễn phí chỉ hiện lần gần nhất ở mỗi máy.</Text>
    </>
  );
}

function Entries() {
  const paged = usePaged<WalletEntry>('/renter/entries');
  return (
    <>
      <PagedTable paged={paged} empty="Chưa có khoản nào." columns={[
        { id: 'at', header: 'Thời gian', cell: (e) => <span title={formatTime(e.at)}>{formatShort(e.at)}</span> },
        { id: 'kind', header: 'Loại', cell: (e) => <><b>{entryLabel(e.kind)}</b>{e.name && <div className="sub">{e.name}</div>}</> },
        { id: 'amount', header: 'Số tiền', cell: (e) => <b>{formatSigned(e.amount)}</b> },
        { id: 'detail', header: 'Chi tiết', cell: (e) => e.kind === 'topup' ? [e.bank, e.reference].filter(Boolean).join(' · ') || '—' : e.reason || '—' },
      ]} />
      <Callout tone="gray">Đã chuyển khoản mà quá 15 phút chưa thấy ở đây: gửi cho quản trị Discord ID, số tiền và mã giao dịch của ngân hàng.</Callout>
    </>
  );
}
