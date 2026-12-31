import 'reflect-metadata';
import {
  Controller, DynamicModule, Get, Module, Req,
} from '@nestjs/common';
import type { IncomingMessage } from 'node:http';
import { NestFactory } from '@nestjs/core';
import { AgentSocket } from './agent-socket';
import { AgentEnrollController } from './hosts/agent-enroll.controller';
import { MetricsRetention } from './metrics-retention';
import { AgentTokens } from './hosts/agent-tokens';
import { Ledger } from './billing/ledger';
import { BankTransactions } from './billing/bank-transactions';
import { PaymentsController } from './billing/payments.controller';
import { FeeRates } from './billing/fee-rates';
import { FinanceAdmin } from './billing/finance-admin';
import { FinanceQueries } from './billing/finance-queries';
import { RentalWatch } from './billing/rental-watch';
import { Rentals } from './billing/rentals';
import { SepayReconcile } from './billing/sepay-reconcile';
import { TopupQr } from './billing/topup-qr';
import { Wallet } from './billing/wallet';
import { Database } from './database';
import { ClientApiController } from './hosts/client-api.controller';
import { ListClientHosts } from './hosts/host-directory.use-case';
import { PairHost } from './hosts/pair-host.use-case';
import { HealthController } from './health.controller';
import { ManageUpdates } from './updates/manage-updates.use-case';
import { ReleaseCatalog } from './updates/release-catalog';
import { DownloadsController } from './updates/downloads.controller';
import { UpdatesSqlite } from './updates/updates-sqlite';
import { UpdatesController } from './updates/updates.controller';
import { VersionPolicy } from './updates/version-policy';
import { EnrollClientDevice } from './hosts/client-device.use-case';
import { HeadscaleHttp } from './hosts/headscale-http';
import { HostsController } from './hosts/hosts-controller';
import { HostsSqlite } from './hosts/hosts-sqlite';
import { IssueHeadscaleKey } from './hosts/issue-headscale-key.use-case';
import { probeSunshine } from './hosts/sunshine-tcp';
import { UpdateHostStatus } from './hosts/update-host-status.use-case';
import { requireApiToken } from './request-security';
import { DocsController } from './docs/docs.controller';
import { AdminController } from './operations/admin.controller';
import { ToolsApiController } from './web/tools-api.controller';
import { AdminSqlite } from './operations/admin-sqlite';
import { CrashController } from './operations/crash.controller';
import { CrashReports } from './operations/crash-reports';
import { RecentLogs } from './operations/recent-logs';
import { AgentQueries } from './operations/agent-queries';
import { OperationsController } from './operations/operations.controller';
import { Settings } from './settings';
import { Telemetry } from './telemetry';
import { AttemptEvents } from './pilot/attempt-events';
import { DiscordBot } from './pilot/discord-bot';
import { DiscordGuild } from './pilot/discord-guild';
import { DiscordOAuth } from './pilot/discord-oauth';
import { OwnerAlerts } from './pilot/owner-alerts';
import { OwnerContact } from './pilot/owner-contact';
import { PilotAccounts } from './pilot/pilot-accounts';
import { PilotClientController } from './pilot/pilot-client.controller';
import { PilotHosts } from './pilot/pilot-hosts';
import { PilotLeases } from './pilot/pilot-leases';
import { PilotSessions } from './pilot/pilot-sessions';
import { TailnetSwitch } from './pilot/tailnet-switch';
import { TrialWatch } from './pilot/trial-watch';
import { SpaController } from './web/spa.controller';
import { TermsController } from './web/terms.controller';
import { BillingApiController } from './web/billing-api.controller';
import { WebApiController } from './web/web-api.controller';
import { AdminAccounts } from './web/admin-accounts';
import { AdminLoginController } from './web/admin-login.controller';
import { WebAuth } from './web/web-auth';
import { WebLoginController } from './web/web-login.controller';

@Controller('api/agents')
class AgentsController {
  constructor(
    private readonly settings: Settings,
    private readonly telemetry: Telemetry,
    private readonly sockets: AgentSocket,
  ) {}

  @Get()
  list(@Req() request: IncomingMessage) {
    requireApiToken(request, this.settings);
    return this.telemetry.listAgents().map((agent) => ({
      ...agent,
      online: this.sockets.isOnline(agent.agent_id),
    }));
  }
}

@Module({
  controllers: [
    AgentsController, HostsController, ClientApiController, UpdatesController, OperationsController, AdminController,
    PilotClientController, AgentEnrollController, WebLoginController, AdminLoginController, WebApiController, ToolsApiController, SpaController,
    DownloadsController, PaymentsController, BillingApiController, TermsController, CrashController, HealthController,
    DocsController,
  ],
  providers: [
    Database, Telemetry, AgentSocket, HostsSqlite, HeadscaleHttp, VersionPolicy, ManageUpdates, ReleaseCatalog, UpdatesSqlite, AgentQueries, AdminSqlite,
    AttemptEvents, AgentTokens, PilotAccounts, PilotHosts, PilotLeases, PilotSessions, TrialWatch, DiscordOAuth, AdminAccounts, WebAuth,
    DiscordBot, DiscordGuild, OwnerContact, TailnetSwitch, OwnerAlerts,
    Ledger, Wallet, BankTransactions, SepayReconcile, TopupQr, FeeRates, Rentals, RentalWatch, FinanceAdmin, FinanceQueries, MetricsRetention, CrashReports,
    {
      provide: ListClientHosts,
      inject: [HostsSqlite, AgentSocket],
      useFactory: (hosts: HostsSqlite, sockets: AgentSocket) => new ListClientHosts(hosts, (id) => sockets.live(id)),
    },
    {
      provide: PairHost,
      inject: [HostsSqlite, AgentSocket],
      useFactory: (hosts: HostsSqlite, sockets: AgentSocket) => new PairHost(hosts, sockets),
    },
    {
      provide: UpdateHostStatus,
      inject: [HostsSqlite, Settings],
      useFactory: (store: HostsSqlite, settings: Settings) => new UpdateHostStatus(store, probeSunshine, settings.headscale.loginServer),
    },
    {
      provide: EnrollClientDevice,
      inject: [HostsSqlite],
      useFactory: (store: HostsSqlite) => new EnrollClientDevice(store),
    },
    {
      provide: IssueHeadscaleKey,
      inject: [HostsSqlite, HeadscaleHttp],
      useFactory: (store: HostsSqlite, headscale: HeadscaleHttp) => new IssueHeadscaleKey(store, headscale),
    },
  ],
})
class AppModule {
  static withSettings(settings: Settings, logs: RecentLogs): DynamicModule {
    return { module: AppModule, providers: [
      { provide: Settings, useValue: settings }, { provide: RecentLogs, useValue: logs },
    ] };
  }
}

export async function createApp(settings: Settings, logger: false | undefined = undefined) {
  const logs = new RecentLogs();
  const app = await NestFactory.create(AppModule.withSettings(settings, logs), {
    logger: logger === false ? false : logs, abortOnError: false, rawBody: true,
  });
  app.get(AgentSocket).attach(app.getHttpServer());
  return app;
}
