// Kiểu dữ liệu API /api/web/admin/* dùng chung giữa các tab Quản trị.
import type { Pc } from '../lib/pcs';

export interface Users {
  renters: Array<{ discord_id: string; renter: string; grants: number; client_login_expires: number | null }>;
  owners: Array<{ discord_id: string; pcs: number }>;
  legacy: string[];
  admins: Array<{ discord_id: string; added_by: string; created: number }>;
  // Đăng ký tự do (PC_CLOUD_OPEN_SIGNUP): ai đăng nhập Discord cũng thành người thuê.
  open_signup: boolean;
}
export interface Agent { agent_id: string; hostname: string; version: string; host_stage: string; connect_mode: string; last_seen: number; online: boolean; pilot: boolean }
export interface Fleet { pcs: Pc[]; agents: Agent[] }
export interface Grant { discord_id: string; agent: string; name: string; minutes: number; attempt: string | null; deadline: number; wait_until: number; phase: string }
export interface Session {
  attempt: string; agent: string; name: string; discord_id: string; minutes: number; wait_until: number; deadline: number; phase: string; until_ms: number;
  // Mốc từ timeline (0/'' khi không còn sự kiện). ended_by: cancel | end | stop | revoke | expired | lost | refused.
  reserved_at: number; frame_at: number; ended_by: string;
}
export interface AttemptEvent { source: string; kind: string; detail: string; at_ms: number }

// ---- Công cụ server (/api/web/admin/logs/*, /api/web/admin/updates) ----
export type LogLevel = 'log' | 'warn' | 'error';
export interface ServerLogEntry { seq: number; at_ms: number; level: LogLevel; text: string }
export interface LogSource { source: 'agent' | 'client'; device_id: string; name: string; lines: number; last_seen: number; online: boolean }
export interface DeviceLogLine { id: number; at: number; line: string }
export interface CrashGroup {
  id: number; source: 'agent' | 'client'; title: string; reports: number; devices: number; versions: string[]; first_at: number; last_at: number;
}
export interface CrashReport { id: number; device_id: string; name: string; version: string; at: number; detail: string }
export interface CrashPage { source: 'agent' | 'client'; title: string; items: CrashReport[]; next: number | null }
export interface ReleaseInfo { version: string; minimum: string; catalog_error?: boolean }
export interface UpdateHost { id: string; hostname: string; version: string; can_update: boolean; online: boolean; target: string; status: string; detail: string }
// version null: chưa mở lại app từ khi server ghi phiên bản; '': app không gửi.
export interface AppDevice { id: string; name: string; version: string | null; last_seen: number }
export interface DownloadInfo { url: string; version: string; tag: string; from: 'github' | 'file' | '' }
export interface ReleaseSource { repo: string; checked_at: number; error: string; skipped: string[]; downloads: Record<'client' | 'agent', DownloadInfo> }
export interface UpdateStatus {
  client: ReleaseInfo; agent: ReleaseInfo; hosts: UpdateHost[];
  // items: mới dùng nhất trước, có trần; more: còn máy không trả về.
  apps: { items: AppDevice[]; more: boolean }; source: ReleaseSource;
}
