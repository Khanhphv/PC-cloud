import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { test } from 'node:test';
import { createApp } from '../src/app';
import { Database } from '../src/database';
import { Settings } from '../src/settings';

// Chạy smoke.cjs thật của deploy.sh. Phải là tiến trình riêng, không chặn: server nằm trong tiến trình test.
function smoke(url: string) {
  return new Promise<{ code: number | null; output: string }>((resolve, reject) => {
    const child = spawn(process.execPath, ['deploy/ec2/smoke.cjs'], {
      env: { ...process.env, API_TOKEN: 'test-api', PC_CLOUD_PROXY_SECRET: 'proxy-secret', SMOKE_URL: url, SMOKE_WAIT_MS: '0' },
    });
    let output = '';
    child.stdout.on('data', (chunk) => { output += chunk; });
    child.stderr.on('data', (chunk) => { output += chunk; });
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, output }));
  });
}

test('deploy smoke check passes with and without a minimum client version', async (t) => {
  const warn = t.mock.method(console, 'warn', () => {});
  const app = await createApp(new Settings('test-api', ':memory:', 'proxy-secret', {}, false, { legacyPublic: true }), false);
  await app.listen(0, '127.0.0.1');
  warn.mock.restore();
  t.after(() => app.close());
  const url = await app.getUrl();

  const open = await smoke(url);
  assert.equal(open.code, 0, open.output);

  // Đặt phiên bản tối thiểu ở trang quản trị không được làm mọi lần deploy bị quay lại bản cũ.
  app.get(Database).connection.exec("INSERT INTO update_policy(component,minimum) VALUES('client','0.4.2')");
  const gated = await smoke(url);
  assert.equal(gated.code, 0, gated.output);
  assert.match(gated.output, /"minimumClientVersion":"0\.4\.2"/);
});
