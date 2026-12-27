import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createApp } from '../src/app';
import { Settings } from '../src/settings';
import { Fetch } from '../src/updates/github-releases';
import { ReleaseCatalog } from '../src/updates/release-catalog';

const repo = 'Owner/PC-cloud';
const { publicKey, privateKey } = generateKeyPairSync('ed25519');
const updateKey = publicKey.export({ format: 'der', type: 'spki' }).subarray(-32).toString('base64');
const assetBase = (tag: string) => `https://github.com/${repo}/releases/download/${tag}/`;

function signed(component: string, version: string, url: string, key = privateKey) {
  const sha256 = 'ab'.repeat(32);
  const bytes = Buffer.from(['pc-cloud-release-v1', component, 'windows-x64', version, url, sha256, ''].join('\n'));
  return { version, url, sha256, signature: sign(null, bytes, key).toString('base64') };
}

// GitHub giả: releases = danh sách tag; files = nội dung các URL asset.
function fakeGitHub() {
  const releases: object[] = [];
  const files = new Map<string, string>();
  const requests: string[] = [];
  const fetch: Fetch = async (url) => {
    requests.push(url);
    const page = new RegExp(`^https://api\\.github\\.com/repos/${repo}/releases\\?per_page=100&page=(\\d+)$`).exec(url);
    if (page) {
      const start = (Number(page[1]) - 1) * 100;
      return { ok: true, status: 200, text: async () => JSON.stringify(releases.slice(start, start + 100)) };
    }
    const body = files.get(url);
    return { ok: body !== undefined, status: body === undefined ? 404 : 200, text: async () => body ?? '' };
  };
  const publish = (component: 'agent' | 'client', version: string, options: { draft?: boolean; descriptor?: object } = {}) => {
    const tag = `pc-${component}-v${version}`;
    const base = assetBase(tag);
    const binary = base + (component === 'agent' ? 'pc-agent-windows-x64.exe' : 'pc-client-windows-x64.msi');
    const descriptor = base + `${component}-release.json`;
    files.set(descriptor, JSON.stringify(options.descriptor ?? { [component]: signed(component, version, binary) }));
    const assets = [{ name: `${component}-release.json`, browser_download_url: descriptor },
      { name: component === 'agent' ? 'PCCloudAgentSetup.cmd' : 'pc-client-windows-x64.msi',
        browser_download_url: component === 'agent' ? base + 'PCCloudAgentSetup.cmd' : binary }];
    releases.unshift({ tag_name: tag, draft: !!options.draft, prerelease: false, assets });
    return { tag, binary };
  };
  return { fetch, publish, requests, releases };
}

test('release catalog follows the newest signed GitHub release of each component', async () => {
  const github = fakeGitHub();
  const catalog = new ReleaseCatalog(new Settings('api', ':memory:', '', {}, false, {
    updateKey, releaseRepo: repo, releaseFetch: github.fetch,
  }));
  await catalog.refresh();
  assert.equal(catalog.lookup('agent'), undefined);
  assert.equal(catalog.download('agent'), undefined);

  const agent = github.publish('agent', '0.10.0');
  github.publish('agent', '0.9.0'); // tag cũ hơn đăng sau: vẫn lấy 0.10.0 (so phiên bản, không theo thứ tự)
  const client = github.publish('client', '0.3.0');
  github.releases.unshift({ tag_name: 'pc-client-v9.0.0', draft: false, prerelease: true, assets: [] });
  github.releases.unshift({ tag_name: 'sunshine-pilot-v1', draft: false, prerelease: false, assets: [] });
  github.publish('client', '0.4.0', { draft: true });
  await catalog.refresh();
  assert.equal(catalog.lookup('agent')?.version, '0.10.0');
  assert.equal(catalog.lookup('agent')?.url, agent.binary);
  assert.equal(catalog.download('agent'), assetBase(agent.tag) + 'PCCloudAgentSetup.cmd');
  assert.equal(catalog.lookup('client')?.version, '0.3.0');
  assert.equal(catalog.download('client'), client.binary);

  // Tag không đổi: không tải lại descriptor.
  const before = github.requests.length;
  await catalog.refresh();
  assert.equal(github.requests.length, before + 1);

  // Bản mới ký sai khóa, khác phiên bản tag, hoặc thiếu descriptor: giữ bản đã kiểm, không ảnh hưởng component kia.
  const attacker = generateKeyPairSync('ed25519').privateKey;
  github.publish('agent', '0.11.0', { descriptor: { agent: signed('agent', '0.11.0', assetBase('pc-agent-v0.11.0') + 'x.exe', attacker) } });
  github.publish('client', '0.5.0');
  await catalog.refresh();
  assert.equal(catalog.lookup('agent')?.version, '0.10.0');
  assert.equal(catalog.lookup('client')?.version, '0.5.0');
  github.publish('agent', '0.12.0', { descriptor: { agent: signed('agent', '0.11.5', assetBase('pc-agent-v0.12.0') + 'x.exe') } });
  await catalog.refresh();
  assert.equal(catalog.lookup('agent')?.version, '0.10.0');

  // Trang quản trị thấy link đang trỏ đâu và tag nào bị bỏ qua.
  const status = catalog.status();
  assert.equal(status.repo, repo);
  assert.ok(status.checked_at > Date.now() - 60_000);
  assert.equal(status.error, '');
  assert.deepEqual(status.downloads.agent, { url: assetBase(agent.tag) + 'PCCloudAgentSetup.cmd', version: '0.10.0', tag: agent.tag, from: 'github' });
  assert.equal(status.downloads.client.tag, 'pc-client-v0.5.0');
  assert.deepEqual(status.skipped, ['pc-agent-v0.12.0: descriptor khác phiên bản của tag', 'pc-agent-v0.11.0: invalid release signature']);

  // Nhiều prerelease main-build đẩy tag pc-* sang trang sau: catalog mới (sau restart) vẫn thấy.
  for (let i = 0; i < 150; i++) github.releases.unshift({ tag_name: `main-build-${i}`, draft: false, prerelease: true, assets: [] });
  const restarted = new ReleaseCatalog(new Settings('api', ':memory:', '', {}, false, {
    updateKey, releaseRepo: repo, releaseFetch: github.fetch,
  }));
  await restarted.refresh();
  assert.equal(restarted.lookup('agent')?.version, '0.10.0');
  assert.equal(restarted.lookup('client')?.version, '0.5.0');

  // GitHub lỗi/trả rác: giữ nguyên.
  const broken = new ReleaseCatalog(new Settings('api', ':memory:', '', {}, false, {
    updateKey, releaseRepo: repo, releaseFetch: async () => ({ ok: true, status: 200, text: async () => '{"x":1}' }),
  }));
  await broken.refresh();
  assert.equal(broken.lookup('agent'), undefined);
  assert.match(broken.status().error, /không hợp lệ/);
  assert.equal(broken.status().checked_at, 0);
  assert.deepEqual(broken.status().downloads.agent, { url: '', version: '', tag: '', from: '' });

  // GitHub lỗi sau khi đã đọc được: link giữ nguyên, lỗi hiện ra, đọc lại được thì hết lỗi.
  let down = false;
  const flaky = new ReleaseCatalog(new Settings('api', ':memory:', '', {}, false, {
    updateKey, releaseRepo: repo, releaseFetch: async (url) => down ? { ok: false, status: 403, text: async () => '' } : github.fetch(url),
  }));
  await flaky.refresh();
  const checked = flaky.status().checked_at;
  down = true;
  await flaky.refresh();
  assert.match(flaky.status().error, /403/);
  assert.equal(flaky.status().checked_at, checked);
  assert.equal(flaky.status().downloads.agent.version, '0.10.0');
  down = false;
  await flaky.refresh();
  assert.equal(flaky.status().error, '');

  assert.throws(() => new ReleaseCatalog(new Settings('api', ':memory:', '', {}, false, { releaseRepo: 'bad repo', updateKey })), /owner\/repo/);
  assert.throws(() => new ReleaseCatalog(new Settings('api', ':memory:', '', {}, false, { releaseRepo: repo })), /PC_CLOUD_UPDATE_KEY/);
});

