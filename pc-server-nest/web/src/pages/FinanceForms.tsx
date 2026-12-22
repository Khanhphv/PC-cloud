import { Button, Group, Modal, NumberInput, Select, Stack, Text, TextInput } from '@mantine/core';
import { FormEvent, ReactNode, useState } from 'react';
import { api } from '../api';
import { formatVnd, requestId, validDiscordId } from '../lib/format';
import { manualError, reasonError } from '../lib/money';
import { Notice, useAction, usePoll } from '../ui';
import type { Users } from './admin-types';

// Khung form chung: chạy xong thì đóng, lỗi thì giữ nguyên nội dung đã nhập để sửa.
function FormModal({ title, action, danger, valid, submit, success, onClose, onDone, children }: {
  title: string; action: string; danger?: boolean; valid: boolean; submit: () => Promise<unknown>; success: string;
  onClose: () => void; onDone: (text: string) => void; children: ReactNode;
}) {
  const { busy, message, run, clear } = useAction();
  const send = async (event: FormEvent) => {
    event.preventDefault();
    if (valid && !busy && await run(submit, success)) onDone(success);
  };
  return (
    <Modal opened onClose={onClose} centered title={<b>{title}</b>} closeButtonProps={{ 'aria-label': 'Đóng' }}>
      <form onSubmit={(event) => void send(event)}>
        <Stack gap="sm">
          {children}
          <Notice message={message} onDismiss={clear} />
          <Group justify="flex-end" gap="xs">
            <Button variant="default" onClick={onClose}>Huỷ</Button>
            <Button type="submit" color={danger ? '#c4261b' : undefined} loading={busy} disabled={!valid}>{action}</Button>
          </Group>
        </Stack>
      </form>
    </Modal>
  );
}

export interface MoneyAction {
  path: string; title: string; action: string; intro: ReactNode; success: string;
  // Ai đọc được lý do: ghi rõ để quản trị không viết điều nội bộ vào đó.
  reasonLabel?: string; reasonHint: string;
  amount?: number; negative?: boolean; max?: number;
}

// Mọi thao tác ghi sổ cái: số tiền + lý do. Mã yêu cầu sinh một lần khi mở form, bấm hai lần hoặc gửi
// lại sau khi mất mạng thì server chỉ ghi một lần.
export function MoneyForm({ form, onClose, onDone }: { form: MoneyAction; onClose: () => void; onDone: (text: string) => void }) {
  const [amount, setAmount] = useState<string | number>(form.amount ?? '');
  const [reason, setReason] = useState('');
  const [request] = useState(() => requestId());
  const amountError = manualError(amount, form);
  const badReason = reasonError(reason);
  return (
    <FormModal title={form.title} action={form.action} valid={!amountError && !badReason} success={form.success} onClose={onClose} onDone={onDone}
      submit={() => api(form.path, 'POST', { request, amount: Number(amount), reason: reason.trim() })}>
      <Text fz={13} component="div">{form.intro}</Text>
      <NumberInput label="Số tiền (đ)" data-autofocus hideControls allowDecimal={false} allowNegative={!!form.negative} thousandSeparator="." decimalSeparator=","
        description={form.negative ? 'Số âm để trừ' : form.max !== undefined ? 'Tối đa ' + formatVnd(form.max) : undefined}
        value={amount} onChange={setAmount} error={amount === '' ? undefined : amountError} />
      <TextInput label={form.reasonLabel ?? 'Lý do'} description={form.reasonHint} maxLength={200} value={reason}
        onChange={(event) => setReason(event.currentTarget.value)} error={reason ? badReason : undefined} />
    </FormModal>
  );
}

export interface BankRow {
  id: number; reference: string; amount: number; content: string; bank: string; paid_at: string; status: string; reason: string; discord: string; handled_by: string;
}

function TransferInfo({ row }: { row: BankRow }) {
  return (
    <Text fz={13} component="div">
      <b>{formatVnd(row.amount)}</b> · {row.bank} · {row.paid_at}<br />Nội dung: <code>{row.content || '(trống)'}</code>
      {row.reason && <><br />Lý do chờ: {row.reason}</>}
    </Text>
  );
}

export function CreditForm({ row, onClose, onDone }: { row: BankRow; onClose: () => void; onDone: (text: string) => void }) {
  const users = usePoll(() => api<Users>('/admin/users'), 60_000);
  const [discord, setDiscord] = useState<string | null>(row.discord || null);
  const [query, setQuery] = useState(row.discord);
  const known = users.data?.renters.map((renter) => renter.discord_id) ?? [];
  // Người đã bị thu hồi quyền vẫn còn ví: cho dán Discord ID không có trong danh sách, server kiểm lại.
  const typed = query.trim();
  const data = validDiscordId(typed) && !known.includes(typed) ? [typed, ...known] : known;
  return (
    <FormModal title="Cộng giao dịch vào ví" action="Cộng vào ví" valid={!!discord} success="Đã cộng tiền vào ví" onClose={onClose} onDone={onDone}
      submit={() => api(`/admin/finance/bank/${row.id}/credit`, 'POST', { discord })}>
      <TransferInfo row={row} />
      <Select label="Người thuê (Discord ID)" placeholder="Chọn hoặc dán Discord ID" searchable data={data} value={discord} onChange={setDiscord}
        searchValue={query} onSearchChange={setQuery} nothingFoundMessage="Không có" />
      <Text c="dimmed" fz={13}>Kiểm tra kỹ người nhận: cộng rồi thì không chuyển sang người khác được, chỉ trừ lại bằng điều chỉnh ví.</Text>
    </FormModal>
  );
}

export function IgnoreForm({ row, onClose, onDone }: { row: BankRow; onClose: () => void; onDone: (text: string) => void }) {
  const [reason, setReason] = useState('');
  const bad = reasonError(reason);
  return (
    <FormModal title="Bỏ qua giao dịch" action="Bỏ qua" valid={!bad} success="Đã bỏ qua giao dịch" onClose={onClose} onDone={onDone}
      submit={() => api(`/admin/finance/bank/${row.id}/ignore`, 'POST', { reason: reason.trim() })}>
      <TransferInfo row={row} />
      <TextInput label="Lý do" description="Chỉ quản trị đọc được" data-autofocus maxLength={200} value={reason}
        onChange={(event) => setReason(event.currentTarget.value)} error={reason ? bad : undefined} />
      <Text c="dimmed" fz={13}>Giao dịch vẫn được lưu; sau này vẫn cộng vào ví được.</Text>
    </FormModal>
  );
}

export interface AdminRental {
  id: number; attempt: string; name: string; renter: string; owner: string; status: string; price: number; minutes: number; hold: number; used_minutes: number;
  charged: number; fee: number; earning: number; refunded: number; created_ms: number; started_ms: number; ended_ms: number; end_reason: string; flagged: number;
}

export function refundForm(rental: AdminRental): MoneyAction {
  const left = rental.charged - rental.refunded;
  return {
    path: `/admin/finance/rentals/${rental.attempt}/refund`, title: 'Hoàn tiền phiên thuê', action: 'Hoàn tiền', success: 'Đã hoàn tiền vào ví người thuê',
    intro: <>{rental.name}: đã trừ {formatVnd(rental.charged)}{rental.refunded > 0 && `, đã hoàn ${formatVnd(rental.refunded)}`}. Phần chủ máy nhận sẽ giảm theo cùng tỷ lệ.</>,
    reasonHint: 'Người thuê và chủ máy đều đọc được', amount: left, max: left,
  };
}
