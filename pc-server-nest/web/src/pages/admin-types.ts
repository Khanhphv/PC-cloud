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
  // Mốc từ timeline (0/'' khi không còn sự kiện). ended_by: cancel | end | stop | revoke | expired | lost.
  reserved_at: number; frame_at: number; ended_by: string;
}
export interface AttemptEvent { source: string; kind: string; detail: string; at_ms: number }
