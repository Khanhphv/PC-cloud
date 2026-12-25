import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Redactor } from '../src/mcp/redact';

const redactor = new Redactor('khoa');
const text = (value: string) => redactor.text(value);

test('secrets, emails and user names are hidden', () => {
  const hex = 'ab12'.repeat(16);
  for (const [input, secret] of [
    [`Authorization: Bearer ${hex}`, hex], [`hash ${hex} xong`, hex], ['Bearer abc.def-ghi_jkl', 'abc.def'],
    ['up --authkey tskey-auth-kXyz123CNTRL-abcdef', 'kXyz123'], ['dùng pcmcp_' + hex, hex],
    ['{"auth_key":"0123abcd","x":1}', '0123abcd'], ['password = hunter22', 'hunter22'], ['pin: 4821', '4821'],
    ['gửi tới khach.hang+1@gmail.com', 'khach.hang'],
    ['open C:\\Users\\Nguyen Van A\\AppData\\x.log', 'Nguyen Van A'], ['"C:\\\\Users\\\\an\\\\x"', '\\an\\'],
    ['C:/Users/binh/x', 'binh'], ['/home/ubuntu2/x', 'ubuntu2'], ['card aa:bb:cc:dd:ee:0f up', 'aa:bb'],
  ]) assert.ok(!text(input).includes(secret), `${input} → ${text(input)}`);
  assert.match(text('open C:\\Users\\Nguyen Van A\\AppData\\x.log'), /AppData\\x\.log$/);
});

test('compound names, flags, cookies, JWTs and quoted values are hidden too', () => {
  for (const [input, secret] of [
    ['access_token=abc123DEF', 'abc123DEF'], ['{"refresh_token":"r3fresh"}', 'r3fresh'], ['PC_CLOUD_PROXY_SECRET=pr0xy', 'pr0xy'],
    ['sunshine_password=hunter22', 'hunter22'], ['agentToken: ag3nt', 'ag3nt'], ['password="my secret pass"', 'secret pass'],
    ['run --password hunter22 --x', 'hunter22'], ['--auth-key  k3y', 'k3y'], ['nhập PIN 4821 xong', '4821'],
    ['Cookie: a=b1b1; c=d2d2', 'd2d2'], ['GET /pilot/callback?code=c0de&state=st4te', 'c0de'], ['&state=st4te', 'st4te'],
    ['jwt eyJhbGciOi.eyJzdWIiOi.c2ln_x', 'eyJzdWIiOi'], ['Discord integration ready for user: "ten khach"', 'ten khach'],
    ["C:\\Users\\O'Brien\\x", 'Brien'], ['MAC:aa:bb:cc:dd:ee:0f', 'aa:bb'],
  ]) assert.ok(!text(input).includes(secret), `${input} → ${text(input)}`);
});

test('escaped JSON, short names and sensitive object keys are hidden', () => {
  for (const [input, secret] of [
    ['body {\\"password\\":\\"abc123\\",\\"x\\":1}', 'abc123'], ['{\\"token\\":\\"t0k3n\\"}', 't0k3n'], ['{\\"pin\\":\\"4821\\"}', '4821'],
    ['login pass=abc123', 'abc123'], ['"private_key":"k3y"', 'k3y'], ['Authorization: Basic dTpw', 'dTpw'],
  ]) assert.ok(!text(input).includes(secret), `${input} → ${text(input)}`);
  assert.match(text('{\\"password\\":\\"abc123\\",\\"x\\":1}'), /x.*1/, 'phần sau secret còn đọc được');
  assert.deepEqual(redactor.value({ password: 'x', api_key: 5, tokens_used: 3, nested: { clientSecret: ['a'] } }),
    { password: '[đã che]', api_key: '[đã che]', tokens_used: 3, nested: { clientSecret: '[đã che]' } });
  assert.equal(text('bypass=1 compass: bắc'), 'bypass=1 compass: bắc');
});

