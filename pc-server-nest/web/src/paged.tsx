import { Button, Group } from '@mantine/core';
import { ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { api, ApiError } from './api';
import { t } from './lib/i18n';
import { mergeFirst, mergeOlder, PageOf } from './lib/money';
import { Column, DataTable, ErrorText, useLatest } from './ui';

// Danh sách server trả theo trang ({items, next}): tự làm mới trang đầu, bấm "Xem thêm" để nối trang cũ.
// first: phản hồi đầy đủ của trang đầu, cho API trả kèm số tổng. version: đổi giá trị thì tải lại từ đầu.
export function usePaged<T extends { id: number }, R extends PageOf<T> = PageOf<T>>(path: string, version = 0, intervalMs = 15_000) {
  const [state, setState] = useState<{ path: string; first: R; list: PageOf<T> }>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const isLatest = useLatest();
  const wanted = useRef(path);
  wanted.current = path;

  // reset: bỏ các trang cũ đã mở, dùng sau thao tác làm dòng biến mất khỏi danh sách.
  const refresh = useCallback(async (reset = false) => {
    const current = isLatest();
    try {
      const first = await api<R>(path);
      if (wanted.current !== path || !current()) return; // đã đổi bộ lọc, hoặc có phản hồi mới hơn
      setState((old) => ({ path, first, list: mergeFirst(reset || old?.path !== path ? undefined : old.list, first) }));
      setError('');
    } catch (cause) {
      if (wanted.current === path && current()) setError(cause instanceof ApiError ? cause.message : t('ui.loadFailed'));
    }
  }, [path, isLatest]);
  useEffect(() => {
    void refresh(true);
    const timer = setInterval(() => void refresh(), intervalMs);
    return () => clearInterval(timer);
  }, [refresh, version, intervalMs]);

  const current = state?.path === path ? state : undefined;
  const more = async () => {
    const before = current?.list.next;
    if (!before) return;
    setBusy(true);
    try {
      const page = await api<PageOf<T>>(`${path}${path.includes('?') ? '&' : '?'}before=${before}`);
      setState((old) => old?.path === path ? { ...old, list: mergeOlder(old.list, before, page) } : old);
      setError('');
    } catch (cause) {
      setError(cause instanceof ApiError ? cause.message : t('ui.loadFailed'));
    } finally {
      setBusy(false);
    }
  };
  return { items: current?.list.items, first: current?.first, hasMore: !!current?.list.next, error, busy, refresh, more };
}

type Paged<T extends { id: number }> = ReturnType<typeof usePaged<T>>;

export function PagedTable<T extends { id: number }>({ paged, columns, empty }: { paged: Paged<T>; columns: Column<T>[]; empty: ReactNode }) {
  return (
    <>
      <DataTable items={paged.items} columns={columns} empty={empty} trackBy="id" filter={false} pageSize={allRows} />
      <PagedFooter paged={paged} />
    </>
  );
}

// Dòng nào đã tải thì hiện hết; "Xem thêm" thay cho phân trang phía trình duyệt.
export const allRows = Number.MAX_SAFE_INTEGER;

export function PagedFooter({ paged }: { paged: Pick<Paged<never>, 'error' | 'hasMore' | 'busy' | 'more'> }) {
  return (
    <>
      <ErrorText>{paged.error}</ErrorText>
      {paged.hasMore && (
        <Group justify="center"><Button variant="default" loading={paged.busy} onClick={() => void paged.more()}>{t('ui.more')}</Button></Group>
      )}
    </>
  );
}
