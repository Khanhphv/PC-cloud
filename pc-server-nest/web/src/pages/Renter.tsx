import { Button, Group, Paper, SegmentedControl, Stack, Text, Title } from '@mantine/core';
import { useState } from 'react';
import { api } from '../api';
import { Icon } from '../icons';
import { formatShort, formatTime, formatVnd } from '../lib/format';
import { t } from '../lib/i18n';
import {
  endReason, entryLabel, FreeRow, freeStart, freeStatus, formatSigned, MoneyTone, PageOf, rentalMinutes, rentalMoney, RentalRow, rentalStatus,
} from '../lib/money';
import { allRows, PagedFooter, PagedTable, usePaged } from '../paged';
import { Callout, CopyId, DataTable, ErrorText, Page, Pill, Stat, usePoll } from '../ui';
import { JoinHost } from './Login';
import { TopupModal } from './RenterTopup';

export interface Wallet { enabled: boolean; balance: number; held: number; available: number }
export interface WalletEntry { id: number; kind: string; amount: number; at: number; reason: string; bank: string; reference: string; name: string }
interface Rental extends RentalRow { id: number; attempt: string; name: string; price: number; created_ms: number }
interface Free extends FreeRow { attempt: string; name: string }

// Khu người thuê: tiền và lịch sử. Chọn máy và chơi vẫn chỉ ở app.
export function RenterPage({ owner }: { owner: boolean }) {
  const wallet = usePoll(() => api<Wallet>('/renter/wallet'), 15_000);
  const [tab, setTab] = useState('rentals');
  const [topup, setTopup] = useState(false);
  const payments = !!wallet.data?.enabled;
  // Tắt thanh toán mà ví còn tiền thì vẫn phải cho người thuê thấy tiền của mình.
  const showMoney = payments || !!wallet.data?.balance || !!wallet.data?.held;
  return (
    <Page title={t(showMoney ? 'renter.titleMoney' : 'renter.title')} description={t('renter.description')}
      actions={<Button component="a" href="/download/client" variant="default" leftSection={<Icon name="download" size={16} />}>{t('renter.download')}</Button>}>
      {topup && <TopupModal onClose={() => setTopup(false)} onReceived={() => void wallet.refresh()} />}
      <ErrorText>{wallet.error}</ErrorText>
      {showMoney && (
        <Paper withBorder radius="lg" p="md" component="section" aria-label={t('renter.wallet')}>
          <Group justify="space-between" align="center" gap="md">
            <div className="stats money wallet-stats">
              <Stat label={t('renter.available')} value={wallet.data && formatVnd(wallet.data.available)} />
              <Stat label={t('renter.held')} value={wallet.data && formatVnd(wallet.data.held)} hint={wallet.data?.held ? t('renter.heldHint') : undefined} />
            </div>
            {payments && <Button size="md" onClick={() => setTopup(true)} leftSection={<Icon name="plus" size={16} />}>{t('renter.topup')}</Button>}
          </Group>
          <Text c="dimmed" fz={13} mt="sm">
            {t(payments ? 'renter.walletNote' : 'renter.paused')}
          </Text>
        </Paper>
      )}
      {showMoney && (
        <div className="scroll-x">
          <SegmentedControl aria-label={t('renter.chooseHistory')} value={tab} onChange={setTab}
            data={[{ value: 'rentals', label: t('renter.title') }, { value: 'entries', label: t('renter.moneyTab') }]} />
        </div>
      )}
      <Stack gap="sm">{showMoney && tab === 'entries' ? <Entries /> : <Rentals money={showMoney} />}</Stack>
      {!owner && (
        <Paper withBorder radius="lg" p="md">
          <Title order={2} fz={18}>{t('renter.ownPc')}</Title>
          <Text c="dimmed" fz={13} mt={4}>{t('renter.ownPcText')}</Text>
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
    minutes: rentalMinutes(rental), price: t('host.perHour', { price: formatVnd(rental.price) }), money: text, note,
  };
}

function freeLine(free: Free): Line {
  return {
    attempt: free.attempt, name: free.name, at: freeStart(free), ...freeStatus(free), reason: '',
    minutes: t('rental.minutes', { count: free.minutes }), price: t('renter.free'), money: formatVnd(0), note: '',
  };
}

function Rentals({ money }: { money: boolean }) {
  const paged = usePaged<Rental, PageOf<Rental> & { free: Free[] }>('/renter/rentals');
  const lines = paged.items && [...paged.items.map(rentalLine), ...paged.first!.free.map(freeLine)].sort((a, b) => b.at - a.at);
  return (
    <>
      <DataTable items={lines} trackBy="attempt" filter={false} pageSize={allRows} empty={t('renter.empty')} columns={[
        { id: 'at', header: t('renter.start'), cell: (l) => <span title={formatTime(l.at)}>{formatShort(l.at)}</span> },
        { id: 'pc', header: t('host.pc'), cell: (l) => <><b>{l.name}</b><div className="sub">{l.price}</div></> },
        { id: 'state', header: t('host.state'), cell: (l) => <><Pill tone={l.tone}>{l.label}</Pill>{l.reason && <div className="sub">{l.reason}</div>}</> },
        { id: 'minutes', header: t(money ? 'renter.usedBooked' : 'renter.length'), cell: (l) => l.minutes },
        ...(money ? [{ id: 'money', header: t('renter.cost'), cell: (l: Line) => <><b>{l.money}</b>{l.note && <div className="sub">{l.note}</div>}</> }] : []),
        { id: 'attempt', header: t('renter.session'), cell: (l) => <CopyId value={l.attempt} short={l.attempt.slice(0, 8)} /> },
      ]} />
      <PagedFooter paged={paged} />
      <Text c="dimmed" fz={13}>{t('renter.help')}</Text>
    </>
  );
}

function Entries() {
  const paged = usePaged<WalletEntry>('/renter/entries');
  return (
    <>
      <PagedTable paged={paged} empty={t('renter.noEntries')} columns={[
        { id: 'at', header: t('money.time'), cell: (e) => <span title={formatTime(e.at)}>{formatShort(e.at)}</span> },
        { id: 'kind', header: t('money.kind'), cell: (e) => <><b>{entryLabel(e.kind)}</b>{e.name && <div className="sub">{e.name}</div>}</> },
        { id: 'amount', header: t('money.amount'), cell: (e) => <b>{formatSigned(e.amount)}</b> },
        { id: 'detail', header: t('money.detail'), cell: (e) => e.kind === 'topup' ? [e.bank, e.reference].filter(Boolean).join(' · ') || '—' : e.reason || '—' },
      ]} />
      <Callout tone="gray">{t('renter.missing')}</Callout>
    </>
  );
}
