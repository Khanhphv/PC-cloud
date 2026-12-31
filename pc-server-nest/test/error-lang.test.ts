import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { createHash, randomBytes } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { join } from 'node:path';
import { test } from 'node:test';
import { errorTexts } from '../src/error-texts';
import { pcStatus } from '../src/pilot/pilot-hosts';
import { PilotError } from '../src/pilot/transaction';
import { errorMessage, requestLang } from '../src/request-lang';
import { connectCSP, connectPage } from '../src/web/connect-page';
import { texts } from '../web/src/lib/i18n';
import { price, renterId, server } from './rental-server';

const vietnamese = /[àáảãạăằắẳẵặâầấẩẫậđèéẻẽẹêềếểễệìíỉĩịòóỏõọôồốổỗộơờớởỡợùúủũụưừứửữựỳýỷỹỵ]/i;
const request = (headers: Record<string, string>, url = '/api/web/host/pcs') => ({ headers, url }) as unknown as IncomingMessage;

test('bản dịch lỗi có đủ ba bản và cùng tham số', () => {
  const names = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map((match) => match[1]).sort();
  for (const [code, [vi, en, zh]] of Object.entries(errorTexts)) {
    assert.deepEqual([names(en), names(zh)], [names(vi), names(vi)], code);
    assert.doesNotMatch(en, vietnamese, code);
    assert.doesNotMatch(zh, vietnamese, code);
    assert.match(zh, /\p{Script=Han}/u, code);
  }
});

test('ngôn ngữ của request: trang đang mở thắng cookie, giá trị lạ thì bỏ', () => {
  assert.equal(requestLang(request({})), undefined);
  assert.equal(requestLang(request({ cookie: 'a=1; pc_lang=zh' })), 'zh');
  assert.equal(requestLang(request({ cookie: 'pc_lang=en', 'x-pc-lang': 'vi' })), 'vi');
  assert.equal(requestLang(request({ cookie: 'pc_lang=constructor' })), undefined);
});

test('lỗi chỉ được dịch khi request có ngôn ngữ, khu quản trị giữ nguyên văn', () => {
  const limit = new PilotError(409, 'Mỗi tài khoản...', 'pc_limit', { max: 5 });
  assert.equal(errorMessage(request({}), limit), 'Mỗi tài khoản...');
  assert.match(errorMessage(request({ cookie: 'pc_lang=en' }), limit), /up to 5 PCs/);
  assert.match(errorMessage(request({ cookie: 'pc_lang=zh' }), limit), /5 台主机/);
  assert.equal(errorMessage(request({ cookie: 'pc_lang=en' }, '/api/web/admin/pcs/x'), limit), 'Mỗi tài khoản...');
  assert.equal(errorMessage(request({ cookie: 'pc_lang=en' }), new PilotError(409, 'price changed')), 'price changed', 'lỗi không có mã');
});

