import { Anchor, Button, Group, Modal, NumberInput, Paper, Stack, Switch, Text, TextInput } from '@mantine/core';
import { useMediaQuery } from '@mantine/hooks';
import { FormEvent, useState } from 'react';
import { api, ApiError } from '../api';
import { rich } from '../i18n';
import { Icon } from '../icons';
import { formatVnd, numberSeparators } from '../lib/format';
import { t } from '../lib/i18n';
import { autoCleaning, countGroups, countPcs, Pc, pcGroup, pcNoun, pcReason, pcSpecs, runEach } from '../lib/pcs';
import { filterRows } from '../lib/table';
import { BulkBar, Callout, DataTable, ErrorText, InlineNumber, Notice, Page, pasteAmount, Section, SidePanel, Stat, useConfirm, usePoll } from '../ui';
import { CleanModal } from './HostClean';
import { PcDetails, PcPill } from './PcPanel';

// Link cố định tới bộ cài 1 chạm của bản mới nhất (server chuyển tới GitHub Releases).
const setupUrl = '/download/agent-setup';
type Settings = Partial<Pick<Pc, 'name' | 'price' | 'minutes' | 'enabled' | 'auto_clean'>>;

export function HostPage() {
  const { data, error, refresh } = usePoll(() => api<Pc[]>('/host/pcs'), 10_000);
  // ?new=<agent>: vừa kích hoạt PC từ tray (server chuyển về đây sau đăng nhập Discord).
  // ?pc=<agent>[&action=clean]: tray mở đúng PC / màn dọn máy.
  const [link] = useState(() => {
    const query = new URLSearchParams(location.search);
    return { fresh: query.get('new') ?? '', pc: query.get('pc') ?? '', clean: query.get('action') === 'clean' };
  });
  const [open, setOpen] = useState<string | undefined>(link.fresh || (link.clean ? '' : link.pc) || undefined);
  const [cleaning, setCleaning] = useState<string | undefined>(link.clean ? link.pc : undefined);
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string }>();
  const [pricing, setPricing] = useState(false);
  const { ask, modal } = useConfirm();
  // Bảng này nhiều cột: chỉ đặt khung chi tiết cạnh bảng khi màn rất rộng, còn lại mở đè lên.
  const wide = useMediaQuery('(min-width: 1680px)', true, { getInitialValueInEffect: false });
  const narrow = useMediaQuery('(max-width: 767px)', false, { getInitialValueInEffect: false });

  const rows = data && filterRows(data, query);
  const selected = data?.find((pc) => pc.agent === open);
  const dirty = data?.filter((pc) => pc.lease?.phase === 'dirty') ?? [];
  const toClean = dirty.find((pc) => pc.agent === cleaning);
  const targets = rows?.filter((pc) => picked.has(pc.agent)) ?? [];
  const counts = data && countGroups(data);

  // Đóng khung thì bỏ tham số trên URL, để tải lại trang không mở lại.
  const clearLink = () => { if (location.search) history.replaceState(null, '', location.pathname); };
  const each = async (list: Pc[], work: (pc: Pc) => Promise<unknown>, done: string) => {
    setBusy(true);
    let ok = false;
    try {
      const result = await runEach(list, (i) => work(list[i]), done);
      setMessage(result);
      ok = result.ok;
      // Mở khóa sau khi có dữ liệu mới: thao tác kế tiếp gửi kèm giá trị hiện tại của PC.
      await refresh();
    } finally {
      setBusy(false);
    }
    return ok;
  };
  // API cần đủ tên, giá, lượt thử, bật tắt nên gửi kèm giá trị hiện tại; auto_clean chỉ gửi khi đổi.
  const save = (list: Pc[], change: Settings) => each(list, (pc) => api(`/host/pcs/${encodeURIComponent(pc.agent)}`, 'PUT', {
    name: pc.name, price: pc.price, minutes: pc.minutes, enabled: pc.enabled, ...change,
  }), t('host.saved'));
  const command = (list: Pc[], name: 'network-test' | 'refresh') =>
    void each(list, (pc) => api(`/host/pcs/${encodeURIComponent(pc.agent)}/${name}`, 'POST'), t(name === 'refresh' ? 'host.refreshSent' : 'host.testSent'));
  const release = async (pc: Pc) => {
    if (!await ask(t('host.release'), rich('host.releaseText', { name: <b>{pc.name}</b> }), t('host.release'), true)) return;
    if (await each([pc], () => api(`/host/pcs/${encodeURIComponent(pc.agent)}`, 'DELETE'), t('host.released'))) setOpen(undefined);
  };
  const checked = (pc: Pc) => each([pc], () => api(`/host/pcs/${encodeURIComponent(pc.agent)}/clean`, 'POST', { attempt: pc.clean_attempt }), t('host.saved'));
  // Đang tự dọn thì không mời xác nhận tay; cần gấp vẫn có nút trong khung chi tiết.
  const action = (pc: Pc) => pc.lease?.phase === 'dirty' && !autoCleaning(pc)
    ? <Button size="xs" onClick={() => setCleaning(pc.agent)}>{t('host.confirmClean')}</Button>
    : <Button size="xs" variant="default" onClick={() => setOpen(pc.agent)}>{t('host.details')}</Button>;

  return (
    <Page title={t('nav.host')} description={data?.length ? t('host.summary', { pcs: countPcs(data.length) }) : undefined}
      actions={!!data?.length && <Button component="a" href={setupUrl} variant="default">{t('host.newInstaller')}</Button>}>
      {modal}
      {toClean && (
        <CleanModal key={toClean.lease?.attempt} pc={toClean} onClose={() => { setCleaning(undefined); clearLink(); }} onDone={() => {
          setCleaning(undefined); clearLink();
          setMessage({ ok: true, text: t('host.cleaned', { name: toClean.name }) + ' ' + t(toClean.enabled ? 'host.backOnList' : 'host.rentingOff') });
          void refresh();
        }} />
      )}
      {pricing && <PriceModal pcs={targets} onClose={() => setPricing(false)} onSave={(price) => { setPricing(false); void save(targets, { price }); }} />}
      <ErrorText>{error}</ErrorText>
      {cleaning && data && !toClean && (
        <Callout tone="gray" onDismiss={() => { setCleaning(undefined); clearLink(); }}>{t('host.notWaiting')}</Callout>
      )}
      <Notice message={message} onDismiss={() => setMessage(undefined)} />
      <DiscordNotice onResult={setMessage} />
      {!data ? (!error && <Text c="dimmed">{t('ui.loading')}</Text>) : data.length === 0 ? <Onboarding /> : (
        <>
          {dirty.filter((pc) => !autoCleaning(pc)).map((pc) => (
            <Callout key={pc.agent} tone="yellow" title={t('host.dirtyTitle', { name: pc.name })}>
              {t('host.dirtyText')}
              <div><Button size="xs" mt="xs" onClick={() => setCleaning(pc.agent)}>{t('host.clean')}</Button></div>
            </Callout>
          ))}
          {data.filter((pc) => pc.clean_error).map((pc) => (
            <Callout key={pc.agent} tone="yellow" title={t('host.leftoversTitle', { name: pc.name })}>
              {t('host.leftoversText', { error: pc.clean_error })}
              <div><Button size="xs" mt="xs" variant="default" disabled={busy} onClick={() => void checked(pc)}>{t('host.leftoversDone')}</Button></div>
            </Callout>
          ))}
          <div className="stats">
            <Stat label={t('pc.ready')} value={counts?.ready} tone="green" />
            <Stat label={t('pc.renting')} value={counts?.renting} tone="blue" />
            <Stat label={t('pc.cleaning')} value={counts?.cleaning} tone="yellow" />
            <Stat label={t('pc.needsAction')} value={counts?.needs_action} tone="red" />
            <Stat label={t('pc.closed')} value={counts?.closed} />
            <Stat label={t('pc.offline')} value={counts?.offline} />
          </div>
          {data.length > 5 && (
            <TextInput w={300} maw="100%" aria-label={t('host.filter')} placeholder={t('host.filterHint')} leftSection={<Icon name="search" size={16} />}
              value={query} onChange={(event) => setQuery(event.currentTarget.value)} />
          )}
          <div className="with-panel">
            <Stack gap="sm" className="panel-main">
              {narrow ? rows?.map((pc) => (
                <PcCard key={pc.agent} pc={pc} busy={busy} action={action(pc)} onEnable={(enabled) => void save([pc], { enabled })} />
              )) : (
                <>
                  <BulkBar count={targets.length} noun={pcNoun(targets.length)} onClear={() => setPicked(new Set())}>
                    <Button size="xs" variant="default" disabled={busy} onClick={() => setPricing(true)}>{t('host.setPrice')}</Button>
                    <Button size="xs" variant="default" disabled={busy} onClick={() => void save(targets, { enabled: true })}>{t('host.turnOn')}</Button>
                    <Button size="xs" variant="default" disabled={busy} onClick={() => void save(targets, { enabled: false })}>{t('host.turnOff')}</Button>
                    <Button size="xs" variant="default" disabled={busy} onClick={() => command(targets, 'network-test')}>{t('host.networkTest')}</Button>
                  </BulkBar>
                  <DataTable items={rows} trackBy="agent" filter={false} selected={open} empty={t('host.noMatch')}
                    selection={{ picked, onChange: setPicked, label: (pc) => pc.name }} columns={[
                      { id: 'name', header: t('host.pc'), sortingField: 'name', cell: (pc) => <><b>{pc.name}</b><div className="sub">{pcSpecs(pc)}</div></> },
                      { id: 'state', header: t('host.state'), cell: (pc) => <PcPill pc={pc} />, sortingComparator: (a, b) => pcGroup(a).localeCompare(pcGroup(b)) },
                      { id: 'reason', header: t('host.reason'), cell: (pc) => pcReason(pc, Date.now(), true) },
                      { id: 'price', header: t('host.price'), sortingField: 'price', cell: (pc) => (
                        <InlineNumber label={t('host.priceOf', { name: pc.name })} value={pc.price} min={0} max={10_000_000} disabled={busy} onSave={(price) => void save([pc], { price })} />
                      ) },
                      { id: 'minutes', header: t('host.trial'), cell: (pc) => (
                        <InlineNumber label={t('host.trialOf', { name: pc.name })} value={pc.minutes} min={1} max={1440} width={76} disabled={busy} onSave={(minutes) => void save([pc], { minutes })} />
                      ) },
                      { id: 'enabled', header: t('host.rent'), cell: (pc) => (
                        <Switch aria-label={t('host.rentOf', { name: pc.name })} checked={pc.enabled} disabled={busy} onChange={(event) => void save([pc], { enabled: event.currentTarget.checked })} />
                      ) },
                      { id: 'act', header: '', cell: action },
                    ]} />
                </>
              )}
              <Text c="dimmed" fz={13}>{t('host.note')}</Text>
            </Stack>
            {selected && (
              <SidePanel title={t('host.panel')} wide={!!wide} onClose={() => { setOpen(undefined); clearLink(); }}>
                <PcDetails key={selected.agent} pc={selected} scope="host">
                  {selected.agent === link.fresh && (
                    <Callout tone="green" title={t('host.activated')}>
                      {t(selected.enabled ? 'host.activatedOpen' : 'host.activatedNext')}
                    </Callout>
                  )}
                  <SettingsForm pc={selected} busy={busy} onSave={(change) => save([selected], change)} />
                  <Group gap="xs">
                    {selected.lease?.phase === 'dirty' && <Button onClick={() => setCleaning(selected.agent)}>{t('host.confirmClean')}</Button>}
                    <Button variant="default" disabled={busy || !selected.online || pcGroup(selected) === 'renting'} onClick={() => command([selected], 'refresh')}>{t('host.recheck')}</Button>
                    <Button variant="default" disabled={busy || !selected.online || pcGroup(selected) === 'renting'} onClick={() => command([selected], 'network-test')}>{t('host.networkTest')}</Button>
                    <Button variant="outline" color="#c4261b" disabled={busy || !!selected.lease} onClick={() => void release(selected)}>{t('host.release')}</Button>
                  </Group>
                </PcDetails>
              </SidePanel>
            )}
          </div>
        </>
      )}
    </Page>
  );
}

