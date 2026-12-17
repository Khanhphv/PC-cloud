import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { createApp } from './app';
import { PilotAccounts } from './pilot/pilot-accounts';
import { Settings } from './settings';

async function main() {
  const databasePath = process.env.PC_SERVER_DB ?? 'data/pc-server-nest.db';
  const settings = new Settings(
    process.env.AGENT_TOKEN ?? '',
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
      updateKey: process.env.PC_CLOUD_UPDATE_KEY,
      discord: {
        clientId: process.env.DISCORD_CLIENT_ID,
        secret: process.env.DISCORD_CLIENT_SECRET,
        webRedirect: process.env.DISCORD_WEB_REDIRECT_URI,
      },
      adminDiscordIds: (process.env.PC_CLOUD_ADMIN_DISCORD_ID ?? '').split(',').map((id) => id.trim()).filter(Boolean),
    },
  );
  if (databasePath !== ':memory:') mkdirSync(dirname(databasePath), { recursive: true });

  const port = Number(process.env.PORT ?? '8081');
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid PORT');

  const app = await createApp(settings);
  app.enableShutdownHooks();
  if (!app.get(PilotAccounts).adminCount()) {
    console.warn('Chưa có quản trị nào (PC_CLOUD_ADMIN_DISCORD_ID trống): không ai vào được /app/admin (mời, cấp lượt, thu hồi pilot).');
  }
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
