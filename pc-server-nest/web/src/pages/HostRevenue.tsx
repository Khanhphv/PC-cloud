import { Text } from '@mantine/core';
import { formatShort, formatTime, formatVnd } from '../lib/format';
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
    <Page title="Doanh thu" description={`Tiền thuê máy sau khi trừ phí nền tảng${total?.fee_bps != null ? ` (hiện ${formatPercent(total.fee_bps)}, tính theo tỷ lệ lúc khách giữ máy)` : ''}. Quản trị chuyển khoản cho bạn rồi ghi vào đây.`}>
      {total && !total.enabled && <Callout tone="gray">{total.earned || total.owed || total.paid ? 'Đang tạm ngừng thu tiền thuê. Số tiền chưa trả cho bạn vẫn được giữ nguyên.'
        : 'PC Cloud chưa thu tiền thuê. Lượt chơi miễn phí không tạo doanh thu.'}</Callout>}
      <div className="stats">
        <Stat label="Chưa trả cho bạn" value={money(total?.owed)} />
        <Stat label="Tháng này" value={money(total?.earned_month)} />
        <Stat label="Tổng doanh thu" value={money(total?.earned)} />
        <Stat label="Đã chuyển khoản" value={money(total?.paid)} />
      </div>
      <PagedTable paged={paged} empty="Chưa có doanh thu." columns={[
        { id: 'at', header: 'Thời gian', cell: (e) => <span title={formatTime(e.at)}>{formatShort(e.at)}</span> },
        { id: 'kind', header: 'Loại', cell: (e) => <><b>{e.kind === 'refund' ? 'Hoàn tiền cho khách' : entryLabel(e.kind)}</b>{e.name && <div className="sub">{e.name}</div>}</> },
        { id: 'detail', header: 'Chi tiết', cell: (e) => e.kind === 'earning'
          ? `${e.used_minutes} phút · khách trả ${formatVnd(e.charged)}, phí ${formatVnd(e.fee)}` : e.reason || '—' },
        { id: 'amount', header: 'Số tiền', cell: (e) => <b>{e.kind === 'payout' ? 'Bạn đã nhận ' + formatVnd(-e.amount) : formatSigned(e.amount)}</b> },
      ]} />
      <Text c="dimmed" fz={13}>Tiền tính theo số phút khách đã dùng, từ lúc lên hình. Thấy sai thì gửi quản trị tên máy và thời gian.</Text>
    </Page>
  );
}
