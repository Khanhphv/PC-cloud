import { useEffect, useState } from 'react';
import { api } from './api';

// Cấu hình công khai của server: câu chữ về lượt thử và tiền phải đúng với cấu hình đang chạy.
export interface Info { open_signup: boolean; payments: boolean }

const retryMs = 5_000;
let pending: Promise<Info> | undefined;

// undefined: chưa biết (đang tải hoặc lỗi, tự thử lại). Đừng coi là "đang tắt".
export function useInfo(): Info | undefined {
  const [info, setInfo] = useState<Info>();
  useEffect(() => {
    let mounted = true;
    let timer: ReturnType<typeof setTimeout>;
    const load = () => {
      const current = pending ??= api<Info>('/info');
      current.then((value) => { if (mounted) setInfo(value); }, () => {
        if (pending === current) pending = undefined;
        if (mounted) timer = setTimeout(load, retryMs);
      });
    };
    load();
    return () => { mounted = false; clearTimeout(timer); };
  }, []);
  return info;
}
