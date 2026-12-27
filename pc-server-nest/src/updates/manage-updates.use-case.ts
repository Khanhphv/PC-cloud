import { Injectable } from '@nestjs/common';
import { Component, Release, ReleaseCatalog } from './release-catalog';
import { UpdatesSqlite } from './updates-sqlite';
import { compareRelease, releaseVersion, VersionPolicy } from './version-policy';

type Send = (type: string, data: object) => Promise<boolean>;

@Injectable()
export class ManageUpdates {
  constructor(
    private readonly store: UpdatesSqlite,
    private readonly catalog: ReleaseCatalog,
    private readonly policy: VersionPolicy,
  ) {}

  release(component: Component): Release & { minimum: string; catalog_error?: boolean } {
    const minimum = this.policy.minimum(component);
    const empty = { version: '', url: '', sha256: '', signature: '' };
    try {
      return { ...(this.catalog.lookup(component) ?? empty), minimum };
    } catch {
      return { ...empty, minimum, catalog_error: true };
    }
  }

  changePolicy(component: Component, minimum: string): string[] | undefined {
    let release;
    if (minimum) {
      try {
        release = this.catalog.lookup(component);
      } catch {
        return undefined;
      }
      if (!releaseVersion.test(minimum) || !release || compareRelease(release.version, minimum) < 0) return undefined;
    }
    const agents = minimum && component === 'agent'
      ? this.store.versions().filter((item) => compareRelease(String(item.version), minimum) < 0)
        .map((item) => String(item.agent_id))
      : [];
    this.store.policy(component, minimum, agents, component === 'agent' ? release : undefined);
    return agents;
  }

  queue(agent: string, immediate: boolean): number {
    const current = this.store.version(agent);
    if (current === undefined) return 404;
    let release;
    try {
      release = this.catalog.lookup('agent');
    } catch {
      return 409;
    }
    if (!release || compareRelease(release.version, current) <= 0) return 409;
    return this.store.queue(agent, release, immediate) ? 202 : 409;
  }

  async dispatch(agent: string, send: Send) {
    const job = this.store.job(agent);
    if (!job || !['queued', 'waiting', 'installing'].includes(job.status)) return;
    let release;
    try {
      release = this.catalog.verified('agent', JSON.parse(job.artifact));
    } catch {
      return;
    }
    await send('agent.update', { ...release, id: job.id, immediate: !!job.immediate });
  }

  async acknowledge(agent: string, version: string, send: Send) {
    const job = this.store.job(agent);
    if (job?.version === version && !['failed', 'cancelled'].includes(job.status)) {
      if (await send('agent.update-confirmed', { id: job.id, version })) this.store.installed(agent, job.id);
    }
    const minimum = this.policy.minimum('agent');
    if (minimum && compareRelease(version, minimum) < 0) {
      const release = this.release('agent');
      if (compareRelease(release.version, minimum) >= 0) {
        const { catalog_error: _error, minimum: _minimum, ...artifact } = release;
        this.store.required(agent, minimum, artifact);
      }
    }
    await this.dispatch(agent, send);
  }

  async report(agent: string, data: unknown, send: Send) {
    const { id, status, detail = '' } = (data ?? {}) as { id?: number; status?: string; detail?: string };
    if (!Number.isSafeInteger(id) || !status || !['waiting', 'installing', 'failed'].includes(status) ||
        typeof detail !== 'string') return;
    const message = new TextDecoder().decode(Buffer.from(detail).subarray(0, 1000), { stream: true });
    const changed = this.store.status(agent, id!, status, message);
    if (changed && status === 'installing') await send('agent.update-approved', { id });
  }

  list() { return this.store.list(); }

  apps() { return this.store.apps(); }

  source() { return this.catalog.status(); }

  // Hai thao tác quản trị dùng chung cho API token (script) và API web (SPA): đổi chính sách rồi đẩy
  // lệnh cho agent đang online; xếp lịch cập nhật 1 agent rồi đẩy ngay nếu nó online.
  // online(id): agent có đang kết nối không; send(id): gửi lệnh tới agent đó.
  async applyPolicy(component: Component, minimum: string, online: (id: string) => boolean, send: (id: string) => Send): Promise<boolean> {
    const agents = this.changePolicy(component, minimum);
    if (!agents) return false;
    await Promise.all(agents.filter(online).map((id) => this.dispatch(id, send(id))));
    return true;
  }

  async queueAndDispatch(agent: string, immediate: boolean, online: (id: string) => boolean, send: (id: string) => Send): Promise<number> {
    const status = this.queue(agent, immediate);
    if (status === 202 && online(agent)) await this.dispatch(agent, send(agent));
    return status;
  }
}
