import { Injectable } from '@nestjs/common';
import { Settings } from '../settings';
import type { HeadscaleKeys } from './issue-headscale-key.use-case';

const MAX_RESPONSE_BYTES = 16 * 1024;

async function boundedJSON(response: Response) {
  if (!response.body) throw new Error('Missing Headscale response');
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > MAX_RESPONSE_BYTES) throw new Error('Headscale response too large');
      chunks.push(value);
    }
  } finally {
    await reader.cancel();
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

@Injectable()
export class HeadscaleHttp implements HeadscaleKeys {
  constructor(private readonly settings: Settings) {}

  get available(): boolean {
    return !!this.settings.headscale.clientApiKey;
  }

  async issue() {
    const { loginServer, clientApiKey, clientUserId } = this.settings.headscale;
    if (!loginServer || !clientApiKey || !clientUserId) throw new Error('Headscale unavailable');
    const response = await fetch(loginServer + '/api/v1/preauthkey', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + clientApiKey, 'Content-Type': 'application/json' },
      redirect: 'error',
      signal: AbortSignal.timeout(4000),
      body: JSON.stringify({
        user: clientUserId, reusable: false,
        expiration: new Date(Date.now() + 5 * 60_000).toISOString(),
      }),
    });
    if (response.status !== 200) {
      await response.body?.cancel();
      throw new Error('Headscale rejected the request');
    }

    const result = (await boundedJSON(response))?.preAuthKey;
    if (typeof result?.key !== 'string' || !result.key || Buffer.byteLength(result.key) > 1024 ||
        (result.reusable !== undefined && result.reusable !== false)) {
      throw new Error('Invalid Headscale key');
    }
    return { login_server: loginServer, auth_key: result.key };
  }
}
