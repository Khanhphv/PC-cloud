import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, test } from 'node:test';
import { areaLang, dashboardHref, Phrase, pickLang, setLang, t, texts, withoutLang } from '../web/src/lib/i18n';
import { formatShort, formatTime, formatVnd, phaseLabel, readiness, returnPath } from '../web/src/lib/format';
import { endReason, entryLabel, formatPercent, formatSigned, freeStatus, rentalMinutes, rentalMoney, rentalStatus, topupError } from '../web/src/lib/money';
import { ago, countPcs, Pc, pcReason, pcStatus, runEach } from '../web/src/lib/pcs';

const vietnamese = /[àáảãạăằắẳẵặâầấẩẫậđèéẻẽẹêềếểễệìíỉĩịòóỏõọôồốổỗộơờớởỡợùúủũụưừứửữựỳýỷỹỵ]/i;

afterEach(() => setLang('vi'));

test('ngôn ngữ: ?lang= thắng cookie, giá trị lạ là chưa chọn', () => {
  assert.equal(pickLang('', ''), undefined);
  assert.equal(pickLang('', 'a=1; pc_lang=vi'), 'vi');
  assert.equal(pickLang('?lang=zh', 'pc_lang=vi'), 'zh');
  assert.equal(pickLang('?lang=fr', 'pc_lang=vi'), 'vi');
  assert.equal(pickLang('?lang=fr', 'pc_lang=<script>'), undefined);
  assert.equal(pickLang('', 'xpc_lang=zh'), undefined);
});

// Trang giới thiệu và web quản lý khác host: người đã chọn tiếng Việt ở web quản lý, vào từ trang giới thiệu
// lần đầu (chưa có cookie ở đó) thì link không được mang theo tiếng Anh mặc định rồi đè lựa chọn cũ.
test('link từ trang giới thiệu chỉ mang ngôn ngữ đã chọn', () => {
  const link = (cookies: string) => new URL(dashboardHref(pickLang('', cookies)), 'https://x').search;
  assert.equal(pickLang(link(''), 'pc_lang=vi'), 'vi');
  assert.equal(pickLang(link('pc_lang=zh'), 'pc_lang=vi'), 'zh');
});

test('bỏ ?lang= khỏi URL mà không đụng phần còn lại', () => {
  assert.equal(withoutLang(''), '');
  assert.equal(withoutLang('?lang=zh'), '');
  assert.equal(withoutLang('?new=a%2Fb&lang=en'), '?new=a%2Fb');
  assert.equal(withoutLang('?language=x'), '?language=x');
  // Link tray phải còn đúng dạng mà returnPath chấp nhận.
  const search = withoutLang('?pc=PC%2D01&action=clean&lang=en');
  assert.equal(returnPath('/app/host' + search, ['owner']), '/app/host?pc=PC%2D01&action=clean');
});

test('khu quản trị luôn tiếng Việt, khu khác theo lựa chọn', () => {
  assert.equal(areaLang('/app/admin', 'zh', true), 'vi');
  assert.equal(areaLang('/app/admin/fleet', 'en', true), 'vi');
  assert.equal(areaLang('/app/administrator', 'en', true), 'en');
  assert.equal(areaLang('/app/host', 'zh', true), 'zh');
  assert.equal(areaLang('/app/admin/fleet', 'zh', false), 'zh', 'chưa đăng nhập hoặc không phải quản trị');
});

test('t() thay tham số theo ngôn ngữ đang dùng', () => {
  assert.equal(t('nav.switchTo', { area: 'X' }), 'Chuyển sang X');
  setLang('en');
  assert.equal(t('nav.switchTo', { area: 'X' }), 'Switch to X');
  setLang('zh');
  assert.equal(t('nav.switchTo', { area: 'X' }), '切换到X');
  assert.equal(t('nav.switchTo'), '切换到{area}', 'thiếu tham số thì lộ ra, không im lặng');
});

