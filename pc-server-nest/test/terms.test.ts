import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { connectPage } from '../src/web/connect-page';
import { webRoot } from '../src/web/spa.controller';
import { loadTerms, renderTermsPage, termsCSP } from '../src/web/terms';
import { server } from './rental-server';

// Điều khoản thật trong bản build web: có phiên bản, ngày áp dụng, và comment cho người sửa đã bị cắt.
test('loadTerms reads version and effective date from the built terms.md', async () => {
  const terms = loadTerms(webRoot());
  assert.ok(terms, 'web/public/terms.md phải được vite chép vào dist/web-app');
  assert.match(terms.version, /^\d+\.\d+$/);
  assert.match(terms.effective, /^\d{4}-\d{2}-\d{2}$/);
  assert.ok(!terms.markdown.includes('<!--'), 'comment HTML phải bị bỏ, app Qt không ẩn được');
  assert.ok(terms.markdown.startsWith('# Điều khoản sử dụng PC Cloud'));
  const page = await renderTermsPage(terms);
  assert.match(page, /<h1>Điều khoản sử dụng PC Cloud<\/h1>/);
  assert.match(page, /<table>/, 'bảng Markdown phải thành bảng HTML');
  assert.ok(page.includes('<strong>Phiên bản:</strong> ' + terms.version));
  assert.ok(!page.includes('<script'), 'trang tĩnh, CSP không cho script');
});

test('loadTerms refuses a file without the version line', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'pc-terms-'));
  const warn = t.mock.method(console, 'warn', () => {});
  assert.equal(loadTerms(dir), undefined, 'thiếu file');
  writeFileSync(join(dir, 'terms.md'), '# Điều khoản\n\nKhông có dòng phiên bản.\n');
  assert.equal(loadTerms(dir), undefined);
  assert.equal(warn.mock.callCount(), 1);
  writeFileSync(join(dir, 'terms.md'), '<!-- ghi chú -->\n# Điều khoản\n\n**Phiên bản:** 2.1 · **Áp dụng từ:** 2027-01-02\n');
  assert.deepEqual(loadTerms(dir), { lang: 'vi', version: '2.1', effective: '2027-01-02', markdown: '# Điều khoản\n\n**Phiên bản:** 2.1 · **Áp dụng từ:** 2027-01-02' });
});

test('/terms and /api/public/terms are public and agree on the version', async (t) => {
  const s = await server(t, { payments: false });
  const url = await s.app().getUrl();
  const page = await fetch(url + '/terms?lang=vi');
  assert.equal(page.status, 200);
  assert.equal(page.headers.get('content-security-policy'), termsCSP);
  assert.equal(page.headers.get('content-type'), 'text/html; charset=utf-8');
  assert.equal(page.headers.get('cache-control'), 'no-store');
  const html = await page.text();
  assert.match(html, /<h1>Điều khoản sử dụng PC Cloud<\/h1>/);

  const api = await fetch(url + '/api/public/terms');
  assert.equal(api.status, 200);
  const body = await api.json() as { version: string; effective: string; url: string; markdown: string };
  assert.equal(body.url, '/terms');
  assert.ok(html.includes('<strong>Phiên bản:</strong> ' + body.version));
  assert.ok(body.markdown.includes('**Áp dụng từ:** ' + body.effective));
  assert.ok(!body.markdown.includes('<!--'));

  // Thiếu bản build web: 503 chứ không sập, và không giữ cache của thư mục trống.
  const previous = process.env.PC_CLOUD_WEB_DIR;
  process.env.PC_CLOUD_WEB_DIR = mkdtempSync(join(tmpdir(), 'pc-terms-empty-'));
  t.after(() => { if (previous === undefined) delete process.env.PC_CLOUD_WEB_DIR; else process.env.PC_CLOUD_WEB_DIR = previous; });
  assert.equal((await fetch(url + '/terms')).status, 503);
  assert.equal((await fetch(url + '/api/public/terms')).status, 503);
});

