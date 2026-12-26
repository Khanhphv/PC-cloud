const assert = require('node:assert/strict');
// SMOKE_URL, SMOKE_WAIT_MS chỉ để test (test/smoke.test.ts).
const base = process.env.SMOKE_URL || 'http://127.0.0.1:8080';
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function request(path, headers, status) {
  const response = await fetch(base + path, { headers, signal: AbortSignal.timeout(2000) });
  assert.equal(response.status, status, path);
  return response;
}

async function check() {
  const authenticated = await request('/api/agents', { Authorization: 'Bearer ' + process.env.API_TOKEN }, 200);
  const hosts = await authenticated.json();
  assert.ok(Array.isArray(hosts));
  await request('/api/agents', {}, 401);
  await request('/api/v1/hosts', {}, 403);
  await request('/api/v1/hosts', { 'X-PC-Cloud-Proxy': process.env.PC_CLOUD_PROXY_SECRET }, 401);
  const release = await (await request('/api/public/updates/client', {}, 200)).json();
  assert.equal(typeof release.minimum, 'string');
  assert.notEqual(release.catalog_error, true);
  // Khai đúng phiên bản app tối thiểu: không khai thì server trả 426 ngay khi quản trị đặt mức này,
  // và mọi lần deploy (cả bản quay lại) đều bị coi là lỗi.
  await request('/api/public/hosts', { 'X-PC-Cloud-Version': release.minimum }, 200);
  await request('/app/', {}, 200);
  // API web (SPA) sống và vẫn đòi phiên: route này có ở mọi bản, nên smoke dùng được cho cả bản quay lại.
  await request('/api/web/me', { 'X-PC-Cloud-Proxy': process.env.PC_CLOUD_PROXY_SECRET }, 401);
  console.log(JSON.stringify({ hosts: hosts.length, online: hosts.filter((host) => host.online).length,
    minimumClientVersion: release.minimum }));
}

(async () => {
  // Nest khởi động + migrate DB trên t3.small có thể chậm: chờ tối đa 60s.
  const stop = Date.now() + Number(process.env.SMOKE_WAIT_MS || 60000);
  for (;;) {
    try { await check(); return; }
    catch (error) {
      if (Date.now() > stop) throw error;
      await sleep(500);
    }
  }
})().catch((error) => { console.error(error.message); process.exitCode = 1; });