test('mỗi câu có đủ ba bản, cùng tham số, không sót tiếng Việt', () => {
  const names = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map((match) => match[1]).sort();
  for (const [key, phrase] of Object.entries<Phrase>(texts)) {
    const [vi, en, zh] = phrase;
    for (const text of phrase) assert.ok(text.trim(), `${key}: có bản trống`);
    assert.deepEqual(names(en), names(vi), `${key}: bản en lệch tham số`);
    assert.deepEqual(names(zh), names(vi), `${key}: bản zh lệch tham số`);
    assert.doesNotMatch(en, vietnamese, `${key}: bản en còn tiếng Việt`);
    assert.doesNotMatch(zh, vietnamese, `${key}: bản zh còn tiếng Việt`);
    // Câu chỉ gồm tham số và dấu câu (each.done) thì không có gì để dịch.
    if (/\p{L}/u.test(vi.replace(/\{\w+\}/g, ''))) assert.match(zh, /\p{Script=Han}/u, `${key}: bản zh chưa dịch`);
  }
});

// 2026-12-18 00:05:09 giờ Việt Nam: qua nửa đêm phải là 00, không phải 24.
const midnight = Date.UTC(2026, 11, 17, 17, 5, 9);

test('tiền luôn là VND, giờ luôn theo Việt Nam, cách viết theo ngôn ngữ', () => {
  const shown = () => [formatVnd(500_000), formatSigned(-5_000), formatPercent(250), formatTime(midnight), formatShort(midnight), topupError('', 1_000, 2_000)]
    .map((text) => text?.replaceAll('\u00a0', ' '));
  assert.deepEqual(shown().slice(0, 3), ['500.000 đ', '-5.000 đ', '2,5%']);
  setLang('en');
  assert.deepEqual(shown(), ['500,000 VND', '-5,000 VND', '2.5%', '18 Dec 2026, 00:05:09 GMT+7', '18 Dec, 00:05', 'From 1,000 VND to 2,000 VND']);
  setLang('zh');
  assert.deepEqual(shown(), ['500,000 VND', '-5,000 VND', '2.5%', '2026/12/18 00:05:09 GMT+7', '12/18 00:05', '1,000 VND 至 2,000 VND']);
});

test('số PC trong tiếng Anh có số ít và số nhiều', async () => {
  setLang('en');
  assert.deepEqual([countPcs(1), countPcs(2)], ['1 PC', '2 PCs']);
  const result = await runEach([{ name: 'A' }, { name: 'B' }, { name: 'C' }], async (i) => { if (i === 1) throw new Error('This PC is offline'); }, 'Saved');
  assert.deepEqual(result, { ok: false, text: 'Saved 2 PCs. 1 PC failed: B (This PC is offline).' });
});

