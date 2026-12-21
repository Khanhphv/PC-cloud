import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { createApp } from './app';
import { paymentsFromEnv } from './billing/payment-settings';
import { Settings } from './settings';

const defaultUpdateKey = 'qAfKPk6ev2GToN6kTMmeR1Won6D2545NIH/Kz0EqecI=';

async function main() {
  const databasePath = process.env.PC_SERVER_DB ?? 'data/pc-server-nest.db';
  const settings = new Settings(
    process.env.API_TOKEN ?? '',
    databasePath,
    process.env.PC_CLOUD_PROXY_SECRET,
    {
      loginServer: process.env.TS_LOGIN_SERVER,
      hostKey: process.env.TS_AUTHKEY,
      clientApiKey: process.env.HEADSCALE_CLIENT_API_KEY,
      clientUserId: process.env.HEADSCALE_CLIENT_USER_ID,
    },
    process.env.PC_CLOUD_AUTO_GRANT_HOSTS === '1',
    {
      timezone: Number(process.env.TZ_OFFSET ?? '7'),
      legacyPublic: process.env.PC_CLOUD_LEGACY_PUBLIC === '1',
      releaseCatalog: process.env.RELEASE_CATALOG,
      // Khóa công khai ký bản phát hành của repo (không bí mật); env đổi được khi xoay khóa.
      updateKey: process.env.PC_CLOUD_UPDATE_KEY || defaultUpdateKey,
      releaseRepo: process.env.PC_CLOUD_RELEASE_REPO ?? 'Khanhphv/PC-cloud',
      openSignup: process.env.PC_CLOUD_OPEN_SIGNUP === '1',
      payments: paymentsFromEnv(process.env),
      discord: {
        clientId: process.env.DISCORD_CLIENT_ID,
        secret: process.env.DISCORD_CLIENT_SECRET,
        webRedirect: process.env.DISCORD_WEB_REDIRECT_URI,
      },
    },
  );
  if (databasePath !== ':memory:') mkdirSync(dirname(databasePath), { recursive: true });

  const port = Number(process.env.PORT ?? '8081');
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid PORT');

  const app = await createApp(settings);
  app.enableShutdownHooks();
  try {
    await app.listen(port, process.env.HOST ?? '127.0.0.1');
  } catch (error) {
    await app.close();
    throw error;
  }
}

void main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : 'Server failed to start');
  process.exitCode = 1;
});
