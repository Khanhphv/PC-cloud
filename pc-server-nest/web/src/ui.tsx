import {
  ActionIcon, Button, Checkbox, CloseButton, CopyButton, Drawer, Group, Modal, NumberInput, Pagination, Paper, Stack, Table, Text, TextInput, Title, UnstyledButton,
} from '@mantine/core';
import { ClipboardEvent, Key, ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { ApiError } from './api';
import { Icon, IconName } from './icons';
import { numberSeparators } from './lib/format';
import { t } from './lib/i18n';
import { pastedAmount } from './lib/money';
import { compareValues, filterRows, sortRows } from './lib/table';

// Tải dữ liệu và tự làm mới theo chu kỳ (trạng thái máy/phiên đổi liên tục).
export function usePoll<T>(load: () => Promise<T>, intervalMs = 10_000) {
  const [data, setData] = useState<T>();
  const [error, setError] = useState('');
  const loader = useRef(load);
  loader.current = load;
  const isLatest = useLatest();
  const refresh = useCallback(async () => {
    const current = isLatest();
    try {
      const next = await loader.current();
      if (!current()) return;
      setData(next);
      setError('');
    } catch (cause) {
      if (current()) setError(cause instanceof ApiError ? cause.message : t('ui.loadFailed'));
    }
  }, [isLatest]);
  useEffect(() => {
    void refresh();
    const timer = setInterval(() => void refresh(), intervalMs);
    return () => clearInterval(timer);
  }, [refresh, intervalMs]);
  return { data, error, refresh };
}

// Bỏ phản hồi về muộn: gọi lúc gửi, hàm trả về cho biết phản hồi này có cũ hơn cái đã nhận không.
export function useLatest() {
  const issued = useRef(0);
  const applied = useRef(0);
  return useCallback(() => {
    const id = ++issued.current;
    return () => {
      if (id < applied.current) return false;
      applied.current = id;
      return true;
    };
  }, []);
}

// Dán số tiền vào NumberInput: ô này hiểu "500,000" là 500 phẩy 000.
export function pasteAmount(set: (value: string | number) => void) {
  return (event: ClipboardEvent<HTMLInputElement>) => {
    event.preventDefault();
    set(pastedAmount(event.clipboardData.getData('text')) ?? '');
  };
}

// Chạy 1 thao tác (lưu, mời, ngắt...) và hiện kết quả.
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string }>();
  const run = useCallback(async (action: () => Promise<unknown>, success: string) => {
    setBusy(true);
    try {
      await action();
      setMessage({ ok: true, text: success });
      return true;
    } catch (cause) {
      setMessage({ ok: false, text: cause instanceof ApiError ? cause.message : t('ui.actionFailed') });
      return false;
    } finally {
      setBusy(false);
    }
  }, []);
  return { busy, message, run, clear: () => setMessage(undefined), notify: (text: string) => setMessage({ ok: true, text }) };
}

const dangerColor = '#c4261b';

// Hộp xác nhận thay cho confirm() của trình duyệt: `if (await ask(...))` rồi render `modal`.
export function useConfirm() {
  const [pending, setPending] = useState<{ title: string; text: ReactNode; action: string; danger: boolean; resolve: (ok: boolean) => void }>();
  const [opened, setOpened] = useState(false);
  const ask = useCallback((title: string, text: ReactNode, action = t('ui.confirm'), danger = false) =>
    new Promise<boolean>((resolve) => { setPending({ title, text, action, danger, resolve }); setOpened(true); }), []);
  // Component bị gỡ khi hộp đang mở (vd đổi trang) thì coi như Huỷ.
  const pendingRef = useRef(pending);
  pendingRef.current = pending;
  useEffect(() => () => pendingRef.current?.resolve(false), []);
  // Giữ nội dung tới khi hộp đóng xong để chữ không biến mất giữa hiệu ứng (resolve lần 2 vô hại).
  const close = (ok: boolean) => {
    pending?.resolve(ok);
    setOpened(false);
  };
  const modal = (
    <Modal opened={opened} onClose={() => close(false)} title={<b>{pending?.title}</b>} centered closeButtonProps={{ 'aria-label': t('ui.close') }}>
      <div>{pending?.text}</div>
      <Group justify="flex-end" mt="lg" gap="xs">
        <Button variant="default" onClick={() => close(false)}>{t('ui.cancel')}</Button>
        <Button color={pending?.danger ? dangerColor : undefined} onClick={() => close(true)}>{pending?.action}</Button>
      </Group>
    </Modal>
  );
  return { ask, modal };
}

