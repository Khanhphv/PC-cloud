import { Button, Group, SegmentedControl, Stack } from '@mantine/core';
import { useMediaQuery } from '@mantine/hooks';
import { useState } from 'react';
import { api } from '../api';
import { formatShort, formatTime, formatVnd, shortId } from '../lib/format';
import { bankStatus, endReason, entryLabel, formatPercent, formatSigned, PageOf, rentalMinutes, rentalMoney, rentalStatus } from '../lib/money';
import { PagedFooter, PagedTable, usePaged } from '../paged';
import { Callout, Column, CopyId, DataTable, Empty, ErrorText, Notice, Page, Pill, SidePanel, Stat, usePoll } from '../ui';
import { AdminRental, BankRow, CreditForm, FeeForm, IgnoreForm, MoneyAction, MoneyForm, refundForm } from './FinanceForms';

interface WalletRow { discord_id: string; balance: number; held: number; active: number }
interface OwnerRow { discord_id: string; owed: number; earned: number; paid: number; paid_at: number }
export interface FinanceSummary {
  wallets: number; held: number; owed: number; platform: number; bank_pending: number; flagged: number; enabled: boolean; fee_bps: number | null;
  wallets_list: WalletRow[]; owners_list: OwnerRow[];
}
type Book = 'renter' | 'owner';
type Open = { kind: 'money'; form: MoneyAction } | { kind: 'credit' | 'ignore'; row: BankRow } | { kind: 'fee'; current: number | null };

const tabs = [
  { value: 'bank', label: 'Giao dịch ngân hàng' }, { value: 'rentals', label: 'Phiên trả tiền' },
  { value: 'wallets', label: 'Ví người thuê' }, { value: 'owners', label: 'Trả chủ máy' }, { value: 'fees', label: 'Phí nền tảng' },
];

export function FinancePage() {
  const { data, error, refresh } = usePoll(() => api<FinanceSummary>('/admin/finance'), 60_000);
  const [tab, setTab] = useState('bank');
  const [open, setOpen] = useState<Open>();
  const [message, setMessage] = useState<{ ok: boolean; text: string }>();
  // Đổi sau mỗi thao tác để bảng con tải lại từ đầu.
  const [version, setVersion] = useState(0);
  const done = (text: string) => { setOpen(undefined); setMessage({ ok: true, text }); setVersion((old) => old + 1); void refresh(); };
  const close = () => setOpen(undefined);
  const money = (value: number | undefined) => value === undefined ? undefined : formatVnd(value);
  const form = (next: MoneyAction) => setOpen({ kind: 'money', form: next });

  return (
    <Page title="Tài chính" description="Tiền nạp, phiên trả tiền và tiền trả chủ máy. Mọi thao tác đều ghi lại người làm.">
      {open?.kind === 'money' && <MoneyForm form={open.form} onClose={close} onDone={done} />}
      {open?.kind === 'credit' && <CreditForm row={open.row} onClose={close} onDone={done} />}
      {open?.kind === 'ignore' && <IgnoreForm row={open.row} onClose={close} onDone={done} />}
      {open?.kind === 'fee' && <FeeForm current={open.current} onClose={close} onDone={done} />}
      <ErrorText>{error}</ErrorText>
      <Notice message={message} onDismiss={() => setMessage(undefined)} />
      {data && !data.enabled && <Callout tone="gray" title="Thanh toán đang tắt">Không nhận tiền nạp và không cho thuê trả tiền. Dữ liệu cũ vẫn xem và xử lý được.</Callout>}
      <div className="stats">
        <Stat label="Giao dịch chờ xử lý" value={data?.bank_pending} tone="yellow" />
        <Stat label="Phiên cần xem" value={data?.flagged} tone="yellow" />
        <Stat label="Tiền trong ví khách" value={money(data?.wallets)} hint={data && 'đang giữ ' + formatVnd(data.held)} />
        <Stat label="Còn nợ chủ máy" value={money(data?.owed)} />
        <Stat label="Phí nền tảng" value={money(data?.platform)} hint={data && (data.fee_bps === null ? 'đã trừ phần hoàn' : `đã trừ phần hoàn · đang áp dụng ${formatPercent(data.fee_bps)}`)} />
      </div>
      <div className="scroll-x"><SegmentedControl aria-label="Chọn mục tài chính" data={tabs} value={tab} onChange={setTab} /></div>
      {tab === 'bank' && <BankTab version={version} onOpen={setOpen} />}
      {tab === 'rentals' && <RentalsTab version={version} form={form} onReviewed={() => done('Đã đánh dấu đã xem')} onError={(text) => setMessage({ ok: false, text })} />}
      {tab === 'wallets' && (
        <AccountsTab key="renter" book="renter" version={version} items={data?.wallets_list} empty="Chưa ai nạp tiền." columns={[
          { id: 'balance', header: 'Số dư', sortingField: 'balance', cell: (w) => <b>{formatVnd(w.balance)}</b> },
          { id: 'held', header: 'Đang giữ', sortingField: 'held', cell: (w) => formatVnd(w.held) },
          { id: 'active', header: 'Quyền thuê', cell: (w) => w.active ? 'Đang có' : <Pill tone="gray">Đã thu hồi</Pill> },
        ]} actions={(w) => <Button size="xs" variant="default" onClick={() => form(adjustForm('renter', w.discord_id))}>Điều chỉnh</Button>} />
      )}
      {tab === 'fees' && <FeesTab version={version} onChange={(current) => setOpen({ kind: 'fee', current })} />}
      {tab === 'owners' && (
        <AccountsTab key="owner" book="owner" version={version} items={data?.owners_list} empty="Chưa có doanh thu nào." columns={[
          { id: 'owed', header: 'Còn nợ', sortingField: 'owed', cell: (o) => <b>{formatVnd(o.owed)}</b> },
          { id: 'earned', header: 'Tổng doanh thu', sortingField: 'earned', cell: (o) => formatVnd(o.earned) },
          { id: 'paid', header: 'Đã trả', sortingField: 'paid', cell: (o) => <>{formatVnd(o.paid)}{o.paid_at > 0 && <div className="sub">lần cuối {formatShort(o.paid_at)}</div>}</> },
        ]} actions={(o) => (
          <Group gap="xs" wrap="nowrap">
            <Button size="xs" disabled={o.owed <= 0} onClick={() => form(payoutForm(o))}>Ghi đã trả</Button>
            <Button size="xs" variant="default" onClick={() => form(adjustForm('owner', o.discord_id))}>Điều chỉnh</Button>
          </Group>
        )} />
      )}
    </Page>
  );
}

