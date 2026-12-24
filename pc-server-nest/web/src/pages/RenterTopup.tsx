import { Anchor, Button, Group, Modal, NumberInput, Stack, Text } from '@mantine/core';
import { useEffect, useRef, useState } from 'react';
import { api, ApiError } from '../api';
import { formatVnd } from '../lib/format';
import { lastEntry, PageOf, received, topupError } from '../lib/money';
import { Callout, CopyId, ErrorText, pasteAmount, usePoll } from '../ui';
import type { WalletEntry } from './Renter';

interface Topup { bank: string; account: string; account_name: string; code: string; min: number; max: number }

const presets = [50_000, 100_000, 200_000, 500_000];

// Nạp tiền dùng chung API với app (/api/v1/payments): không thuộc /api/web nên gọi fetch riêng.
async function loadTopup(): Promise<Topup> {
  const response = await fetch('/api/v1/payments/topup', { credentials: 'same-origin' });
  if (!response.ok) throw new ApiError(response.status, response.status === 404 ? 'Đang tạm ngừng nạp tiền' : await response.text());
  return await response.json() as Topup;
}

const focusOnMount = (element: HTMLElement | null) => element?.focus();

export function TopupModal({ onClose, onReceived }: { onClose: () => void; onReceived: () => void }) {
  const info = usePoll(loadTopup, 300_000);
  const entries = usePoll(() => api<PageOf<WalletEntry>>('/renter/entries'), 4_000);
  const [amount, setAmount] = useState<string | number>(100_000);
  const [chosen, setChosen] = useState<number>();
  const [badQr, setBadQr] = useState(false);
  // Mốc lúc mở khung: khoản nạp có id lớn hơn là tiền vừa về.
  const since = useRef<number>(undefined);
  if (entries.data && since.current === undefined) since.current = lastEntry(entries.data.items);
  const got = entries.data && since.current !== undefined ? received(entries.data.items, since.current) : 0;
  const notify = useRef(onReceived);
  notify.current = onReceived;
  useEffect(() => { if (got) notify.current(); }, [got]);

  const topup = info.data;
  const error = topup && topupError(amount, topup.min, topup.max);
  return (
    <Modal opened onClose={onClose} centered title={<b>Nạp tiền vào ví</b>} closeButtonProps={{ 'aria-label': 'Đóng' }}>
      <Stack gap="md">
        <ErrorText>{info.error || entries.error}</ErrorText>
        {got > 0 && <Callout tone="green" title={`Đã nhận ${formatVnd(got)}`}>Tiền đã vào ví, bạn có thể mở app và thuê máy.</Callout>}
        {!topup ? !info.error && <Text c="dimmed">Đang tải…</Text> : chosen === undefined ? (
          <form onSubmit={(event) => { event.preventDefault(); if (!error) { setBadQr(false); setChosen(Number(amount)); } }}>
            <Stack gap="sm">
              <Group gap="xs">
                {presets.map((value) => (
                  <Button key={value} size="xs" variant={Number(amount) === value ? 'filled' : 'default'} aria-pressed={Number(amount) === value}
                    onClick={() => setAmount(value)}>{formatVnd(value)}</Button>
                ))}
              </Group>
              <NumberInput label="Số tiền (đ)" autoFocus hideControls allowDecimal={false} allowNegative={false} thousandSeparator="." decimalSeparator=","
                value={amount} onChange={setAmount} onPaste={pasteAmount(setAmount)} error={error} />
              <Text c="dimmed" fz={13}>Tiền trong ví chỉ dùng để thuê máy, không rút ra được (<Anchor href="/terms" target="_blank" inherit>Điều khoản</Anchor>, mục 5).</Text>
              <Group justify="flex-end"><Button type="submit" disabled={!!error}>Tạo mã QR</Button></Group>
            </Stack>
          </form>
        ) : (
          <>
            {/* Form vừa biến mất: đưa focus tới nội dung mới để bàn phím và trình đọc màn hình theo kịp. */}
            <Text fw={600} tabIndex={-1} ref={focusOnMount}>Quét mã hoặc chuyển khoản {formatVnd(chosen)}</Text>
            {badQr ? <Callout tone="yellow">Chưa tải được ảnh QR. Bạn vẫn chuyển khoản được theo thông tin bên dưới.</Callout> : (
              <img className="topup-qr" src={`/api/v1/payments/topup/qr?amount=${chosen}`} alt={`Mã QR chuyển ${formatVnd(chosen)}`} onError={() => setBadQr(true)} />
            )}
            <dl className="topup-info">
              <dt>Ngân hàng</dt><dd>{topup.bank}</dd>
              <dt>Số tài khoản</dt><dd><CopyId value={topup.account} /></dd>
              <dt>Chủ tài khoản</dt><dd>{topup.account_name}</dd>
              <dt>Số tiền</dt><dd><CopyId value={String(chosen)} short={formatVnd(chosen)} /></dd>
              <dt>Nội dung</dt><dd><CopyId value={topup.code} /></dd>
            </dl>
            <Callout tone="blue">Giữ nguyên nội dung <b>{topup.code}</b> để tiền tự vào ví. Thường mất dưới 1 phút, trang này tự cập nhật.</Callout>
            <Group justify="space-between">
              <Button variant="subtle" color="gray" onClick={() => setChosen(undefined)}>Đổi số tiền</Button>
              <Button variant="default" onClick={onClose}>{got > 0 ? 'Xong' : 'Đóng'}</Button>
            </Group>
          </>
        )}
      </Stack>
    </Modal>
  );
}