// Khung 1 trang: tiêu đề h1 + các khối xếp dọc.
export function Page({ title, description, actions, children }: {
  title: string; description?: ReactNode; actions?: ReactNode; children: ReactNode;
}) {
  return (
    <Stack gap="lg">
      <Group justify="space-between" align="flex-end" gap="md">
        <div className="section-heading">
          <Title order={1} fz={30} lh={1.2}>{title}</Title>
          {description && <Text c="dimmed" mt={6}>{description}</Text>}
        </div>
        {actions}
      </Group>
      {children}
    </Stack>
  );
}

export type Tone = 'green' | 'blue' | 'yellow' | 'red' | 'gray';
const toneIcons: Record<Tone, IconName> = { green: 'check', blue: 'info', yellow: 'alert', red: 'alert', gray: 'info' };

// Khối thông báo trong trang. Lỗi và cảnh báo được đọc ngay (role=alert), còn lại là status.
export function Callout({ tone, title, children, onDismiss }: { tone: Tone; title?: ReactNode; children?: ReactNode; onDismiss?: () => void }) {
  return (
    <div className={`callout tone-${tone}`} role={tone === 'red' || tone === 'yellow' ? 'alert' : 'status'}>
      <span className="callout-icon"><Icon name={toneIcons[tone]} /></span>
      <div className="callout-body">
        {title && <b className="callout-title">{title}</b>}
        {children && <div>{children}</div>}
      </div>
      {onDismiss && <UnstyledButton className="callout-close" aria-label={t('ui.dismiss')} onClick={onDismiss}>×</UnstyledButton>}
    </div>
  );
}

export function Notice({ message, onDismiss }: { message?: { ok: boolean; text: string }; onDismiss?: () => void }) {
  return message ? <Callout tone={message.ok ? 'green' : 'red'} onDismiss={onDismiss}>{message.text}</Callout> : null;
}

export function ErrorText({ children }: { children?: string }) {
  return children ? <Callout tone="red">{children}</Callout> : null;
}

export function Section({ title, description, actions, children }: {
  title: ReactNode; description?: ReactNode; actions?: ReactNode; children: ReactNode;
}) {
  return (
    <Paper withBorder radius="lg" p="md" component="section">
      <SectionHeader title={title} description={description} actions={actions} />
      <div className="section-body">{children}</div>
    </Paper>
  );
}

function SectionHeader({ title, description, actions }: { title: ReactNode; description?: ReactNode; actions?: ReactNode }) {
  return (
    <Group justify="space-between" align="flex-start" gap="sm">
      <div className="section-heading">
        <Title order={2} fz={20} lh={1.3}>{title}</Title>
        {description && <Text c="dimmed" fz={13} mt={4}>{description}</Text>}
      </div>
      {actions && <Group gap="xs" maw="100%">{actions}</Group>}
    </Group>
  );
}

// Nhãn trạng thái: chấm màu luôn kèm chữ.
export function Pill({ tone, dot = true, children }: { tone: Tone; dot?: boolean; children: ReactNode }) {
  return <span className={`pill tone-${tone}`}>{dot && <span className="pill-dot" />}{children}</span>;
}

// Ô số liệu đầu trang: chỉ tô màu trạng thái khi có ít nhất 1.
export function Stat({ label, value, total, hint, tone }: { label: string; value: number | string | undefined; total?: number; hint?: string; tone?: Tone }) {
  return (
    <div className={tone && value ? `stat tone-${tone}` : 'stat'}>
      <span>{label}</span><b>{value ?? '–'}{total !== undefined && <small> / {total}</small>}</b>{hint && <em>{hint}</em>}
    </div>
  );
}

// Thanh thao tác khi đã chọn nhiều dòng trong bảng.
export function BulkBar({ count, noun, onClear, children }: { count: number; noun: string; onClear: () => void; children: ReactNode }) {
  if (!count) return null;
  return (
    <Group gap="xs" className="bulk-bar" role="toolbar" aria-label={t('ui.bulkActions')}>
      <b>{t('ui.selected', { count, noun })}</b>{children}
      <Button size="xs" variant="subtle" color="gray" onClick={onClear}>{t('ui.clearSelection')}</Button>
    </Group>
  );
}