function adjustForm(book: Book, discord: string): MoneyAction {
  const renter = book === 'renter';
  return {
    path: `/admin/finance/accounts/${book}/${discord}/adjust`, title: renter ? 'Điều chỉnh ví người thuê' : 'Điều chỉnh tiền chủ máy', action: 'Ghi điều chỉnh',
    success: 'Đã ghi điều chỉnh', signed: true, reasonHint: renter ? 'Người thuê đọc được' : 'Chủ máy đọc được',
    intro: <>{renter ? 'Người thuê' : 'Chủ máy'} <code>{discord}</code>. Hoàn tiền một phiên thì dùng nút Hoàn tiền ở phiên đó, để phần chủ máy cũng được tính lại.</>,
  };
}

function payoutForm(owner: OwnerRow): MoneyAction {
  return {
    path: `/admin/finance/accounts/owner/${owner.discord_id}/payout`, title: 'Ghi đã trả chủ máy', action: 'Ghi đã trả', success: 'Đã ghi khoản trả',
    intro: <>Chỉ ghi sổ, không tự chuyển tiền: hãy chuyển khoản cho chủ máy <code>{owner.discord_id}</code> trước rồi nhập đúng số đã chuyển. Đang nợ {formatVnd(owner.owed)}.</>,
    reasonLabel: 'Mã giao dịch ngân hàng', reasonHint: 'Chủ máy đọc được để đối chiếu', max: owner.owed,
  };
}

