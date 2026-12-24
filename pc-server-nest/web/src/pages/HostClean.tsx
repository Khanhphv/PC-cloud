import { Button, Checkbox, Group, Modal, Stack, Text } from '@mantine/core';
import { useState } from 'react';
import { api } from '../api';
import { t } from '../lib/i18n';
import type { Pc } from '../lib/pcs';
import { CopyId, ErrorText } from '../ui';

const checks = ['clean.stores', 'clean.browser', 'clean.files'] as const;

// Dọn máy sau phiên thuê: phải tích đủ các mục mới xác nhận được. Mở từ nút "Xác nhận sạch",
// từ tray hoặc link /app/host?pc=<agent>&action=clean.
export function CleanModal({ pc, onClose, onDone }: { pc: Pc; onClose: () => void; onDone: () => void }) {
  const [done, setDone] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const attempt = pc.lease?.attempt ?? '';

  const confirm = async () => {
    setBusy(true);
    setError('');
    try {
      await api(`/host/pcs/${encodeURIComponent(pc.agent)}/clean`, 'POST', { attempt });
      onDone();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t('clean.failed'));
      setBusy(false);
    }
  };

  return (
    <Modal opened onClose={onClose} centered title={<b>{t('clean.title', { name: pc.name })}</b>} closeButtonProps={{ 'aria-label': t('ui.close') }}>
      <Stack gap="md">
        <Text>{t('clean.intro')}</Text>
        <Checkbox.Group label={t('clean.checks')} value={done} onChange={setDone}>
          <Stack gap="sm" mt="xs">{checks.map((check) => <Checkbox key={check} value={check} label={t(check)} />)}</Stack>
        </Checkbox.Group>
        <ErrorText>{error}</ErrorText>
        <Text c="dimmed" fz={13} component="div">
          {t('clean.attempt')} <CopyId value={attempt} short={attempt.slice(0, 12)} /><br />{t('clean.report')}
        </Text>
        <Group justify="flex-end" gap="xs">
          <Button variant="default" onClick={onClose}>{t('clean.later')}</Button>
          <Button loading={busy} disabled={done.length < checks.length || !attempt} onClick={() => void confirm()}>{t('clean.done')}</Button>
        </Group>
      </Stack>
    </Modal>
  );
}