// Bot không nhắn riêng được cho chủ máy. Hỏi lỗi thì thôi, không che trang PC.
function DiscordNotice({ onResult }: { onResult: (message: { ok: boolean; text: string }) => void }) {
  const { data, refresh } = usePoll(() => api<{ state: 'ok' | 'outside' | 'blocked'; invite: string }>('/host/discord'), 60_000);
  const [busy, setBusy] = useState(false);
  const test = async () => {
    setBusy(true);
    try {
      const { sent } = await api<{ sent: boolean }>('/host/discord/test', 'POST');
      onResult({ ok: sent, text: t(sent ? 'host.discordSent' : 'host.discordNotSent') });
      await refresh();
    } catch (cause) {
      onResult({ ok: false, text: cause instanceof ApiError ? cause.message : t('ui.loadFailed') });
    } finally {
      setBusy(false);
    }
  };
  if (data?.state === 'outside') return (
    <Callout tone="yellow" title={t('host.discordJoinTitle')}>
      {t('host.discordJoinText')}
      <div><Button size="xs" mt="xs" component="a" href={data.invite} target="_blank" rel="noopener noreferrer">{t('host.discordJoin')}</Button></div>
    </Callout>
  );
  if (data?.state === 'blocked') return (
    <Callout tone="yellow" title={t('host.discordBlockedTitle')}>
      {t('host.discordBlockedText')}
      <div><Button size="xs" mt="xs" disabled={busy} onClick={() => void test()}>{t('host.discordTest')}</Button></div>
    </Callout>
  );
  return null;
}