// Log và crash do máy ngoài gửi lên: chuỗi xấu không được làm đứng event loop của server.
test('hostile 16K strings are filtered in linear time', () => {
  for (const unit of ['g', 'g.', '\\', '/', 'a@a-a-', 'a:', '1.', '2001:', 'aa:', 'token="', "token='", 'token ', '--key ', '-', ' ', 'eyJ', 'eyJ.', 'Bearer ', '/home/', "/Users/a'", '1-', '9', 'đ', 'cookie:', '?code=', 'pass', 'password\\', 'token:\\"', 'Authorization']) {
    // Có cả từ khóa đứng trước đoạn lặp: "pin" + 16K dấu cách từng mất nửa giây.
    for (const prefix of ['', 'pin', 'token', 'Bearer', '--key', 'cookie', 'C:\\Users\\', 'password', 'password:', 'Authorization: Basic']) {
      const input = prefix + unit.repeat(Math.ceil(16384 / unit.length));
      const started = performance.now();
      text(input);
      const ms = performance.now() - started;
      assert.ok(ms < 100, `${JSON.stringify([prefix, unit])} mất ${ms.toFixed(0)} ms`);
    }
  }
});

test('Discord IDs and public IPs become stable aliases', () => {
  const id = '300000000000000000';
  const alias = text(id);
  assert.match(alias, /^user-[0-9a-f]{8}$/);
  assert.equal(text(`renter-${id} vào`), `renter-${alias} vào`);
  assert.notEqual(text('301000000000000000'), alias);
  assert.notEqual(new Redactor('khác').text(id), alias);
  const ip = text('118.70.67.109');
  assert.match(ip, /^ip-[0-9a-f]{8}$/);
  assert.equal(text('dial tcp 118.70.67.109:47989: refused, 118.70.67.109.'), `dial tcp ${ip}:47989: refused, ${ip}.`);
  assert.match(text('[2402:800:61c5::12]:443'), /^\[ip-[0-9a-f]{8}\]:443$/);
  assert.match(text('tới 2402:800:61c5::12: refused'), /^tới ip-[0-9a-f]{8}: refused$/);
  assert.ok(!text('::ffff:118.70.67.109').includes('118.70'));
  assert.ok(!text('ip:2402:800:61c5::12').includes('2402'));
  assert.match(text('src:2402:800:61c5:1:2:3:4:5:41641'), /^src:ip-[0-9a-f]{8}:41641$/);
  assert.equal(text('118-70-67-109.dynamic.fpt.vn'), ip + '.dynamic.fpt.vn');
});

test('what diagnosis needs stays readable', () => {
  for (const line of [
    '192.168.1.5 10.0.0.2 172.16.3.4 100.64.0.9 127.0.0.1 0.0.0.0', 'fe80::1 ::1 fd7a:115c:a1e0::1',
    '2026-12-25 12:34:56 agent 0.5.5, Sunshine 2026.1216.54335, driver 32.0.15.6094', 'std::exception at 0x00007ff6a1b2c3d4',
    'attempt q3Zt9-Abc_def0123456789 hết hạn 1766650000000', 'cổng 47984-48010 đã mở',
    'abc::def DEAD::BEEF x::add', 'fd12:2345:6789::1', 'nat_mapping=easy exit code: 1603 code=0xc0000005', 'Basic information', 'aa:bb 12:34:56',
  ]) assert.equal(text(line), line);
});

test('value() walks nested data and cuts only after hiding', () => {
  const id = '300000000000000000';
  assert.deepEqual(redactor.value({ a: [id, 5, null, true], [id]: { b: id } }),
    { a: [text(id), 5, null, true], [text(id)]: { b: text(id) } });
  const cut = redactor.value('x'.repeat(95) + ' ' + id, 100) as string;
  assert.ok(!cut.includes('300') && cut.endsWith('[đã cắt]'), cut);
});
