import { Button, Checkbox, Group, Modal, Stack, Text } from '@mantine/core';
import { useState } from 'react';
import { api } from '../api';
import type { Pc } from '../lib/pcs';
import { CopyId, ErrorText } from '../ui';

const checks = [
  'Đã đăng xuất Steam, Epic, Battle.net',
  'Trình duyệt không còn tài khoản lạ',
  'Desktop và Downloads không có file lạ',
];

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
      setError(cause instanceof Error ? cause.message : 'Không xác nhận được');
      setBusy(false);
    }
  };

  return (
    <Modal opened onClose={onClose} centered title={<b>Dọn máy {pc.name}</b>} closeButtonProps={{ 'aria-label': 'Đóng' }}>
      <Stack gap="md">
        <Text>PC đang tạm ẩn khỏi danh sách cho thuê. Kiểm tra trên PC rồi xác nhận để mở lại.</Text>
        <Checkbox.Group label="Kiểm tra trên PC" value={done} onChange={setDone}>
          <Stack gap="sm" mt="xs">{checks.map((check) => <Checkbox key={check} value={check} label={check} />)}</Stack>
        </Checkbox.Group>
        <ErrorText>{error}</ErrorText>
        <Text c="dimmed" fz={13} component="div">
          Mã lần kết nối: <CopyId value={attempt} short={attempt.slice(0, 12)} /><br />Có sự cố thì gửi mã này cho quản trị.
        </Text>
        <Group justify="flex-end" gap="xs">
          <Button variant="default" onClick={onClose}>Để sau</Button>
          <Button loading={busy} disabled={done.length < checks.length || !attempt} onClick={() => void confirm()}>Xác nhận đã sạch</Button>
        </Group>
      </Stack>
    </Modal>
  );
}
