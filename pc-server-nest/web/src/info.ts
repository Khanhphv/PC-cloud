import { useEffect, useState } from 'react';
import { api } from './api';

// Cấu hình công khai của server: câu chữ về lượt thử và tiền phải đúng với cấu hình đang chạy.
export interface Info { open_signup: boolean; payments: boolean }

const unknown: Info = { open_signup: false, payments: false };
let pending: Promise<Info> | undefined;

export function useInfo(): Info {
  const [info, setInfo] = useState(unknown);
  useEffect(() => {
    let mounted = true;
    pending ??= api<Info>('/info').catch(() => { pending = undefined; return unknown; });
    void pending.then((value) => { if (mounted) setInfo(value); });
    return () => { mounted = false; };
  }, []);
  return info;
}
