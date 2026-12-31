import { PaymentSettings, validatePayments } from './billing/payment-settings';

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
  // Bot nhắn chủ máy khi PC cần xử lý, và kênh nhận tin khi không nhắn riêng được. Bỏ trống = không nhắn.
  botToken?: string;
  adminChannel?: string;
  // Server Discord chủ máy phải ở trong mới kích hoạt được PC, và link mời. Bỏ trống = không bắt buộc.
  guild?: string;
  invite?: string;
  // Chỉ test đổi để trỏ tới Discord giả lập.
  apiBase?: string;
}

export interface ServerOptions {
  timezone?: number;
  legacyPublic?: boolean;
  releaseCatalog?: string;
  updateKey?: string;
  // "owner/repo" để tự đọc GitHub Releases (rỗng = tắt). Chỉ test đổi releaseFetch.
  releaseRepo?: string;
  releaseFetch?: import('./updates/github-releases').Fetch;
  discord?: DiscordSettings;
  // Ai đăng nhập Discord cũng thành người thuê và có 1 lượt thử tự động (PC_CLOUD_OPEN_SIGNUP=1).
  openSignup?: boolean;
  // Số PC tối đa mỗi tài khoản Discord được kích hoạt (PC_CLOUD_MAX_PCS_PER_OWNER, mặc định 20):
  // ai có Discord cũng kích hoạt được PC, nên không để một người lập vô số agent ghi đầy ổ đĩa.
  maxPcsPerOwner?: number;
  // Cho agent tự dọn desktop sau phiên. PC_CLOUD_AUTO_CLEAN=0 tắt mọi PC, dùng khi phát hiện dọn nhầm.
  autoClean?: boolean;
  // Cho agent chuyển Tailscale của PC đang cho thuê sang mạng PC Cloud. PC_CLOUD_TAILNET_SWITCH=0 để tắt.
  tailnetSwitch?: boolean;
  // Ví + thuê trả tiền (PC_CLOUD_PAYMENTS=1). Bỏ trống = tắt.
  payments?: PaymentSettings;
}

export const discordIdPattern = /^[1-9][0-9]{0,19}$/;

export class Settings {
  readonly headscale: HeadscaleSettings;

  constructor(
    readonly apiToken: string,
    readonly databasePath: string,
    readonly proxySecret = '',
    headscale: HeadscaleSettings = {},
    readonly autoGrantHosts = false,
    readonly options: ServerOptions = {},
  ) {
    // Agent dùng token riêng từng máy (src/hosts/agent-tokens.ts), không còn AGENT_TOKEN.
    if (!apiToken) {
      throw new Error('API_TOKEN is required');
    }
    if (options.timezone !== undefined &&
        (!Number.isInteger(options.timezone) || options.timezone < -23 || options.timezone > 23)) {
      throw new Error('TZ_OFFSET must be an integer between -23 and 23');
    }
    if (options.maxPcsPerOwner !== undefined && (!Number.isInteger(options.maxPcsPerOwner) || options.maxPcsPerOwner < 1)) {
      throw new Error('PC_CLOUD_MAX_PCS_PER_OWNER must be a positive integer');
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
    if (options.payments) validatePayments(options.payments);
    const redirect = options.discord?.webRedirect;
    if (redirect && !webRedirect(redirect)) {
      throw new Error('DISCORD_WEB_REDIRECT_URI must be an HTTPS URL ending in /pilot/callback');
    }
    const { botToken, adminChannel, guild, invite } = options.discord ?? {};
    if (botToken && /\s/.test(botToken)) throw new Error('DISCORD_BOT_TOKEN must not contain spaces');
    if (adminChannel && (!botToken || !discordIdPattern.test(adminChannel))) {
      throw new Error('DISCORD_ADMIN_CHANNEL_ID must be a channel ID and needs DISCORD_BOT_TOKEN');
    }
    if (guild && (!botToken || !discordIdPattern.test(guild) || !/^https:\/\/(discord\.gg|discord\.com\/invite)\/[A-Za-z0-9-]+$/.test(invite ?? ''))) {
      throw new Error('DISCORD_GUILD_ID must be a server ID and needs DISCORD_BOT_TOKEN and DISCORD_INVITE_URL (https://discord.gg/...)');
    }
  }

  get discord(): DiscordSettings {
    return this.options.discord ?? {};
  }

  get openSignup(): boolean {
    return this.options.openSignup === true;
  }

  get autoClean(): boolean {
    return this.options.autoClean !== false;
  }

  get tailnetSwitch(): boolean {
    return this.options.tailnetSwitch !== false;
  }

  get maxPcsPerOwner(): number {
    return this.options.maxPcsPerOwner ?? 20;
  }

  get payments(): PaymentSettings | undefined {
    return this.options.payments;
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
