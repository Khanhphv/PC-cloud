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
  assert.deepEqual(loadTerms(dir), { version: '2.1', effective: '2027-01-02', markdown: '# Điều khoản\n\n**Phiên bản:** 2.1 · **Áp dụng từ:** 2027-01-02' });
});

test('/terms and /api/public/terms are public and agree on the version', async (t) => {
  const s = await server(t, { payments: false });
  const url = await s.app().getUrl();
  const page = await fetch(url + '/terms');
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

test('the PC activation page links to the terms', () => {
  assert.match(connectPage, /href="\/terms"/);
});