// Số sửa ngay trong bảng: Enter hoặc rời ô thì lưu, Esc thì trả lại giá trị cũ.
export function InlineNumber({ label, value, min, max, width = 110, disabled, onSave }: {
  label: string; value: number; min: number; max?: number; width?: number; disabled?: boolean; onSave: (value: number) => void;
}) {
  const [draft, setDraft] = useState<string | number>();
  const next = Number(draft);
  const invalid = draft !== undefined && (draft === '' || !Number.isInteger(next) || next < min || (max !== undefined && next > max));
  const commit = () => {
    if (draft !== undefined && !invalid && next !== value) onSave(next);
    setDraft(undefined);
  };
  return (
    <NumberInput aria-label={label} size="xs" w={width} hideControls allowDecimal={false} allowNegative={false} {...numberSeparators()}
      clampBehavior="none" disabled={disabled} error={invalid} value={draft ?? value} onChange={setDraft} onPaste={pasteAmount(setDraft)} onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === 'Enter') event.currentTarget.blur();
        if (event.key === 'Escape') setDraft(undefined);
      }} />
  );
}

// Nút chữ đỏ trong bảng cho thao tác thu hồi/gỡ (luôn hỏi lại bằng useConfirm).
export function DangerLink({ onClick, disabled, children }: { onClick: () => void; disabled?: boolean; children: ReactNode }) {
  return <Button variant="subtle" size="compact-sm" color={dangerColor} disabled={disabled} onClick={onClick}>{children}</Button>;
}

