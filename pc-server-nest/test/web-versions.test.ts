import assert from 'node:assert/strict';
import test from 'node:test';
import { compareVersions, validVersion } from '../web/src/lib/versions';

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
