import { useCollection } from '@cloudscape-design/collection-hooks';
import Alert from '@cloudscape-design/components/alert';
import Box from '@cloudscape-design/components/box';
import Button from '@cloudscape-design/components/button';
import Container from '@cloudscape-design/components/container';
import ContentLayout from '@cloudscape-design/components/content-layout';
import Header from '@cloudscape-design/components/header';
import Modal from '@cloudscape-design/components/modal';
import Pagination from '@cloudscape-design/components/pagination';
import SpaceBetween from '@cloudscape-design/components/space-between';
import StatusIndicator, { StatusIndicatorProps } from '@cloudscape-design/components/status-indicator';
import Table, { TableProps } from '@cloudscape-design/components/table';
import TextFilter from '@cloudscape-design/components/text-filter';
import { createContext, ReactNode, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { ApiError } from './api';

// Tải dữ liệu và tự làm mới theo chu kỳ (trạng thái máy/phiên đổi liên tục).
export function usePoll<T>(load: () => Promise<T>, intervalMs = 10_000) {
  const [data, setData] = useState<T>();
  const [error, setError] = useState('');
  const loader = useRef(load);
  loader.current = load;
  const refresh = useCallback(async () => {
    try {
      setData(await loader.current());
      setError('');
    } catch (cause) {
      setError(cause instanceof ApiError ? cause.message : 'Không tải được dữ liệu');
    }
  }, []);
  useEffect(() => {
    void refresh();
    const timer = setInterval(() => void refresh(), intervalMs);
    return () => clearInterval(timer);
  }, [refresh, intervalMs]);
  return { data, error, refresh };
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
      setMessage({ ok: false, text: cause instanceof ApiError ? cause.message : 'Thao tác thất bại' });
      return false;
    } finally {
      setBusy(false);
    }
  }, []);
  return { busy, message, run, clear: () => setMessage(undefined) };
}

// Hộp xác nhận thay cho confirm() của trình duyệt: `if (await ask(...))` rồi render `modal`.
export function useConfirm() {
  const [pending, setPending] = useState<{ title: string; text: ReactNode; action: string; resolve: (ok: boolean) => void }>();
  const ask = useCallback((title: string, text: ReactNode, action = 'Xác nhận') =>
    new Promise<boolean>((resolve) => setPending({ title, text, action, resolve })), []);
  // Component bị gỡ khi hộp đang mở (vd đổi tab) thì coi như Huỷ.
  const pendingRef = useRef(pending);
  pendingRef.current = pending;
  useEffect(() => () => pendingRef.current?.resolve(false), []);
  const close = (ok: boolean) => {
    pending?.resolve(ok);
    setPending(undefined);
  };
  const modal = (
    <Modal visible={!!pending} onDismiss={() => close(false)} header={pending?.title}
      footer={
        <Box float="right">
          <SpaceBetween direction="horizontal" size="xs">
            <Button variant="link" onClick={() => close(false)}>Huỷ</Button>
            <Button variant="primary" onClick={() => close(true)}>{pending?.action}</Button>
          </SpaceBetween>
        </Box>
      }>
      {pending?.text}
    </Modal>
  );
  return { ask, modal };
}

// Khung 1 trang trong AppLayout: tiêu đề h1 + các khối xếp dọc.
export function Page({ title, description, children }: { title: string; description?: ReactNode; children: ReactNode }) {
  return (
    <ContentLayout header={<Header variant="h1" description={description}>{title}</Header>}>
      <SpaceBetween size="l">{children}</SpaceBetween>
    </ContentLayout>
  );
}

export function Notice({ message, onDismiss }: { message?: { ok: boolean; text: string }; onDismiss?: () => void }) {
  if (!message) return null;
  return <Alert type={message.ok ? 'success' : 'error'} dismissible={!!onDismiss} onDismiss={onDismiss}>{message.text}</Alert>;
}

export function ErrorText({ children }: { children?: string }) {
  return children ? <Alert type="error">{children}</Alert> : null;
}

export function Section({ title, description, actions, children }: {
  title: ReactNode; description?: ReactNode; actions?: ReactNode; children: ReactNode;
}) {
  return (
    <Container header={<Header variant="h2" description={description} actions={actions}>{title}</Header>}>
      {children}
    </Container>
  );
}

const badgeType: Record<string, StatusIndicatorProps.Type> = {
  ready: 'success', renting: 'in-progress', needs_action: 'warning', offline: 'stopped', closed: 'stopped',
};

export function Badge({ state, children }: { state: string; children: ReactNode }) {
  return <StatusIndicator type={badgeType[state] ?? 'stopped'}>{children}</StatusIndicator>;
}

export function Empty({ children }: { children: ReactNode }) {
  return <Box textAlign="center" color="text-body-secondary" padding="s">{children}</Box>;
}

export type Column<T> = TableProps.ColumnDefinition<T>;

// Bảng kiểu Console: lọc chữ, sắp xếp theo cột có sortingField, phân trang phía trình duyệt.
// items === undefined nghĩa là đang tải lần đầu.
export function DataTable<T>({ title, description, actions, items, columns, empty, trackBy, pageSize = 20, filter = true, variant = 'container' }: {
  title?: ReactNode; description?: ReactNode; actions?: ReactNode; items: readonly T[] | undefined; columns: Column<T>[];
  empty: ReactNode; trackBy?: TableProps.TrackBy<T>; pageSize?: number; filter?: boolean; variant?: TableProps.Variant;
}) {
  const all = items ?? [];
  const { items: visible, collectionProps, filterProps, paginationProps, filteredItemsCount, actions: collection } = useCollection(all, {
    filtering: {
      empty: <Empty>{empty}</Empty>,
      noMatch: (
        <Box textAlign="center" padding="s">
          <SpaceBetween size="xs">
            <span>Không có dòng nào khớp bộ lọc.</span>
            <Button onClick={() => collection.setFiltering('')}>Xoá bộ lọc</Button>
          </SpaceBetween>
        </Box>
      ),
    },
    pagination: { pageSize },
    sorting: {},
  });
  const counter = items ? (filterProps.filteringText ? `(${filteredItemsCount}/${all.length})` : `(${all.length})`) : undefined;
  return (
    <Table
      {...collectionProps}
      variant={variant}
      items={visible}
      columnDefinitions={columns}
      trackBy={trackBy}
      loading={!items}
      loadingText="Đang tải…"
      wrapLines
      header={title !== undefined ? <Header counter={counter} description={description} actions={actions}>{title}</Header> : undefined}
      filter={filter && all.length > 0 ? (
        <TextFilter {...filterProps} filteringPlaceholder="Tìm…" filteringAriaLabel="Lọc bảng"
          countText={filterProps.filteringText ? `${filteredItemsCount} kết quả` : undefined} />
      ) : undefined}
      pagination={all.length > pageSize ? <Pagination {...paginationProps} /> : undefined}
    />
  );
}

// Panel chia đôi của AppLayout (vd timeline 1 phiên): trang con mở/đóng qua context này.
export interface SplitContent { header: string; content: ReactNode }
export const SplitPanelContext = createContext<(panel: SplitContent | null) => void>(() => undefined);
export const useSplitPanel = () => useContext(SplitPanelContext);
