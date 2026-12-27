// Phiên bản phát hành dạng a.b.c (cùng quy tắc với src/updates/version-policy.ts ở server).
const pattern = /^(0|[1-9][0-9]{0,5})\.(0|[1-9][0-9]{0,5})\.(0|[1-9][0-9]{0,5})$/;

export function validVersion(value: string): boolean {
  return pattern.test(value);
}

// So sánh theo từng số; chuỗi không đúng dạng (rỗng, 'dev'...) coi là thấp nhất.
export function compareVersions(left: string, right: string): number {
  const parse = (value: string) => (pattern.test(value) ? value.split('.').map(Number) : [-1, -1, -1]);
  const a = parse(left);
  const b = parse(right);
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
  return 0;
}

// failed: agent cập nhật lỗi; below: dưới bản tối thiểu; unknown: chưa biết bản đang chạy hoặc bản mới nhất.
export type VersionGroup = 'latest' | 'outdated' | 'below' | 'failed' | 'unknown';

// version null: server chưa ghi nhận phiên bản. job: trạng thái cập nhật của agent.
export function versionGroup(version: string | null, release: { version: string; minimum: string }, job = ''): VersionGroup {
  if (version === null) return 'unknown';
  // Đã ở bản mới nhất (vd cài tay) thì lần cập nhật lỗi trước đó không còn phải xử lý.
  if (validVersion(version) && release.version && compareVersions(version, release.version) >= 0) return 'latest';
  if (job === 'failed') return 'failed';
  if (release.minimum && compareVersions(version, release.minimum) < 0) return 'below';
  return validVersion(version) && release.version ? 'outdated' : 'unknown';
}

export function countVersions(items: ReadonlyArray<{ group: VersionGroup }>): Record<VersionGroup | 'all', number> {
  const counts = { all: 0, latest: 0, outdated: 0, below: 0, failed: 0, unknown: 0 };
  for (const { group } of items) { counts[group]++; counts.all++; }
  return counts;
}

// Vấn đề của link tải trên web; undefined là đang trỏ đúng bản mới nhất. Server đọc GitHub 10 phút/lần.
// fileError: file RELEASE_CATALOG trên server hỏng.
export function sourceProblem(source: {
  repo: string; checked_at: number; error: string; skipped: string[]; downloads: Record<'client' | 'agent', { url: string }>;
}, now: number, fileError = false): string | undefined {
  const missing = [source.downloads.client.url ? '' : 'app', source.downloads.agent.url ? '' : 'agent'].filter(Boolean);
  if (missing.length) return `Người dùng chưa tải được ${missing.join(' và ')} từ web.`;
  if (fileError) return 'File RELEASE_CATALOG trên server bị lỗi: chưa biết bản mới nhất, link tải tạm theo GitHub.';
  if (source.skipped.length) return 'Có bản mới hơn nhưng bị bỏ qua, link tải vẫn ở bản cũ.';
  if (source.error) return 'Lần đọc GitHub gần nhất bị lỗi, link tải có thể chưa theo bản mới nhất.';
  if (source.repo && now - source.checked_at > 30 * 60_000) return 'Đã hơn 30 phút chưa đọc được GitHub, link tải có thể chưa theo bản mới nhất.';
  return undefined;
}