// Bản dịch ứng từng dòng với bản gốc (trừ dòng ghi chú "bản tiếng Việt là bản gốc"): cùng loại dòng, cùng con số,
// cùng số chỗ in đậm. Đổi số tiền, thời hạn ở bản gốc mà quên bản dịch là fail ở đây.
test('the translated terms match the Vietnamese original line by line', async () => {
  const original = loadTerms(webRoot());
  assert.ok(original);
  const kind = (line: string) => /^(#+ |- |\d+\. |\||---$)/.exec(line)?.[1] ?? (line ? 'text' : '');
  const numbers = (line: string) => (line.replace(/(?<![\d.,])\d{1,3}([.,]\d{3})+(?![\d.,]*\d)/g, (n) => n.replace(/[.,]/g, '')).match(/\d+(\.\d+)*/g) ?? []).sort();
  const code = (line: string) => (line.match(/`[^`]+`/g) ?? []).filter((item) => !/[^\x00-\x7f]/.test(item)).filter((item) => !item.includes(' ')).sort();
  const lines = original.markdown.split('\n');
  for (const [lang, note] of [['en', 'the Vietnamese version applies'], ['zh', '以越南语版本为准']] as const) {
    const terms = loadTerms(webRoot(), lang);
    assert.equal(terms?.lang, lang, 'bản dịch phải cùng phiên bản và ngày áp dụng với terms.md');
    const translated = terms.markdown.split('\n');
    const at = translated.findIndex((line) => line.includes(note));
    assert.ok(at > 0 && at < 5, 'ghi chú bản gốc phải ở đầu trang');
    translated.splice(at, 2);
    assert.equal(translated.length, lines.length);
    lines.forEach((line, index) => {
      const where = `${lang}, dòng ${index + 1}: ${translated[index]}`;
      assert.equal(kind(translated[index]), kind(line), where);
      assert.deepEqual(numbers(translated[index]), numbers(line), where);
      assert.deepEqual(code(translated[index]), code(line), where);
      assert.equal(translated[index].split('**').length, line.split('**').length, where);
    });
    const page = await renderTermsPage(terms);
    // Dấu ** đóng nằm giữa dấu câu và chữ Hán thì Markdown không nhận, chữ ** hiện nguyên trên trang.
    assert.ok(!page.includes('**'), 'còn ** chưa thành in đậm');
    assert.ok(!page.includes('<script'));
  }
});

test('a missing or outdated translation falls back to the Vietnamese terms', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'pc-terms-lang-'));
  const warn = t.mock.method(console, 'warn', () => {});
  const write = (name: string, text: string) => writeFileSync(join(dir, name), text);
  write('terms.md', '**Phiên bản:** 1.2 · **Áp dụng từ:** 2027-01-02\n');
  assert.equal(loadTerms(dir, 'en')?.lang, 'vi', 'thiếu file');
  write('terms.en.md', '**Version:** 1.1 · **Effective from:** 2027-01-02\n');
  assert.equal(loadTerms(dir, 'en')?.lang, 'vi', 'khác phiên bản');
  write('terms.en.md', '**Version:** 1.2 · **Effective from:** 2027-01-01\n');
  assert.equal(loadTerms(dir, 'en')?.lang, 'vi', 'khác ngày áp dụng');
  assert.equal(warn.mock.callCount(), 3);
  write('terms.en.md', '**Version:** 1.2 · **Effective from:** 2027-01-02\n');
  assert.equal(loadTerms(dir, 'en')?.lang, 'en');
});

test('/terms follows ?lang=, then the cookie, then English; the API without lang stays Vietnamese', async (t) => {
  const s = await server(t, { payments: false });
  const url = await s.app().getUrl();
  const open = async (query: string, cookie = '') => {
    const reply = await fetch(url + '/terms' + query, { headers: cookie ? { Cookie: cookie } : {} });
    const html = await reply.text();
    // Link Đăng nhập sang host khác: chỉ mang ngôn ngữ khi người đọc đã chọn.
    return { lang: /<html lang="([^"]+)"/.exec(html)?.[1], login: /href="(\/app\/[^"]*)"/.exec(html)?.[1], cookie: reply.headers.get('set-cookie') };
  };
  assert.deepEqual(await open(''), { lang: 'en', login: '/app/', cookie: null });
  assert.deepEqual(await open('', 'pc_lang=zh'), { lang: 'zh-Hans', login: '/app/?lang=zh', cookie: null });
  const chosen = await open('?lang=vi', 'pc_lang=zh');
  assert.equal(chosen.lang, 'vi');
  assert.match(chosen.cookie ?? '', /^pc_lang=vi; Path=\/;/);
  assert.deepEqual(await open('?lang=fr'), { lang: 'en', login: '/app/', cookie: null });

  const api = async (query: string, headers = {}) => (await fetch(url + '/api/public/terms' + query, { headers })).json() as Promise<{ lang: string; version: string; markdown: string }>;
  const original = await api('', { Cookie: 'pc_lang=zh' });
  assert.equal(original.lang, 'vi', 'app đã phát hành không gửi lang');
  for (const [lang, title] of [['en', '# PC Cloud Terms of Use'], ['zh', '# PC Cloud 使用条款']]) {
    const terms = await api('?lang=' + lang);
    assert.equal(terms.lang, lang);
    assert.equal(terms.version, original.version, 'cùng phiên bản nên đổi ngôn ngữ không bắt đồng ý lại');
    assert.ok(terms.markdown.startsWith(title));
  }
});

test('the PC activation page links to the terms', () => {
  for (const lang of ['vi', 'en', 'zh'] as const) assert.match(connectPage(lang), /href="\/terms"/);
});
