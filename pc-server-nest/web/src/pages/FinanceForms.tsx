import { Autocomplete, Button, Group, Modal, NumberInput, SegmentedControl, Stack, Text, TextInput } from '@mantine/core';
import { FormEvent, ReactNode, useState } from 'react';
import { api, ApiError } from '../api';
import { formatVnd, requestId, validDiscordId } from '../lib/format';
import { formatPercent, manualError, normalizePercent, percentError, reasonError } from '../lib/money';
import { Callout, Notice, pasteAmount, useAction, usePoll } from '../ui';
import type { Users } from './admin-types';

// Không nhận được trả lời của server thì có thể đã ghi rồi: phải nói rõ, đừng báo "thất bại".
const isUnclear = (cause: unknown) => !(cause instanceof ApiError) || cause.status >= 500;

async function sendMoney(submit: () => Promise<unknown>) {
  try {
    await submit();
  } catch (cause) {
    throw isUnclear(cause) ? new ApiError(0, 'Mất kết nối, chưa rõ đã ghi hay chưa. Bấm gửi lại: server không ghi hai lần cho cùng một thao tác.') : cause;
  }
}

// Khung form chung: chạy xong thì đóng, lỗi thì giữ nguyên nội dung đã nhập để sửa. Đang gửi thì không
// đóng được, để người làm luôn thấy kết quả.
function FormModal({ title, action, danger, valid, submit, success, onClose, onDone, children }: {
  title: string; action: string; danger?: boolean; valid: boolean; submit: () => Promise<unknown>; success: string;
  onClose: () => void; onDone: (text: string) => void; children: ReactNode;
}) {
  const { busy, message, run, clear } = useAction();
  const send = async (event: FormEvent) => {
    event.preventDefault();
    if (valid && !busy && await run(() => sendMoney(submit), success)) onDone(success);
  };
  return (
    <Modal opened onClose={() => { if (!busy) onClose(); }} centered title={<b>{title}</b>} closeButtonProps={{ 'aria-label': 'Đóng', disabled: busy }}>
      <form onSubmit={(event) => void send(event)}>
        <Stack gap="sm">
          {children}
          <Notice message={message} onDismiss={clear} />
          <Group justify="flex-end" gap="xs">
            <Button variant="default" disabled={busy} onClick={onClose}>Huỷ</Button>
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
  amount?: number; signed?: boolean; max?: number;
}

// Mã yêu cầu của các thao tác chưa rõ kết quả, theo đường dẫn (gồm loại thao tác và tài khoản). Đóng form
// rồi mở lại vẫn dùng mã cũ, nên làm lại đúng thao tác đó thì server chỉ ghi một lần.
const unresolved = new Map<string, string>();

async function sendOnce(path: string, body: Record<string, unknown>) {
  const request = unresolved.get(path) ?? requestId();
  unresolved.set(path, request);
  try {
    await api(path, 'POST', { request, ...body });
  } catch (cause) {
    if (!isUnclear(cause)) unresolved.delete(path);
    throw cause;
  }
  unresolved.delete(path);
}

const sendEntry = (path: string, amount: number, reason: string) => sendOnce(path, { amount, reason });

// Mọi thao tác ghi sổ cái: số tiền + lý do.
export function MoneyForm({ form, onClose, onDone }: { form: MoneyAction; onClose: () => void; onDone: (text: string) => void }) {
  const [amount, setAmount] = useState<string | number>(form.amount ?? '');
  const [reason, setReason] = useState('');
  const [minus, setMinus] = useState(false);
  const [retrying] = useState(() => unresolved.has(form.path));
  // Ô nhập không nhận dấu trừ: dán số âm mà lặng lẽ bỏ dấu thì trừ thành cộng.
  const paste = pasteAmount((value) => {
    const negative = Number(value) < 0;
    if (negative && form.signed) setMinus(true);
    setAmount(!negative ? value : form.signed ? -Number(value) : '');
  });
  const amountError = manualError(amount, form.max);
  const badReason = reasonError(reason);
  return (
    <FormModal title={form.title} action={form.action} valid={!amountError && !badReason} success={form.success} onClose={onClose} onDone={onDone}
      submit={() => sendEntry(form.path, minus ? -Number(amount) : Number(amount), reason.trim())}>
      <Text fz={13} component="div">{form.intro}</Text>
      {retrying && <Callout tone="yellow">Lần gửi trước chưa rõ đã ghi hay chưa. Gửi lại đúng số tiền đó: nếu đã ghi rồi thì server không ghi thêm.</Callout>}
      {form.signed && <SegmentedControl aria-label="Cộng hay trừ" value={minus ? 'minus' : 'plus'} onChange={(value) => setMinus(value === 'minus')}
        data={[{ value: 'plus', label: 'Cộng tiền' }, { value: 'minus', label: 'Trừ tiền' }]} />}
      <NumberInput label="Số tiền (đ)" data-autofocus hideControls allowDecimal={false} allowNegative={false} thousandSeparator="." decimalSeparator=","
        description={form.max !== undefined ? 'Tối đa ' + formatVnd(form.max) : undefined}
        value={amount} onChange={setAmount} onPaste={paste} error={amount === '' ? undefined : amountError} />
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
  // Gửi đúng chữ đang hiện trong ô. Người đã bị thu hồi quyền không có trong gợi ý nhưng vẫn còn ví:
  // dán Discord ID được, server kiểm lại.
  const [typed, setTyped] = useState(row.discord);
  const discord = typed.trim();
  const valid = validDiscordId(discord);
  return (
    <FormModal title="Cộng giao dịch vào ví" action="Cộng vào ví" valid={valid} success={`Đã cộng ${formatVnd(row.amount)} vào ví ${discord}`} onClose={onClose} onDone={onDone}
      submit={() => api(`/admin/finance/bank/${row.id}/credit`, 'POST', { discord })}>
      <TransferInfo row={row} />
      <Autocomplete label="Người thuê (Discord ID)" placeholder="Chọn hoặc dán Discord ID" data-autofocus value={typed} onChange={setTyped}
        data={[...new Set(users.data?.renters.map((renter) => renter.discord_id))]} error={discord && !valid ? 'Discord ID chỉ gồm chữ số' : undefined} />
      {valid && <Text fz={13} aria-live="polite">Cộng <b>{formatVnd(row.amount)}</b> cho <code>{discord}</code></Text>}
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
  charged: number; fee: number; fee_bps: number; earning: number; refunded: number; created_ms: number; started_ms: number; ended_ms: number; end_reason: string; flagged: number;
}

export function refundForm(rental: AdminRental): MoneyAction {
  const left = rental.charged - rental.refunded;
  return {
    path: `/admin/finance/rentals/${rental.attempt}/refund`, title: 'Hoàn tiền phiên thuê', action: 'Hoàn tiền', success: 'Đã hoàn tiền vào ví người thuê',
    intro: <>{rental.name}: đã trừ {formatVnd(rental.charged)}{rental.refunded > 0 && `, đã hoàn ${formatVnd(rental.refunded)}`}. Phần chủ máy nhận sẽ giảm theo cùng tỷ lệ.</>,
    reasonHint: 'Người thuê và chủ máy đều đọc được', amount: left, max: left,
  };
}

const feePath = '/admin/finance/fees/platform';

// Đổi tỷ lệ phí nền tảng. Chỉ áp dụng cho phiên giữ máy từ lúc đổi; phiên đang chạy và đã chốt giữ
// tỷ lệ đã chụp của chúng (server không đọc lại bảng phí khi chốt hay hoàn).
export function FeeForm({ current, onClose, onDone }: { current: number | null; onClose: () => void; onDone: (text: string) => void }) {
  const [percent, setPercent] = useState('');
  const [reason, setReason] = useState('');
  const [retrying] = useState(() => unresolved.has(feePath));
  const badPercent = percentError(percent);
  const badReason = reasonError(reason);
  // Hiện lại con số sắp áp dụng để gõ nhầm "25" thay vì "2,5" còn kịp thấy trước khi bấm.
  const next = badPercent ? undefined : formatPercent(Math.round(Number(normalizePercent(percent)) * 100));
  return (
    <FormModal title="Đổi phí nền tảng" action={next ? `Đổi phí thành ${next}` : 'Đổi phí'} valid={!badPercent && !badReason}
      success={`Đã đổi phí nền tảng thành ${next}`} onClose={onClose} onDone={onDone}
      submit={() => sendOnce(feePath, { percent: normalizePercent(percent), reason: reason.trim() })}>
      <Text fz={13} component="div">
        {current === null ? 'Chưa có tỷ lệ phí nào: phiên trả tiền chưa giữ máy được tới khi đặt.'
          : <>Đang áp dụng <b>{formatPercent(current)}</b> trên tiền thuê, phần còn lại là của chủ máy.</>}
        {' '}Tỷ lệ mới chỉ tính cho phiên giữ máy từ giờ; phiên đang chạy giữ nguyên tỷ lệ lúc giữ máy.
      </Text>
      {retrying && <Callout tone="yellow">Lần gửi trước chưa rõ đã ghi hay chưa. Gửi lại <b>đúng tỷ lệ đó</b>: đã ghi rồi thì server không ghi thêm, gửi tỷ lệ khác thì server từ chối.</Callout>}
      <TextInput label="Phí mới (%)" description="Từ 0 đến 100, tối đa 2 số lẻ, ví dụ 1 hoặc 2,5" data-autofocus inputMode="decimal" maxLength={6}
        value={percent} onChange={(event) => setPercent(event.currentTarget.value)} error={percent ? badPercent : undefined} />
      <TextInput label="Lý do" description="Chỉ quản trị đọc được; chủ máy chỉ thấy tỷ lệ mới" maxLength={200} value={reason}
        onChange={(event) => setReason(event.currentTarget.value)} error={reason ? badReason : undefined} />
    </FormModal>
  );
}
