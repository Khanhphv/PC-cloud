import { paymentsFromEnv } from './billing/payment-settings';
import { Settings } from './settings';

const defaultUpdateKey = 'qAfKPk6ev2GToN6kTMmeR1Won6D2545NIH/Kz0EqecI=';

// Đọc cấu hình từ biến môi trường; thiếu hoặc sai thì ném lỗi ghi rõ tên biến.
export function settingsFromEnv(env: NodeJS.ProcessEnv): Settings {
  return new Settings(
    env.API_TOKEN ?? '',
    env.PC_SERVER_DB ?? 'data/pc-server-nest.db',
    env.PC_CLOUD_PROXY_SECRET,
    {
      loginServer: env.TS_LOGIN_SERVER,
      hostKey: env.TS_AUTHKEY,
      clientApiKey: env.HEADSCALE_CLIENT_API_KEY,
      clientUserId: env.HEADSCALE_CLIENT_USER_ID,
    },
    env.PC_CLOUD_AUTO_GRANT_HOSTS === '1',
    {
      timezone: Number(env.TZ_OFFSET ?? '7'),
      legacyPublic: env.PC_CLOUD_LEGACY_PUBLIC === '1',
      releaseCatalog: env.RELEASE_CATALOG,
      // Khóa công khai ký bản phát hành của repo (không bí mật); env đổi được khi xoay khóa.
      updateKey: env.PC_CLOUD_UPDATE_KEY || defaultUpdateKey,
      releaseRepo: env.PC_CLOUD_RELEASE_REPO ?? 'Khanhphv/PC-cloud',
      openSignup: env.PC_CLOUD_OPEN_SIGNUP === '1',
      autoClean: env.PC_CLOUD_AUTO_CLEAN !== '0',
      tailnetSwitch: env.PC_CLOUD_TAILNET_SWITCH !== '0',
      maxPcsPerOwner: env.PC_CLOUD_MAX_PCS_PER_OWNER ? Number(env.PC_CLOUD_MAX_PCS_PER_OWNER) : undefined,
      payments: paymentsFromEnv(env),
      discord: {
        clientId: env.DISCORD_CLIENT_ID,
        secret: env.DISCORD_CLIENT_SECRET,
        webRedirect: env.DISCORD_WEB_REDIRECT_URI,
        botToken: env.DISCORD_BOT_TOKEN?.trim(),
        adminChannel: env.DISCORD_ADMIN_CHANNEL_ID?.trim(),
        guild: env.DISCORD_GUILD_ID?.trim(),
        invite: env.DISCORD_INVITE_URL?.trim(),
      },
    },
  );
}