function BankTab({ version, onOpen }: { version: number; onOpen: (open: Open) => void }) {
  const [scope, setScope] = useState('pending');
  const paged = usePaged<BankRow>('/admin/finance/bank' + (scope === 'pending' ? '?pending=1' : ''), version);
  return (
    <Stack gap="sm">
      <Scope value={scope} onChange={setScope} label="Lọc giao dịch" pending="Chờ xử lý" />
      <PagedTable paged={paged} empty={scope === 'pending' ? 'Không có giao dịch nào chờ xử lý.' : 'Chưa có giao dịch nào.'} columns={[
        { id: 'at', header: 'Lúc chuyển', cell: (b) => b.paid_at },
        { id: 'amount', header: 'Số tiền', cell: (b) => <b>{formatVnd(b.amount)}</b> },
        { id: 'content', header: 'Nội dung', cell: (b) => <><span className="wrap-any">{b.content || '(trống)'}</span><div className="sub">{b.bank} · {b.reference || 'không có mã tham chiếu'}</div></> },
        { id: 'state', header: 'Trạng thái', cell: (b) => { const s = bankStatus(b.status); return <><Pill tone={s.tone}>{s.label}</Pill>{b.reason && <div className="sub">{b.reason}</div>}</>; } },
        { id: 'who', header: 'Người thuê', cell: (b) => b.discord ? <CopyId value={b.discord} short={shortId(b.discord)} /> : '—' },
        { id: 'act', header: '', cell: (b) => b.status !== 'credited' && (
          <Group gap="xs" wrap="nowrap">
            <Button size="xs" onClick={() => onOpen({ kind: 'credit', row: b })}>Cộng vào ví</Button>
            {b.status !== 'ignored' && <Button size="xs" variant="default" onClick={() => onOpen({ kind: 'ignore', row: b })}>Bỏ qua</Button>}
          </Group>
        ) },
      ]} />
    </Stack>
  );
}

function RentalsTab({ version, form, onReviewed, onError }: { version: number; form: (form: MoneyAction) => void; onReviewed: () => void; onError: (text: string) => void }) {
  const [scope, setScope] = useState('pending');
  const paged = usePaged<AdminRental>('/admin/finance/rentals' + (scope === 'pending' ? '?flagged=1' : ''), version);
  const review = (rental: AdminRental) => {
    api(`/admin/finance/rentals/${rental.attempt}/reviewed`, 'POST').then(onReviewed, (cause: Error) => onError(cause.message || 'Thao tác thất bại'));
  };
  return (
    <Stack gap="sm">
      <Scope value={scope} onChange={setScope} label="Lọc phiên" pending="Cần xem" />
      {scope === 'pending' && <Callout tone="blue">Máy hoặc server mất mạng giữa phiên. Tiền đã tính tới lần cuối còn dấu hiệu đang chơi; xem lại và hoàn thêm nếu khách bị thiệt.</Callout>}
      <PagedTable paged={paged} empty={scope === 'pending' ? 'Không có phiên nào cần xem.' : 'Chưa có phiên trả tiền nào.'} columns={[
        { id: 'at', header: 'Bắt đầu', cell: (r) => <span title={formatTime(r.started_ms || r.created_ms)}>{formatShort(r.started_ms || r.created_ms)}</span> },
        { id: 'pc', header: 'PC · người thuê', cell: (r) => <><b>{r.name}</b><br /><CopyId value={r.renter} short={shortId(r.renter)} /></> },
        { id: 'state', header: 'Trạng thái', cell: (r) => { const s = rentalStatus(r); return <><Pill tone={s.tone}>{s.label}</Pill><div className="sub">{endReason(r, false)}</div></>; } },
        { id: 'minutes', header: 'Đã dùng/đã đặt', cell: (r) => <>{rentalMinutes(r)}<div className="sub">{formatVnd(r.price)}/giờ</div></> },
        { id: 'money', header: 'Tiền', cell: (r) => { const m = rentalMoney(r); return <><b>{m.text}</b><div className="sub">{m.note || (r.charged > 0 && `phí ${formatVnd(r.fee)} (${formatPercent(r.fee_bps)})`)}</div></>; } },
        { id: 'attempt', header: 'Mã phiên', cell: (r) => <CopyId value={r.attempt} short={r.attempt.slice(0, 8)} /> },
        { id: 'act', header: '', cell: (r) => (
          <Group gap="xs" wrap="nowrap">
            {r.charged > r.refunded && <Button size="xs" variant="default" onClick={() => form(refundForm(r))}>Hoàn tiền</Button>}
            {!!r.flagged && <Button size="xs" onClick={() => review(r)}>Đã xem</Button>}
          </Group>
        ) },
      ]} />
    </Stack>
  );
}

interface FeeRow { id: number; kind: string; bps: number; created_by: string; note: string; created_ms: number }
interface FeeList extends PageOf<FeeRow> { platform: { bps: number } | null }

