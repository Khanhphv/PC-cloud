import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { createApp } from './app';
import { settingsFromEnv } from './settings-env';

async function main() {
  const settings = settingsFromEnv(process.env);
  const { databasePath } = settings;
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
