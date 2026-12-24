import type { AdminTab } from '../lib/format';
import { FinancePage } from './AdminFinance';
import { FleetPage } from './AdminFleet';
import { GrantsPage } from './AdminGrants';
import { OverviewPage } from './AdminOverview';
import { SessionsPage } from './AdminSessions';
import { CrashesPage } from './AdminCrashes';
import { DeviceLogsPage } from './AdminDeviceLogs';
import { LogsPage } from './AdminLogs';
import { UpdatesPage } from './AdminUpdates';
import { UsersPage } from './AdminUsers';

export function AdminPage({ tab, local }: { tab: AdminTab; local: boolean }) {
  if (tab === 'overview') return <OverviewPage />;
  if (tab === 'sessions') return <SessionsPage />;
  if (tab === 'finance') return <FinancePage />;
  if (tab === 'grants') return <GrantsPage />;
  if (tab === 'users') return <UsersPage local={local} />;
  if (tab === 'logs') return <LogsPage />;
  if (tab === 'device-logs') return <DeviceLogsPage />;
  if (tab === 'crashes') return <CrashesPage />;
  if (tab === 'updates') return <UpdatesPage />;
  return <FleetPage />;
}