// Mã (Discord ID, mã lần kết nối) kèm nút sao chép; short: chữ rút gọn, sao chép vẫn lấy bản đầy đủ.
export function CopyId({ value, short }: { value: string; short?: string }) {
  return (
    <span className="copy-id">
      <code title={value}>{short ?? value}</code>
      <CopyButton value={value}>
        {({ copied, copy }) => (
          <ActionIcon variant="subtle" color={copied ? '#157a42' : 'gray'} size="sm" onClick={copy}
            aria-label={copied ? t('ui.copied') : t('ui.copyValue', { value })} title={copied ? t('ui.copied') : t('ui.copy')}>
            <Icon name={copied ? 'check' : 'copy'} size={14} />
          </ActionIcon>
        )}
      </CopyButton>
    </span>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <Text ta="center" c="dimmed" p="md">{children}</Text>;
}

export interface Column<T> {
  id: string; header: ReactNode; cell: (item: T) => ReactNode;
  sortingField?: string; sortingComparator?: (a: T, b: T) => number;
}

// Ô tích chọn nhiều dòng; khóa là giá trị trackBy.
export interface Selection<T> { picked: ReadonlySet<string>; onChange: (picked: ReadonlySet<string>) => void; label: (item: T) => string }

// Bảng có lọc chữ, sắp xếp theo cột có sortingField/sortingComparator, phân trang phía trình duyệt.
// items === undefined nghĩa là đang tải lần đầu.
export function DataTable<T>({ title, description, actions, items, columns, empty, trackBy, pageSize = 20, filter = true, filterLabel = t('ui.search'), selected, selection, variant = 'container' }: {
  title?: ReactNode; description?: ReactNode; actions?: ReactNode; items: readonly T[] | undefined; columns: Column<T>[];
  empty: ReactNode; trackBy?: keyof T | ((item: T) => string); pageSize?: number; filter?: boolean;
  filterLabel?: string; selected?: string; selection?: Selection<T>; variant?: 'container' | 'embedded';
}) {
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<{ id: string; descending: boolean }>();
  const [page, setPage] = useState(1);
  const all = items ?? [];
  const matched = filterRows(all, query);
  const sorted = sortRows(matched, comparator(columns.find((column) => column.id === sort?.id)), !!sort?.descending);
  // Dữ liệu tự làm mới có thể ít đi: không để kẹt ở trang không còn tồn tại.
  const pages = Math.max(1, Math.ceil(sorted.length / pageSize));
  const current = Math.min(page, pages);
  const visible = sorted.slice((current - 1) * pageSize, current * pageSize);
  const toggle = (id: string) => setSort((old) => old?.id !== id ? { id, descending: false } : { id, descending: !old.descending });
  const keyOf = (item: T, index: number): Key => typeof trackBy === 'function' ? trackBy(item) : trackBy ? String(item[trackBy]) : index;

  const keys = selection ? sorted.map((item, index) => String(keyOf(item, index))) : [];
  const pickedCount = keys.filter((key) => selection?.picked.has(key)).length;
  const pick = (changed: string[], on: boolean) => {
    const next = new Set(selection?.picked);
    for (const key of changed) { if (on) next.add(key); else next.delete(key); }
    selection?.onChange(next);
  };
  const span = columns.length + (selection ? 1 : 0);

  const content = (
    <>
      {(title !== undefined || (filter && all.length > 0)) && (
        <div className="table-head">
          {title !== undefined && (
            <SectionHeader description={description} actions={actions}
              title={<>{title} {items && <span className="count">{query ? `${matched.length}/${all.length}` : all.length}</span>}</>} />
          )}
          {filter && all.length > 0 && (
            <TextInput aria-label={t('ui.filterTable')} placeholder={filterLabel} leftSection={<Icon name="search" size={16} />} maw={340} value={query}
              onChange={(event) => { setQuery(event.currentTarget.value); setPage(1); }} />
          )}
        </div>
      )}
      <Table.ScrollContainer minWidth={Math.min(900, columns.length * 130)}>
        <Table verticalSpacing={10} horizontalSpacing={12}>
          <Table.Thead>
            <Table.Tr>
              {selection && (
                <Table.Th w={40}><Checkbox size="xs" aria-label={t('ui.selectAll')} checked={pickedCount > 0 && pickedCount === keys.length}
                  indeterminate={pickedCount > 0 && pickedCount < keys.length} onChange={(event) => pick(keys, event.currentTarget.checked)} /></Table.Th>
              )}
              {columns.map((column) => (
                <Table.Th key={column.id} aria-sort={sort?.id === column.id ? (sort.descending ? 'descending' : 'ascending') : undefined}>
                  {comparator(column) ? (
                    <UnstyledButton className="sort" onClick={() => toggle(column.id)}>
                      {column.header}<span aria-hidden="true">{sort?.id === column.id ? (sort.descending ? '↓' : '↑') : '↕'}</span>
                    </UnstyledButton>
                  ) : column.header}
                </Table.Th>
              ))}
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {visible.map((item, index) => (
              <Table.Tr key={keyOf(item, index)} bg={selected !== undefined && keyOf(item, index) === selected ? '#fff1ea' : undefined}>
                {selection && (
                  <Table.Td><Checkbox size="xs" aria-label={t('ui.selectItem', { name: selection.label(item) })} checked={selection.picked.has(String(keyOf(item, index)))}
                    onChange={(event) => pick([String(keyOf(item, index))], event.currentTarget.checked)} /></Table.Td>
                )}
                {columns.map((column) => <Table.Td key={column.id}>{column.cell(item)}</Table.Td>)}
              </Table.Tr>
            ))}
            {visible.length === 0 && (
              <Table.Tr><Table.Td colSpan={span}>
                <Empty>{!items ? t('ui.loading') : query ? t('ui.noMatch') : empty}</Empty>
              </Table.Td></Table.Tr>
            )}
          </Table.Tbody>
        </Table>
      </Table.ScrollContainer>
      {pages > 1 && <Group justify="flex-end" p="sm"><Pagination size="sm" total={pages} value={current} onChange={setPage} /></Group>}
    </>
  );
  return variant === 'embedded' ? <div>{content}</div>
    : <Paper withBorder radius="lg" component="section" className="table-card">{content}</Paper>;
}

function comparator<T>(column: Column<T> | undefined): ((a: T, b: T) => number) | undefined {
  if (column?.sortingComparator) return column.sortingComparator;
  const field = column?.sortingField as keyof T | undefined;
  return field && ((a, b) => compareValues(a[field], b[field]));
}

// Khung phụ bên phải (vd timeline 1 phiên): màn rộng nằm cạnh bảng, màn hẹp trượt ra đè lên.
// covered: đang có hộp thoại mở phía trên, để Esc và focus cho hộp thoại đó.
export function SidePanel({ title, wide, covered = false, onClose, children }: {
  title: string; wide: boolean; covered?: boolean; onClose: () => void; children: ReactNode;
}) {
  if (!wide) {
    return <Drawer opened onClose={onClose} closeOnEscape={!covered} trapFocus={!covered} position="right" size="md" title={<b>{title}</b>} closeButtonProps={{ 'aria-label': t('ui.close') }}>{children}</Drawer>;
  }
  return (
    <Paper withBorder radius="lg" p="md" component="aside" className="side-panel" aria-label={title}>
      <Group justify="space-between" mb="xs"><Text c="dimmed" fz={12}>{title}</Text><CloseButton aria-label={t('ui.close')} onClick={onClose} /></Group>
      {children}
    </Paper>
  );
}
