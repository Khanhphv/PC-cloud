import { Injectable } from '@nestjs/common';
import { Database } from '../database';

export const releaseVersion = /^(0|[1-9][0-9]{0,5})\.(0|[1-9][0-9]{0,5})\.(0|[1-9][0-9]{0,5})$/;

export function compareRelease(left: string, right: string): number {
  if (left === right) return 0;
  if (!releaseVersion.test(left)) return -1;
  if (!releaseVersion.test(right)) return 1;
  const minimum = right.split('.').map(Number);
  return left.split('.').map((value, i) => Number(value) - minimum[i]).find((value) => value !== 0) ?? 0;
}

@Injectable()
export class VersionPolicy {
  constructor(private readonly db: Database) {}

  minimum(component: 'agent' | 'client'): string {
    return String(this.db.connection.prepare('SELECT minimum FROM update_policy WHERE component=?')
      .get(component)?.minimum ?? '');
  }

  check(clientVersion = '', agentId?: string) {
    const minimum = this.minimum('client');
    if (minimum && compareRelease(clientVersion, minimum) < 0) {
      return { status: 426, body: { error: 'client_update_required', minimum } };
    }
    if (agentId) {
      const row = this.db.connection.prepare(`
        SELECT coalesce(a.version,'') AS version, u.status
        FROM agents a LEFT JOIN agent_updates u USING(agent_id) WHERE a.agent_id=?
      `).get(agentId);
      if (row?.status === 'installing') return { status: 503, body: { error: 'agent_updating' } };
      const agentMinimum = this.minimum('agent');
      if (row && agentMinimum && compareRelease(String(row.version), agentMinimum) < 0) {
        return { status: 503, body: { error: 'agent_update_required', minimum: agentMinimum } };
      }
    }
  }
}