// App và agent đã phát hành so khớp nguyên văn: gắn mã để dịch được phép, đổi chữ hoặc mã trạng thái thì không.
// Cố ý đổi thì phải kiểm pc-client và pc-agent trước rồi mới sửa bảng này.
test('chữ gốc và mã trạng thái của mọi lỗi có mã được giữ nguyên', () => {
  const root = join(process.cwd(), 'src');
  const found = new Set<string>();
  for (const name of readdirSync(root, { recursive: true, encoding: 'utf8' }).filter((name) => name.endsWith('.ts'))) {
    for (const [, status, message, code] of readFileSync(join(root, name), 'utf8').matchAll(/new PilotError\(([^,]+),\s*('[^']*'|`[^`]*`),\s*'([a-z_]+)'/g)) {
      found.add(`${code} ${status} ${message.slice(1, -1)}`);
    }
  }
  assert.deepEqual([...found].sort(), [
    'activation_invalid 400 invalid host proof',
    'attempt_unavailable 403 PC or attempt unavailable',
    'command_failed 502 Không gửi được lệnh',
    'discord_unavailable 503 Discord đang bận, thử lại sau.',
    'discord_required 403 Cần đăng nhập Discord',
    'file_missing 404 Không có file này.',
    'login_locked 429 Sai quá nhiều lần, thử lại sau 15 phút',
    'login_required 401 login required',
    'login_wrong 401 Sai tên đăng nhập hoặc mật khẩu',
    'not_invited 403 account not invited',
    'owner_revoked 403 Tài khoản đã bị thu hồi quyền chủ máy.',
    'password_change_required 403 password change required',
    'password_length 400 Mật khẩu mới cần ${minPasswordLength}–256 ký tự',
    'password_same 400 Mật khẩu mới phải khác mật khẩu cũ',
    'password_wrong 403 Mật khẩu hiện tại không đúng',
    'payments_paused 404 payments disabled',
    'pc_has_session 409 PC đang có phiên thuê hoặc chờ xác nhận sạch',
    'pc_in_use 409 PC đang có người thuê',
    'pc_limit 409 Mỗi tài khoản liên kết tối đa ${this.settings.maxPcsPerOwner} PC. Gỡ PC không dùng trên web hoặc liên hệ quản trị.',
    'pc_not_linkable 409 PC chưa kết nối hoặc đã thuộc tài khoản khác.',
    'pc_offline 409 PC đang offline',
    'pc_settings_invalid 400 Tên, giá hoặc thời lượng không hợp lệ',
    'pc_unavailable 403 PC unavailable',
    'pc_unavailable owner ? 403 : 404 PC unavailable',
    'qr_failed 502 Chưa tạo được mã QR. Bạn vẫn chuyển khoản được bằng số tài khoản và mã nạp.',
    'release_missing 503 Chưa có bản phát hành, thử lại sau ít phút.',
    'role_required 403 renter access required',
    'too_many_requests 429 Thử lại sau 1 phút',
    'too_many_requests 429 retry later',
    'topup_invalid 400 Số tiền nạp không hợp lệ',
    'unavailable 503 database unavailable',
    'web_login_cancelled 401 Đăng nhập đã hủy. Bạn có thể thử lại từ tray.',
    'web_login_expired 403 invalid login state',
    'web_login_expired 403 login expired',
    'web_login_failed 401 Discord login failed',
    'web_login_limited error.status Đăng nhập quá nhiều lần. Đợi 1 phút rồi thử lại.',
    'web_login_off 503 Discord web login unavailable',
    // Giữ máy trong app (app 0.5.x cũ so nguyên văn các câu này).
    'balance_low 402 insufficient balance',
    'cleanup_limit 409 too many PCs awaiting cleanup',
    'minutes_invalid 400 invalid minutes',
    'other_pc_reserved 409 another PC is reserved',
    'paid_unavailable 409 PC not available for paid rental',
    'pc_cleaning 409 host awaiting cleanup',
    'pc_closed 409 PC closed for rental',
    'pc_not_ready 409 host no longer ready',
    'pc_owner_active 409 host in use',
    'pc_taken 409 host busy',
    'price_changed 409 price changed',
    'session_active 409 another session is active',
    'session_elsewhere 409 session on another device',
    'session_other_account 403 session of another account',
    'trial_left 409 free trial still available on this PC',
    'trial_waiting 409 trial awaiting cleanup',
  ].sort());
});

// App dựa vào mã trong header này; câu trong body theo X-PC-Lang app gửi, app cũ không gửi thì vẫn chữ cũ.
test('lỗi thuê máy trả mã ở X-PC-Error, câu theo X-PC-Lang', async (t) => {
  const s = await server(t);
  const token = randomBytes(32);
  s.db().prepare('INSERT INTO pilot_logins VALUES(?,?,?,unixepoch()+9999)').run(createHash('sha256').update(token).digest(), renterId, 'renter-' + renterId);
  const reserve = async (query: string, headers: Record<string, string> = {}) => {
    const response = await fetch(`${await s.app().getUrl()}/api/v1/pilot/session/reserve?agent=host-1&${query}`, {
      method: 'POST', headers: { 'X-PC-Cloud-Proxy': 'proxy', Authorization: 'Bearer ' + token.toString('hex'), ...headers },
    });
    return [response.status, response.headers.get('x-pc-error'), (await response.text()).trim()];
  };
  assert.deepEqual(await reserve('minutes=60&price=1'), [409, 'price_changed', 'price changed']);
  assert.deepEqual(await reserve('minutes=60&price=1', { 'X-PC-Lang': 'vi' }), [409, 'price_changed', errorTexts.price_changed[0]]);
  assert.deepEqual(await reserve('minutes=60&price=1', { 'X-PC-Lang': 'zh' }), [409, 'price_changed', errorTexts.price_changed[2]]);
  s.db().prepare('UPDATE pilot_pcs SET price=1000000').run();
  assert.deepEqual(await reserve('minutes=60&price=1000000'), [402, 'balance_low', 'insufficient balance']);
  s.db().prepare('UPDATE pilot_pcs SET price=?').run(price);
  assert.deepEqual((await reserve(`minutes=60&price=${price}`)).slice(0, 2), [200, null], 'không lỗi thì không có mã');
});

test('trang mở thẳng (/pilot/*, /download/*) chưa chọn ngôn ngữ thì báo lỗi tiếng Anh', () => {
  const error = new PilotError(403, 'login expired', 'web_login_expired');
  assert.match(errorMessage(request({}, '/pilot/callback?code=1'), error), /has expired/);
  assert.match(errorMessage(request({ cookie: 'pc_lang=vi' }, '/pilot/callback'), error), /đã hết hạn/);
  assert.equal(errorMessage(request({}, '/api/v1/pilot/session'), error), 'login expired');
});

test('API thật trả lỗi theo cookie, không có cookie thì đúng chữ cũ', async (t) => {
  const s = await server(t);
  const url = await s.app().getUrl();
  const call = async (path: string, headers: Record<string, string> = {}) => {
    const response = await fetch(url + path, { headers: { 'X-PC-Cloud-Proxy': 'proxy', ...headers } });
    return { status: response.status, text: (await response.text()).trim() };
  };
  assert.deepEqual(await call('/api/web/host/pcs'), { status: 401, text: 'login required' });
  assert.deepEqual(await call('/api/web/host/pcs', { Cookie: 'pc_lang=en' }), { status: 401, text: 'Please sign in' });
  assert.deepEqual(await call('/api/web/host/pcs', { Cookie: 'pc_lang=en', 'X-PC-Lang': 'zh' }), { status: 401, text: '请先登录' });
  assert.deepEqual(await call('/api/web/admin/users', { Cookie: 'pc_lang=en' }), { status: 401, text: 'login required' });
  assert.equal((await call('/api/v1/pilot/session', { Authorization: 'Bearer x' })).text, 'unauthorized', 'app giữ nguyên');
});

test('trang kích hoạt: chưa chọn thì tiếng Anh, ?lang= được nhớ, đổi ngôn ngữ vẫn giữ proof', async (t) => {
  const s = await server(t);
  const url = await s.app().getUrl() + '/pilot/connect';
  const open = async (query = '', cookie = '') => {
    const response = await fetch(url + query, { headers: { 'X-PC-Cloud-Proxy': 'proxy', Cookie: cookie } });
    return { html: await response.text(), cookie: response.headers.get('set-cookie'), csp: response.headers.get('content-security-policy') };
  };
  const plain = await open();
  assert.match(plain.html, /<html lang="en">.*Activate PC/s);
  assert.equal(plain.cookie, null, 'chưa chọn thì không ghi thay người dùng');
  assert.equal(plain.csp, connectCSP);
  assert.match((await open('', 'pc_lang=vi')).html, /Gắn PC này vào tài khoản của bạn/);
  const chosen = await open('?lang=zh', 'pc_lang=vi');
  assert.match(chosen.html, /<html lang="zh-Hans">.*激活主机/s);
  assert.match(chosen.cookie ?? '', /^pc_lang=zh; Path=\/; .*Secure; SameSite=Lax$/);
  assert.doesNotMatch(chosen.cookie ?? '', /HttpOnly/i, 'trang web phải đọc được');
  const odd = await open('?lang=%22%3E%3Cscript%3E');
  assert.match(odd.html, /<html lang="en">/);
  assert.equal(odd.cookie, null);
  for (const lang of ['vi', 'en', 'zh'] as const) {
    const html = connectPage(lang);
    assert.match(html, /name="proof"/);
    assert.match(html, /a\.hash=proof/);
    if (lang !== 'vi') assert.doesNotMatch(html.replace(/<nav.*<\/nav>|^\s*\/\/.*$/gm, ''), vietnamese);
  }
});

test('mỗi lời khuyên của server có bản dịch trên web, bản tiếng Việt khớp nhau', () => {
  const base = { owner: '1', phase: '', online: true, ready: true, leaseGate: true, hasHealth: true };
  const cases = [
    { ...base, owner: '' }, { ...base, phase: 'dirty' }, { ...base, leaseGate: false }, { ...base, online: false }, { ...base, ready: false },
    { ...base, inUse: true }, { ...base, ready: false, refusing: true }, { ...base, ready: false, otherNetwork: true },
    { ...base, phase: 'dirty', cleaning: true }, { ...base, leftovers: true },
  ].map(pcStatus);
  assert.equal(new Set(cases.map((item) => item.advice_code)).size, 10);
  for (const { advice, advice_code } of cases) {
    assert.equal((texts as Record<string, readonly string[]>)['advice.' + advice_code]?.[0], advice, advice_code);
  }
  assert.deepEqual(pcStatus(base), { status: 'Sẵn sàng', advice_code: '', advice: '' });
});
