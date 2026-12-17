import { ReactNode, useCallback, useEffect, useRef, useState } from 'react';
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
  return { busy, message, run };
}

export function Notice({ message }: { message?: { ok: boolean; text: string } }) {
  if (!message) return null;
  return <p className={message.ok ? 'notice ok' : 'notice error'} role="status">{message.text}</p>;
}

export function Section({ title, actions, children }: { title: string; actions?: ReactNode; children: ReactNode }) {
  return (
    <section className="card">
      <header className="card-head"><h2>{title}</h2>{actions}</header>
      {children}
    </section>
  );
}

const badgeTone: Record<string, string> = {
  ready: 'good', renting: 'info', needs_action: 'warn', offline: 'muted', closed: 'muted',
};

export function Badge({ state, children }: { state: string; children: ReactNode }) {
  return <span className={'badge ' + (badgeTone[state] ?? 'muted')}>{children}</span>;
}

export function Empty({ children }: { children: ReactNode }) {
  return <p className="empty">{children}</p>;
}
