import { useEffect, useState } from 'react';
import { api } from '../api';
import { formatTime, formatVnd, sessionLabel } from '../lib/format';
import { Empty, Section, usePoll } from '../ui';

interface Offer { agent: string; name: string; minutes: number; price: number }
interface Grant { agent: string; name: string; minutes: number; attempt: string | null; deadline: number; wait_until: number }
interface History { agent: string; name: string; attempt: string; minutes: number; wait_until: number; deadline: number; phase: string }
interface Overview { offers: Offer[]; grants: Grant[]; history: History[] }

// Bản cài app client mới nhất (danh mục bản phát hành đã ký trên server).
function useClientRelease() {
  const [release, setRelease] = useState<{ version: string; url: string }>();
  useEffect(() => {
    fetch('/api/public/updates/client').then((r) => r.ok ? r.json() : undefined)
      .then((data) => data?.url?.startsWith('https://') && setRelease({ version: data.version, url: data.url }), () => undefined);
  }, []);
  return release;
}

export function RenterPage() {
  const { data, error } = usePoll(() => api<Overview>('/renter/overview'), 15_000);
  const release = useClientRelease();
  const now = Date.now();

  return (
    <>
      <h1>Thuê máy</h1>
      {error && <p className="notice error">{error}</p>}
      <Section title="Mở máy">
        <p>Chọn máy và bắt đầu chơi trong app <strong>PC Cloud</strong> trên Windows, đăng nhập cùng tài khoản Discord này.</p>
        {release ? <a className="button" href={release.url} rel="noreferrer">Tải PC Cloud {release.version}</a>
          : <p className="hint">Chưa có bản cài công khai — hỏi quản trị link cài đặt.</p>}
      </Section>
      <Section title="Máy đang sẵn sàng">
        {!data ? <Empty>Đang tải…</Empty> : data.offers.length === 0 ? <Empty>Hiện chưa có máy nào sẵn sàng.</Empty> : (
          <table>
            <thead><tr><th>Máy</th><th>Giá</th><th>Lượt thử của bạn</th></tr></thead>
            <tbody>{data.offers.map((offer) => (
              <tr key={offer.agent}><td>{offer.name}</td><td>{formatVnd(offer.price)}/giờ</td>
                <td>{offer.minutes > 0 ? `${offer.minutes} phút` : 'Chưa có lượt'}</td></tr>
            ))}</tbody>
          </table>
        )}
      </Section>
      <Section title="Lượt thử được cấp">
        {!data ? <Empty>Đang tải…</Empty> : data.grants.length === 0 ? <Empty>Bạn chưa được cấp lượt thử.</Empty> : (
          <table>
            <thead><tr><th>Máy</th><th>Thời lượng</th><th>Trạng thái</th><th>Hết hạn</th></tr></thead>
            <tbody>{data.grants.map((grant) => (
              <tr key={grant.agent}><td>{grant.name}</td><td>{grant.minutes} phút</td>
                <td>{sessionLabel({ deadline: grant.deadline, wait_until: grant.wait_until, phase: '' }, now)}</td>
                <td>{formatTime(grant.deadline)}</td></tr>
            ))}</tbody>
          </table>
        )}
      </Section>
      <Section title="Lịch sử phiên">
        {!data ? <Empty>Đang tải…</Empty> : data.history.length === 0 ? <Empty>Chưa có phiên nào.</Empty> : (
          <table>
            <thead><tr><th>Máy</th><th>Thời lượng</th><th>Trạng thái</th><th>Kết thúc</th><th>Mã lần kết nối</th></tr></thead>
            <tbody>{data.history.map((row) => (
              <tr key={row.attempt}><td>{row.name}</td><td>{row.minutes} phút</td><td>{sessionLabel(row, now)}</td>
                <td>{formatTime(row.deadline)}</td><td><code title="Gửi mã này khi báo lỗi">{row.attempt.slice(0, 12)}</code></td></tr>
            ))}</tbody>
          </table>
        )}
      </Section>
    </>
  );
}