test('RELEASE_CATALOG file overrides GitHub per component', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'pc-releases-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'releases.json');
  const pinned = signed('client', '0.2.0', 'https://downloads.example.test/client.msi');
  writeFileSync(file, JSON.stringify({ client: pinned }));
  const github = fakeGitHub();
  const agent = github.publish('agent', '0.5.0');
  github.publish('client', '0.3.0');
  const catalog = new ReleaseCatalog(new Settings('api', ':memory:', '', {}, false, {
    updateKey, releaseRepo: repo, releaseFetch: github.fetch, releaseCatalog: file,
  }));
  await catalog.refresh();
  assert.deepEqual(catalog.lookup('client'), pinned);
  assert.equal(catalog.download('client'), pinned.url);
  assert.deepEqual(catalog.status().downloads.client, { url: pinned.url, version: '0.2.0', tag: '', from: 'file' });
  assert.equal(catalog.lookup('agent')?.url, agent.binary);
  // File hỏng: link lùi về GitHub, trang quản trị vẫn mở được.
  writeFileSync(file, '{hỏng');
  assert.equal(catalog.status().downloads.client.from, 'github');
  assert.equal(catalog.status().downloads.client.version, '0.3.0');
});

test('download links redirect to the newest verified installer', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'pc-downloads-'));
  const github = fakeGitHub();
  const agent = github.publish('agent', '0.5.0');
  const app = await createApp(new Settings('api', join(dir, 'db.sqlite'), '', {}, false, {
    updateKey, releaseRepo: repo, releaseFetch: github.fetch,
  }), false);
  t.after(async () => {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  });
  await app.listen(0, '127.0.0.1');
  const url = await app.getUrl();
  await app.get(ReleaseCatalog).refresh();
  const setup = await fetch(url + '/download/agent-setup', { redirect: 'manual' });
  assert.equal(setup.status, 302);
  assert.equal(setup.headers.get('location'), assetBase(agent.tag) + 'PCCloudAgentSetup.cmd');
  assert.equal(setup.headers.get('cache-control'), 'no-store');
  const missing = await fetch(url + '/download/client', { redirect: 'manual' });
  assert.equal(missing.status, 503);
  assert.match(await missing.text(), /No release is available yet/);
  const translated = await fetch(url + '/download/client', { redirect: 'manual', headers: { Cookie: 'pc_lang=vi' } });
  assert.match(await translated.text(), /Chưa có bản phát hành/);
  assert.equal((await fetch(url + '/download/other', { redirect: 'manual' })).status, 404);
  const update = await fetch(url + '/api/public/updates/agent');
  assert.equal((await update.json()).version, '0.5.0');
});