test('mọi trạng thái PC, phiên và tiền đều có bản dịch', () => {
  const now = midnight;
  const pc = (extra: Partial<Pc>): Pc => ({
    agent: 'x', name: 'x', hostname: '', owner: '', cpu: '', gpu: '', ram_mb: 0, price: 0, minutes: 30, enabled: true, agent_version: '',
    sunshine_version: '', connect_mode: '', last_seen: 0, lease: null, online: true, ready: true, state: 'ready', status: '', advice: 'chữ của server', advice_code: '',
    auto_clean: true, can_clean: true, clean_error: '', clean_attempt: '', ...extra,
  });
  const lease = (phase: string) => ({ attempt: 'x', phase, until: now + 600_000 });
  for (const lang of ['en', 'zh'] as const) {
    setLang(lang);
    const shown = [
      ...['', 'arming', 'armed', 'committing', 'running', 'cleanup', 'dirty'].map(phaseLabel),
      ...['ready', 'renting', 'needs_action', 'closed', 'offline'].map((state) => pcStatus(pc({ state })).label), pcStatus(pc({ lease: lease('dirty') })).label,
      ...['link_account', 'clean_desktop', 'install_patched_sunshine', 'agent_offline', 'host_refused', 'other_tailnet', 'check_firewall', 'check_sunshine', 'in_use', 'clean_incomplete'].map((advice_code) => pcReason(pc({ state: 'needs_action', advice_code }), now)),
      pcReason(pc({ state: 'renting', lease: lease('running') }), now), pcReason(pc({ lease: lease('cleanup') }), now),
      ...['auto_cleaning', 'clean_incomplete'].flatMap((advice_code) => [pcStatus(pc({ lease: lease('dirty'), advice_code })).label, pcReason(pc({ lease: lease('dirty'), advice_code }), now)]),
      pcReason(pc({ lease: lease('dirty') }), now, true), pcReason(pc({ lease: lease('dirty') }), now),
      pcReason(pc({ state: 'offline' }), now), pcReason(pc({ state: 'offline', last_seen: now / 1000 - 7200 }), now),
      ...[0, 5, 300, 5000].map((minutes) => ago(now - minutes * 60_000, now)),
      ...[true, false].flatMap((on) => ['', 'public', 'tailscale', 'none'].flatMap((connect_mode) =>
        readiness({ online: on, sunshine_version: on ? '1' : '', gpu: '', connect_mode, enabled: on }).flatMap((check) => [check.label, check.text]))),
      ...['topup', 'charge', 'refund', 'adjust', 'earning', 'payout'].map(entryLabel),
      ...['held', 'settled', 'released'].flatMap((status) => [0, 1].flatMap((started_ms) => [0, 1].flatMap((ended_ms) => {
        const rental = { status, minutes: 60, used_minutes: 5, hold: 1, charged: 1, refunded: 1, started_ms, ended_ms };
        return [rentalStatus(rental).label, rentalMinutes(rental), rentalMoney(rental).text, rentalMoney(rental).note,
          ...['cancel', 'end', 'stop', 'revoke', 'expired', 'lost', ''].map((end_reason) => endReason({ ...rental, end_reason }, true))];
      }))),
      freeStatus({ minutes: 1, wait_until: 0, deadline: 0, phase: '' }, now).label, freeStatus({ minutes: 1, wait_until: 0, deadline: 1, phase: '' }, now).label,
    ];
    for (const text of shown) {
      assert.doesNotMatch(text, vietnamese, lang);
      assert.doesNotMatch(text, /\{|undefined/, lang);
    }
    assert.equal(pcReason(pc({ state: 'needs_action', advice_code: 'mã_mới' }), now), 'chữ của server', 'mã lạ thì hiện câu của server');
  }
});

// Trang quản trị giữ tiếng Việt.
const adminOnly = /^(Admin\w*|FinanceForms)\.tsx$/;
// Trong file dùng chung (shell.tsx, PcPanel.tsx): phần của khu quản trị nằm từ dấu này tới hết khối.
const adminBlocks = /\/\/ i18n: chỉ quản trị[\s\S]*?\/\/ i18n: hết/g;

test('trang đã dịch không còn chữ tiếng Việt viết thẳng trong code', () => {
  const root = join(process.cwd(), 'web/src');
  const files = [...readdirSync(root).filter((name) => name.endsWith('.tsx')),
    ...readdirSync(join(root, 'pages')).filter((name) => name.endsWith('.tsx') && !adminOnly.test(name)).map((name) => 'pages/' + name)];
  assert.ok(files.length > 5);
  for (const file of files) {
    const code = readFileSync(join(root, file), 'utf8').replace(adminBlocks, '')
      .replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '').replace(/console\.\w+\(.*$/gm, '');
    code.split('\n').forEach((line) => assert.doesNotMatch(line, vietnamese, `${file}: ${line.trim()}`));
  }
});

// "15.000" dán vào ô kiểu tiếng Anh bị hiểu là 15: mọi ô số tiền phải xử lý lúc dán (pasteAmount).
test('mọi ô nhập số tiền xử lý số dán vào có dấu phân cách', () => {
  const root = join(process.cwd(), 'web/src');
  let found = 0;
  for (const file of ['ui.tsx', ...readdirSync(join(root, 'pages')).filter((name) => name.endsWith('.tsx')).map((name) => 'pages/' + name)]) {
    const code = readFileSync(join(root, file), 'utf8');
    for (const [start] of [...code.matchAll(/<NumberInput\b/g)].map((match) => [match.index])) {
      const element = code.slice(start, code.indexOf('/>', start));
      if (!element.includes('numberSeparators()') && !element.includes('thousandSeparator')) continue;
      found += 1;
      assert.match(element, /onPaste=/, `${file}: ${element.slice(0, 120)}`);
    }
  }
  assert.ok(found >= 4);
});
