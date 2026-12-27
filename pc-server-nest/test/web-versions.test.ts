import assert from 'node:assert/strict';
import test from 'node:test';
import { compareVersions, countVersions, sourceProblem, validVersion, versionGroup } from '../web/src/lib/versions';

test('release versions are a.b.c and compare numerically', () => {
  assert.equal(validVersion('0.5.1'), true);
  assert.equal(validVersion('1.10.0'), true);
  assert.equal(validVersion('v1.2.3'), false);
  assert.equal(validVersion('1.2'), false);
  assert.equal(validVersion('01.2.3'), false);
  assert.equal(compareVersions('0.5.1', '0.5.1'), 0);
  assert.equal(compareVersions('0.5.1', '0.10.0'), -1, 'so theo số, không theo chữ');
  assert.equal(compareVersions('1.0.0', '0.99.99'), 1);
  assert.equal(compareVersions('', '0.0.1'), -1, 'không có phiên bản coi là thấp nhất');
  assert.equal(compareVersions('dev', ''), 0);
});

test('versions are grouped by what the admin has to do', () => {
  const release = { version: '0.5.8', minimum: '0.5.3' };
  assert.equal(versionGroup('0.5.8', release), 'latest');
  assert.equal(versionGroup('0.6.0', release), 'latest', 'bản thử mới hơn bản phát hành');
  assert.equal(versionGroup('0.5.7', release), 'outdated');
  assert.equal(versionGroup('0.5.2', release), 'below');
  assert.equal(versionGroup('0.5.2', release, 'failed'), 'failed');
  assert.equal(versionGroup('0.5.8', release, 'failed'), 'latest', 'đã cài tay lên bản mới nhất');
  assert.equal(versionGroup(null, release), 'unknown', 'chưa ghi nhận thì không kết luận là bản cũ');
  assert.equal(versionGroup('', release), 'below', 'server coi thiếu phiên bản là bản cũ');
  assert.equal(versionGroup('', { version: '0.5.8', minimum: '' }), 'unknown');
  assert.equal(versionGroup('0.5.8', { version: '', minimum: '' }), 'unknown', 'nguồn phát hành lỗi');
  assert.deepEqual(countVersions([{ group: 'latest' }, { group: 'below' }, { group: 'latest' }]),
    { all: 3, latest: 2, outdated: 0, below: 1, failed: 0, unknown: 0 });
});

test('download source problems are reported, healthy source is silent', () => {
  const now = 10 * 3600_000;
  const healthy = { repo: 'o/r', checked_at: now - 60_000, error: '', skipped: [], downloads: { client: { url: 'https://c' }, agent: { url: 'https://a' } } };
  assert.equal(sourceProblem(healthy, now), undefined);
  assert.match(sourceProblem({ ...healthy, downloads: { client: { url: '' }, agent: { url: 'https://a' } } }, now)!, /chưa tải được app từ web/);
  assert.match(sourceProblem({ ...healthy, skipped: ['pc-agent-v9: lỗi'] }, now)!, /bị bỏ qua/);
  assert.match(sourceProblem(healthy, now, true)!, /RELEASE_CATALOG/);
  assert.match(sourceProblem({ ...healthy, error: '403' }, now)!, /bị lỗi/);
  assert.match(sourceProblem({ ...healthy, checked_at: now - 31 * 60_000 }, now)!, /30 phút/);
  assert.equal(sourceProblem({ ...healthy, repo: '', checked_at: 0 }, now), undefined, 'chỉ dùng RELEASE_CATALOG');
});