// Điện thoại: mỗi PC một thẻ, đủ để xem trạng thái, bật tắt và xác nhận dọn.
function PcCard({ pc, busy, action, onEnable }: { pc: Pc; busy: boolean; action: React.ReactNode; onEnable: (enabled: boolean) => void }) {
  const reason = pcReason(pc, Date.now(), true);
  return (
    <Paper withBorder radius="lg" p="md" component="article">
      <Group justify="space-between" wrap="nowrap" align="flex-start">
        <div><b>{pc.name}</b><div className="sub">{pc.price ? t('host.perHour', { price: formatVnd(pc.price) }) : t('host.noPrice')} · {t('host.trialShort', { count: pc.minutes })}</div></div>
        <PcPill pc={pc} />
      </Group>
      {reason !== '—' && <Text fz={13} mt="xs">{reason}</Text>}
      <Group justify="space-between" mt="sm">
        <Switch label={t('host.open')} checked={pc.enabled} disabled={busy} onChange={(event) => onEnable(event.currentTarget.checked)} />
        {action}
      </Group>
    </Paper>
  );
}

function SettingsForm({ pc, busy, onSave }: { pc: Pc; busy: boolean; onSave: (change: Settings) => Promise<boolean> }) {
  // Chỉ giữ mục đang sửa; mục khác theo dữ liệu mới nhất, để Lưu không ghi đè giá/bật tắt vừa đổi ở bảng.
  const [edit, setEdit] = useState<{ name?: string; price?: string | number; minutes?: string | number; enabled?: boolean; autoClean?: boolean }>({});
  const { name, price, minutes, enabled, autoClean } = { name: pc.name, price: pc.price as string | number, minutes: pc.minutes as string | number, enabled: pc.enabled, autoClean: pc.auto_clean, ...edit };
  const valid = !!name.trim() && price !== '' && Number(price) >= 0 && Number.isInteger(Number(minutes)) && Number(minutes) >= 1 && Number(minutes) <= 1440;
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!valid) return;
    const change: Settings = {};
    if (edit.name !== undefined) change.name = name.trim();
    if (edit.price !== undefined) change.price = Number(price);
    if (edit.minutes !== undefined) change.minutes = Number(minutes);
    if (edit.enabled !== undefined) change.enabled = enabled;
    if (edit.autoClean !== undefined) change.auto_clean = autoClean;
    if (await onSave(change)) setEdit({});
  };
  return (
    <form onSubmit={(event) => void submit(event)}>
      <Stack gap="xs">
        <div className="eyebrow">{t('host.settings')}</div>
        <TextInput label={t('host.name')} value={name} error={name.trim() ? undefined : t('host.nameMissing')} onChange={(event) => setEdit({ ...edit, name: [...event.currentTarget.value].slice(0, 100).join('') })} />
        <Group grow align="flex-start">
          <NumberInput label={t('host.price')} allowDecimal={false} min={0} max={10_000_000} {...numberSeparators()} value={price} onChange={(value) => { if (value !== price) setEdit({ ...edit, price: value }); }}
            onPaste={pasteAmount((value) => setEdit({ ...edit, price: value }))} />
          <NumberInput label={t('host.trial')} min={1} max={1440} allowDecimal={false} value={minutes} onChange={(value) => { if (value !== minutes) setEdit({ ...edit, minutes: value }); }} />
        </Group>
        <Switch label={t('host.open')} checked={enabled} onChange={(event) => setEdit({ ...edit, enabled: event.currentTarget.checked })} />
        <Switch label={t('host.autoClean')} checked={autoClean} onChange={(event) => setEdit({ ...edit, autoClean: event.currentTarget.checked })}
          description={<>{t('host.autoCleanText')}<br />{t('host.autoCleanLimit')}{pc.online && !pc.can_clean && <><br /><b>{t('host.autoCleanUpdate')}</b></>}</>} />
        <div><Button type="submit" loading={busy} disabled={!valid}>{t('host.save')}</Button></div>
      </Stack>
    </form>
  );
}

