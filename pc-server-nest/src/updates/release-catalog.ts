import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { createPublicKey, KeyObject, verify } from 'node:crypto';
import { closeSync, openSync, readSync } from 'node:fs';
import { Settings } from '../settings';
import { Fetch, latestReleases, Published, repoPattern } from './github-releases';
import { releaseVersion } from './version-policy';

export type Component = 'client' | 'agent';
export interface Release { version: string; url: string; sha256: string; signature: string }

export interface ReleaseSource {
  lookup(component: Component): Release | undefined;
  verified(component: Component, value: unknown): Release;
}

// Link /download/* của một component đang trỏ tới đâu. from 'file': RELEASE_CATALOG ghi đè GitHub.
export interface DownloadStatus { url: string; version: string; tag: string; from: 'github' | 'file' | '' }
export interface SourceStatus {
  repo: string;
  // Lần cuối đọc được danh sách release (Unix mili giây, 0 là chưa đọc được lần nào).
  checked_at: number;
  // Lỗi của lần đọc gần nhất; rỗng là đọc được.
  error: string;
  // Tag mới hơn bản đang dùng nhưng bị bỏ qua, kèm lý do.
  skipped: string[];
  downloads: Record<Component, DownloadStatus>;
}

export const releasePollMs = 10 * 60_000;

// Nguồn bản phát hành: GitHub Releases của PC_CLOUD_RELEASE_REPO (đọc lại 10 phút/lần), file
// RELEASE_CATALOG (nếu đặt) ghi đè từng component. Cả hai đều phải có chữ ký hợp lệ.
@Injectable()
export class ReleaseCatalog implements ReleaseSource, OnModuleInit, OnModuleDestroy {
  private readonly key?: KeyObject;
  private readonly logger = new Logger('ReleaseCatalog');
  private published: Published = {};
  private timer?: NodeJS.Timeout;
  private checkedAt = 0;
  private error = '';
  private skipped: string[] = [];

  constructor(private readonly settings: Settings) {
    const { releaseCatalog, releaseRepo } = settings.options;
    if (releaseRepo && !repoPattern.test(releaseRepo)) throw new Error('PC_CLOUD_RELEASE_REPO must look like owner/repo');
    if (!releaseCatalog && !releaseRepo) return;
    const key = base64(settings.options.updateKey ?? '');
    if (key.length !== 32) throw new Error('PC_CLOUD_UPDATE_KEY must contain an Ed25519 public key');
    this.key = createPublicKey({
      format: 'der', type: 'spki',
      key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), key]),
    });
  }

  onModuleInit() {
    if (!this.settings.options.releaseRepo) return;
    void this.refresh();
    this.timer = setInterval(() => void this.refresh(), releasePollMs);
    this.timer.unref();
  }

  onModuleDestroy() {
    clearInterval(this.timer);
  }

  // refresh: đọc GitHub một lần; lỗi chỉ ghi log, giữ bản đã biết.
  async refresh(): Promise<void> {
    const repo = this.settings.options.releaseRepo;
    if (!repo) return;
    const fetcher = this.settings.options.releaseFetch ?? (globalThis.fetch as unknown as Fetch);
    try {
      const { published, errors } = await latestReleases(repo, fetcher, (c, v) => this.verified(c, v), this.published);
      for (const component of ['agent', 'client'] as Component[]) {
        const next = published[component];
        if (next && next.tag !== this.published[component]?.tag) this.logger.log(`bản phát hành mới: ${next.tag}`);
      }
      this.published = published;
      this.checkedAt = Date.now();
      this.error = '';
      this.skipped = errors;
      for (const error of errors) this.logger.warn(`bỏ qua bản phát hành ${error}`);
    } catch (error) {
      this.error = (error as Error).message;
      this.logger.warn(`không đọc được GitHub Releases: ${(error as Error).message}`);
    }
  }

  // download: link tải cho người dùng (bộ cài agent 1 chạm / MSI client) của bản mới nhất.
  download(component: Component): string | undefined {
    const published = this.published[component]?.download;
    if (component === 'agent') return published;
    try {
      return this.fromFile(component)?.url ?? published;
    } catch {
      return published;
    }
  }

  // status: cho trang quản trị, để biết link tải có đang theo bản mới nhất không mà không phải xem log.
  status(): SourceStatus {
    return {
      repo: this.settings.options.releaseRepo ?? '', checked_at: this.checkedAt, error: this.error, skipped: this.skipped,
      downloads: { client: this.downloadStatus('client'), agent: this.downloadStatus('agent') },
    };
  }

  private downloadStatus(component: Component): DownloadStatus {
    const url = this.download(component) ?? '';
    const published = this.published[component];
    if (url && url === published?.download) return { url, version: published.release.version, tag: published.tag, from: 'github' };
    // download() chỉ trả link khác GitHub khi file ghi đè đọc được.
    return url ? { url, version: this.fromFile(component)?.version ?? '', tag: '', from: 'file' } : { url, version: '', tag: '', from: '' };
  }

  lookup(component: Component): Release | undefined {
    return this.fromFile(component) ?? this.published[component]?.release;
  }

  private fromFile(component: Component): Release | undefined {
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
