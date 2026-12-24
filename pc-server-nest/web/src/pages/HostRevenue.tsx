import { Text } from '@mantine/core';
import { formatShort, formatTime, formatVnd } from '../lib/format';
import { t } from '../lib/i18n';
import { entryLabel, formatPercent, formatSigned, PageOf } from '../lib/money';
import { PagedTable, usePaged } from '../paged';
import { Callout, Page, Stat } from '../ui';

interface RevenueEntry {
  id: number; kind: string; amount: number; at: number; reason: string; agent: string; name: string; used_minutes: number; charged: number; fee: number;
}
interface Revenue extends PageOf<RevenueEntry> { enabled: boolean; fee_bps: number | null; owed: number; earned: number; earned_month: number; paid: number }

export function RevenuePage() {
  const paged = usePaged<RevenueEntry, Revenue>('/host/revenue');
  const total = paged.first;
  const money = (value: number | undefined) => value === undefined ? undefined : formatVnd(value);
  return (
    <Page title={t('nav.revenue')} description={t('revenue.description', { fee: total?.fee_bps != null ? t('revenue.fee', { percent: formatPercent(total.fee_bps) }) : '' })}>
      {total && !total.enabled && <Callout tone="gray">{t(total.earned || total.owed || total.paid ? 'revenue.pausedOwed' : 'revenue.pausedNew')}</Callout>}
      <div className="stats money">
        <Stat label={t('revenue.owed')} value={money(total?.owed)} />
        <Stat label={t('revenue.month')} value={money(total?.earned_month)} />
        <Stat label={t('revenue.total')} value={money(total?.earned)} />
        <Stat label={t('revenue.paid')} value={money(total?.paid)} />
      </div>
      <PagedTable paged={paged} empty={t('revenue.empty')} columns={[
        { id: 'at', header: t('money.time'), cell: (e) => <span title={formatTime(e.at)}>{formatShort(e.at)}</span> },
        { id: 'kind', header: t('money.kind'), cell: (e) => <><b>{e.kind === 'refund' ? t('revenue.refund') : entryLabel(e.kind)}</b>{e.name && <div className="sub">{e.name}</div>}</> },
        { id: 'detail', header: t('money.detail'), cell: (e) => e.kind === 'earning'
          ? t('revenue.line', { count: e.used_minutes, charged: formatVnd(e.charged), fee: formatVnd(e.fee) }) : e.reason || '—' },
        { id: 'amount', header: t('money.amount'), cell: (e) => <b>{e.kind === 'payout' ? t('revenue.payout', { amount: formatVnd(-e.amount) }) : formatSigned(e.amount)}</b> },
      ]} />
      <Text c="dimmed" fz={13}>{t('revenue.help')}</Text>
    </Page>
  );
}
