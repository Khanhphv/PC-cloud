import { Injectable } from '@nestjs/common';
import { createPublicKey, KeyObject, verify } from 'node:crypto';
import { closeSync, openSync, readSync } from 'node:fs';
import { Settings } from '../settings';
import { releaseVersion } from './version-policy';

export type Component = 'client' | 'agent';
export interface Release { version: string; url: string; sha256: string; signature: string }

export interface ReleaseSource {
  lookup(component: Component): Release | undefined;
  verified(component: Component, value: unknown): Release;
}

@Injectable()
export class ReleaseCatalog implements ReleaseSource {
  private readonly key?: KeyObject;

  constructor(private readonly settings: Settings) {
    if (!settings.options.releaseCatalog) return;
    const key = base64(settings.options.updateKey ?? '');
    if (key.length !== 32) throw new Error('PC_CLOUD_UPDATE_KEY must contain an Ed25519 public key');
    this.key = createPublicKey({
      format: 'der', type: 'spki',
      key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), key]),
    });
  }

  lookup(component: Component): Release | undefined {
    const path = this.settings.options.releaseCatalog;
    if (!path) return;
    const fd = openSync(path, 'r');
    try {
      const content = Buffer.alloc(65537);
      let total = 0;
      while (total < content.length) {
        const count = readSync(fd, content, total, content.length - total, null);
        if (!count) break;
        total += count;
      }
      if (total > 65536) throw new Error('release catalog too large');
      const data = JSON.parse(content.subarray(0, total).toString('utf8'));
      if (data == null || typeof data !== 'object' || Array.isArray(data)) throw new Error('invalid release catalog');
      return data[component] === undefined ? undefined : this.verified(component, data[component]);
    } finally {
      closeSync(fd);
    }
  }

  verified(component: Component, value: unknown): Release {
    const { version, url, sha256, signature } = (value ?? {}) as Partial<Release>;
    if (typeof version !== 'string' || !releaseVersion.test(version) ||
        typeof url !== 'string' || !url.startsWith('https://') || /[\r\n]/.test(url) ||
        typeof sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(sha256) ||
        typeof signature !== 'string' || !this.key) throw new Error('invalid release');
    const target = new URL(url);
    if (!target.hostname || target.protocol !== 'https:' || target.username || target.password) {
      throw new Error('invalid release URL');
    }
    const signed = ['pc-cloud-release-v1', component, 'windows-x64', version, url, sha256, ''].join('\n');
    const bytes = base64(signature);
    if (bytes.length !== 64 || !verify(null, Buffer.from(signed), this.key, bytes)) throw new Error('invalid release signature');
    return { version, url, sha256, signature };
  }
}

function base64(value: string): Buffer {
  const bytes = Buffer.from(value, 'base64');
  if (bytes.toString('base64') !== value) throw new Error('invalid base64');
  return bytes;
}
