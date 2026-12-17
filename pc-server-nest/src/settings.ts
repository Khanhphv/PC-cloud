export interface HeadscaleSettings {
  loginServer?: string;
  hostKey?: string;
  clientApiKey?: string;
  clientUserId?: string;
}

export interface DiscordSettings {
  clientId?: string;
  secret?: string;
  // URL callback của web, bắt buộc https và path /pilot/callback (giống server Go).
  webRedirect?: string;
  // Chỉ test đổi để trỏ tới Discord giả lập.
  apiBase?: string;
}

export interface ServerOptions {
  timezone?: number;
  legacyPublic?: boolean;
  releaseCatalog?: string;
  updateKey?: string;
  discord?: DiscordSettings;
  // Discord user ID có quyền quản trị web (PC_CLOUD_ADMIN_DISCORD_ID, phân cách bằng dấu phẩy).
  adminDiscordIds?: string[];
}

export const discordIdPattern = /^[1-9][0-9]{0,19}$/;

export class Settings {
  readonly headscale: HeadscaleSettings;

  constructor(
    readonly agentToken: string,
    readonly apiToken: string,
    readonly databasePath: string,
    readonly proxySecret = '',
    headscale: HeadscaleSettings = {},
    readonly autoGrantHosts = false,
    readonly options: ServerOptions = {},
  ) {
    if (!agentToken || !apiToken) {
      throw new Error('AGENT_TOKEN and API_TOKEN are required');
    }
    if (options.timezone !== undefined &&
        (!Number.isInteger(options.timezone) || options.timezone < -23 || options.timezone > 23)) {
      throw new Error('TZ_OFFSET must be an integer between -23 and 23');
    }
    const { loginServer, clientApiKey, clientUserId } = headscale;
    if (loginServer && !httpsOrigin(loginServer)) {
      throw new Error('TS_LOGIN_SERVER must be an HTTPS origin');
    }
    if (clientApiKey || clientUserId) {
      if (!loginServer || !clientApiKey || !clientUserId ||
          !/^[1-9][0-9]{0,19}$/.test(clientUserId) || BigInt(clientUserId) > 2n ** 64n - 1n) {
        throw new Error('Headscale client enrollment requires an API key, user ID and HTTPS login server');
      }
    }
    this.headscale = { ...headscale, loginServer: loginServer && new URL(loginServer).origin };
    for (const id of options.adminDiscordIds ?? []) {
      if (!discordIdPattern.test(id)) throw new Error('PC_CLOUD_ADMIN_DISCORD_ID must list Discord user IDs');
    }
    const redirect = options.discord?.webRedirect;
    if (redirect && !webRedirect(redirect)) {
      throw new Error('DISCORD_WEB_REDIRECT_URI must be an HTTPS URL ending in /pilot/callback');
    }
  }

  get discord(): DiscordSettings {
    return this.options.discord ?? {};
  }

  // ID quản trị cấu hình (admin mặc định). Vai trò admin thật đọc từ bảng pilot_admins.
  isAdmin(discordId: string): boolean {
    return !!discordId && (this.options.adminDiscordIds ?? []).includes(discordId);
  }
}

function webRedirect(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !!url.host && url.pathname === '/pilot/callback' && !url.username && !url.password;
  } catch {
    return false;
  }
}

function httpsOrigin(value: string): boolean {
  try {
    const url = new URL(value);
    return /^https:\/\/[^/\\?#]+\/?$/.test(value) && url.protocol === 'https:' &&
      !url.username && !url.password && url.pathname === '/';
  } catch {
    return false;
  }
}