// Lịch sử đổi phí: bảng chỉ thêm, mỗi lần đổi một dòng. Dòng 'env' là lúc bật thanh toán với bảng trống.
// Tỷ lệ hiện hành lấy từ chính API phí; chưa tải xong thì chưa cho đổi, để form không hiện sai tỷ lệ cũ.
function FeesTab({ version, onChange }: { version: number; onChange: (current: number | null) => void }) {
  const paged = usePaged<FeeRow, FeeList>('/admin/finance/fees', version);
  const loaded = paged.first !== undefined;
  const current = paged.first?.platform?.bps ?? null;
  return (
    <Stack gap="sm">
      <Callout tone="blue" title={!loaded ? 'Đang tải tỷ lệ phí…' : current === null ? 'Chưa có tỷ lệ phí' : `Đang áp dụng ${formatPercent(current)} trên tiền thuê`}>
        Mỗi phiên chụp tỷ lệ lúc giữ máy và tính tiền theo đó tới khi chốt, kể cả hoàn tiền. Đổi ở đây chỉ ảnh hưởng phiên giữ máy từ giờ.
        Biến <code>PC_CLOUD_PLATFORM_FEE_PERCENT</code> trong <code>.env</code> chỉ được chép vào đây khi bật thanh toán mà bảng còn trống.
      </Callout>
      <Group><Button size="xs" disabled={!loaded} onClick={() => onChange(current)}>Đổi phí</Button></Group>
      <PagedTable paged={paged} empty="Chưa có tỷ lệ phí nào. Bật thanh toán thì server tự chép từ cấu hình." columns={[
        { id: 'at', header: 'Từ lúc', cell: (f) => <span title={formatTime(f.created_ms)}>{formatShort(f.created_ms)}</span> },
        { id: 'bps', header: 'Phí', cell: (f) => <b>{formatPercent(f.bps)}</b> },
        { id: 'who', header: 'Người đổi', cell: (f) => f.created_by === 'env' ? 'Cấu hình lúc bật' : <CopyId value={f.created_by} short={shortId(f.created_by)} /> },
        { id: 'note', header: 'Lý do', cell: (f) => <span className="wrap-any">{f.note || '—'}</span> },
      ]} />
    </Stack>
  );
}

function Scope({ value, onChange, label, pending }: { value: string; onChange: (value: string) => void; label: string; pending: string }) {
  return (
    <div className="scroll-x">
      <SegmentedControl size="xs" aria-label={label} value={value} onChange={onChange} data={[{ value: 'pending', label: pending }, { value: 'all', label: 'Tất cả' }]} />
    </div>
  );
}

// Danh sách ví / chủ máy; bấm một dòng để xem sổ cái của người đó.
function AccountsTab<T extends { discord_id: string }>({ book, version, items, empty, columns, actions }: {
  book: Book; version: number; items: T[] | undefined; empty: string; columns: Column<T>[]; actions: (item: T) => React.ReactNode;
}) {
  const [open, setOpen] = useState<string>();
  const wide = useMediaQuery('(min-width: 1200px)', true, { getInitialValueInEffect: false });
  return (
    <div className="with-panel">
      <Stack gap="sm" className="panel-main">
        <DataTable items={items} trackBy="discord_id" selected={open} empty={empty} filterLabel="Lọc theo Discord ID" columns={[
          { id: 'id', header: 'Discord ID', cell: (item) => <button type="button" className="link-button" onClick={() => setOpen(item.discord_id)}><code>{item.discord_id}</code></button> },
          ...columns, { id: 'act', header: '', cell: actions },
        ]} />
      </Stack>
      {open && (
        <SidePanel title="Sổ cái" wide={!!wide} onClose={() => setOpen(undefined)}>
          <CopyId value={open} />
          <AccountEntries version={version} book={book} discord={open} />
        </SidePanel>
      )}
    </div>
  );
}

interface LedgerRow { id: number; kind: string; amount: number; ref: string; created_by: string; note: string; created_ms: number }

function AccountEntries({ version, book, discord }: { version: number; book: Book; discord: string }) {
  const paged = usePaged<LedgerRow>(`/admin/finance/accounts/${book}/${discord}`, version);
  return (
    <Stack gap="sm" mt="sm">
      {!paged.items ? !paged.error && <Empty>Đang tải…</Empty> : paged.items.length === 0 ? <Empty>Chưa có bút toán nào.</Empty> : (
        <ol className="ledger">
          {paged.items.map((entry) => (
            <li key={entry.id}>
              <div><b>{entryLabel(entry.kind)}</b><b>{formatSigned(entry.amount)}</b></div>
              <div className="sub">{formatTime(entry.created_ms)}{entry.created_by && ` · ${entry.created_by}`}</div>
              {entry.note && <div className="sub">{entry.note}</div>}
            </li>
          ))}
        </ol>
      )}
      <PagedFooter paged={paged} />
    </Stack>
  );
}