function PriceModal({ pcs, onClose, onSave }: { pcs: Pc[]; onClose: () => void; onSave: (price: number) => void }) {
  const [price, setPrice] = useState<string | number>('');
  return (
    <Modal opened onClose={onClose} centered title={<b>{t('host.priceTitle', { pcs: countPcs(pcs.length) })}</b>} closeButtonProps={{ 'aria-label': t('ui.close') }}>
      <form onSubmit={(event) => { event.preventDefault(); if (price !== '') onSave(Number(price)); }}>
        <NumberInput label={t('host.price')} allowDecimal={false} data-autofocus min={0} max={10_000_000} {...numberSeparators()} value={price} onChange={setPrice} onPaste={pasteAmount(setPrice)}
          description={pcs.map((pc) => pc.name).join(', ')} />
        <Group justify="flex-end" mt="lg" gap="xs">
          <Button variant="default" onClick={onClose}>{t('ui.cancel')}</Button><Button type="submit" disabled={price === ''}>{t('host.savePrice')}</Button>
        </Group>
      </form>
    </Modal>
  );
}

// Chưa có PC: hướng dẫn 3 bước, không phải gõ token hay chờ quản trị duyệt.
function Onboarding() {
  return (
    <Section title={t('setup.title')} description={t('setup.description')}
      actions={<Button component="a" href={setupUrl}>{t('setup.download')}</Button>}>
      <ol className="steps">
        <li>{rich('setup.step1', { action: <b>{t('setup.step1Action')}</b>, file: <code>PCCloudAgentSetup.cmd</code> })}</li>
        <li>{rich('setup.step2', { action: <b>{t('setup.step2Action')}</b>, yes: <b>{t('setup.yes')}</b> })}</li>
        <li>{rich('setup.step3', { action: <b>{t('setup.step3Action')}</b> })}</li>
      </ol>
      <Text c="dimmed" fz={13}>
        {rich('setup.help', { link: <Anchor href={setupUrl} inherit>{t('setup.retry')}</Anchor> })}
      </Text>
    </Section>
  );
}
