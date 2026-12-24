import { Anchor, Button, Group, Modal, NumberInput, Stack, Text } from '@mantine/core';
import { useEffect, useRef, useState } from 'react';
import { api, ApiError } from '../api';
import { rich } from '../i18n';
import { formatVnd, numberSeparators } from '../lib/format';
import { currentLang, t } from '../lib/i18n';
import { lastEntry, PageOf, received, topupError } from '../lib/money';
import { Callout, CopyId, ErrorText, pasteAmount, usePoll } from '../ui';
import type { WalletEntry } from './Renter';

interface Topup { bank: string; account: string; account_name: string; code: string; min: number; max: number }

const presets = [50_000, 100_000, 200_000, 500_000];

// Nạp tiền dùng chung API với app (/api/v1/payments): không thuộc /api/web nên gọi fetch riêng.
async function loadTopup(): Promise<Topup> {
  const response = await fetch('/api/v1/payments/topup', { credentials: 'same-origin', headers: { 'X-PC-Lang': currentLang() } });
  if (!response.ok) throw new ApiError(response.status, response.status === 404 ? t('topup.paused') : (await response.text()).trim());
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
    <Modal opened onClose={onClose} centered title={<b>{t('topup.title')}</b>} closeButtonProps={{ 'aria-label': t('ui.close') }}>
      <Stack gap="md">
        <ErrorText>{info.error || entries.error}</ErrorText>
        {got > 0 && <Callout tone="green" title={t('topup.received', { amount: formatVnd(got) })}>{t('topup.receivedText')}</Callout>}
        {!topup ? !info.error && <Text c="dimmed">{t('ui.loading')}</Text> : chosen === undefined ? (
          <form onSubmit={(event) => { event.preventDefault(); if (!error) { setBadQr(false); setChosen(Number(amount)); } }}>
            <Stack gap="sm">
              <Group gap="xs">
                {presets.map((value) => (
                  <Button key={value} size="xs" variant={Number(amount) === value ? 'filled' : 'default'} aria-pressed={Number(amount) === value}
                    onClick={() => setAmount(value)}>{formatVnd(value)}</Button>
                ))}
              </Group>
              <NumberInput label={t('topup.amount')} autoFocus hideControls allowDecimal={false} allowNegative={false} {...numberSeparators()}
                value={amount} onChange={setAmount} onPaste={pasteAmount(setAmount)} error={error} />
              <Text c="dimmed" fz={13}>{rich('topup.note', { link: <Anchor href="/terms" target="_blank" inherit>{t('topup.terms')}</Anchor> })}</Text>
              <Group justify="flex-end"><Button type="submit" disabled={!!error}>{t('topup.create')}</Button></Group>
            </Stack>
          </form>
        ) : (
          <>
            {/* Form vừa biến mất: đưa focus tới nội dung mới để bàn phím và trình đọc màn hình theo kịp. */}
            <Text fw={600} tabIndex={-1} ref={focusOnMount}>{t('topup.scan', { amount: formatVnd(chosen) })}</Text>
            {badQr ? <Callout tone="yellow">{t('topup.noQr')}</Callout> : (
              <img className="topup-qr" src={`/api/v1/payments/topup/qr?amount=${chosen}`} alt={t('topup.qrAlt', { amount: formatVnd(chosen) })} onError={() => setBadQr(true)} />
            )}
            <dl className="topup-info">
              <dt>{t('topup.bank')}</dt><dd>{topup.bank}</dd>
              <dt>{t('topup.account')}</dt><dd><CopyId value={topup.account} /></dd>
              <dt>{t('topup.accountName')}</dt><dd>{topup.account_name}</dd>
              <dt>{t('money.amount')}</dt><dd><CopyId value={String(chosen)} short={formatVnd(chosen)} /></dd>
              <dt>{t('topup.code')}</dt><dd><CopyId value={topup.code} /></dd>
            </dl>
            <Callout tone="blue">{rich('topup.keepCode', { code: <b>{topup.code}</b> })}</Callout>
            <Group justify="space-between">
              <Button variant="subtle" color="gray" onClick={() => setChosen(undefined)}>{t('topup.change')}</Button>
              <Button variant="default" onClick={onClose}>{t(got > 0 ? 'topup.done' : 'ui.close')}</Button>
            </Group>
          </>
        )}
      </Stack>
    </Modal>
  );
}
