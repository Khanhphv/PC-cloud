// Đọc bản phát hành mới nhất từ GitHub Releases (thêm 2026-12-18): quản trị chỉ cần đẩy tag
// pc-agent-vX.Y.Z / pc-client-vX.Y.Z, server tự thấy bản mới, không phải sửa RELEASE_CATALOG tay.
// Server KHÔNG tin GitHub: descriptor `<component>-release.json` phải có chữ ký Ed25519 hợp lệ
// (ReleaseCatalog.verified) và đúng phiên bản của tag, nếu không thì giữ bản đã biết.
import { Component, Release } from './release-catalog';
import { compareRelease } from './version-policy';

export interface PublishedRelease {
  tag: string;
  release: Release;
  // Link tải cho người dùng: bộ cài 1 chạm của agent, MSI của client.
  download?: string;
}

export type Published = Partial<Record<Component, PublishedRelease>>;
export type Fetch = (url: string, init?: { headers?: Record<string, string>; signal?: AbortSignal }) => Promise<{
  ok: boolean; status: number; text(): Promise<string>;
}>;

const tagPattern = /^pc-(agent|client)-v((?:0|[1-9][0-9]{0,5})\.(?:0|[1-9][0-9]{0,5})\.(?:0|[1-9][0-9]{0,5}))$/;
const downloadAsset: Record<Component, string> = { agent: 'PCCloudAgentSetup.cmd', client: 'pc-client-windows-x64.msi' };
export const repoPattern = /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/;

interface GitHubAsset { name?: unknown; browser_download_url?: unknown }
interface GitHubRelease { tag_name?: unknown; draft?: unknown; prerelease?: unknown; assets?: unknown }

// latestReleases: tag cao nhất của từng component, kèm descriptor đã kiểm chữ ký. previous giữ
// kết quả cũ: tag không đổi thì khỏi tải lại descriptor (GitHub giới hạn 60 request/giờ khi
// không có token).
export async function latestReleases(
  repo: string,
  fetch: Fetch,
  verify: (component: Component, value: unknown) => Release,
  previous: Published = {},
): Promise<{ published: Published; errors: string[] }> {
  const list = JSON.parse(await get(fetch, `https://api.github.com/repos/${repo}/releases?per_page=50`, 1 << 20)) as unknown;
  if (!Array.isArray(list)) throw new Error('GitHub trả danh sách release không hợp lệ');
  const best: Partial<Record<Component, { version: string; tag: string; assets: GitHubAsset[] }>> = {};
  for (const item of list as GitHubRelease[]) {
    if (!item || item.draft || item.prerelease || typeof item.tag_name !== 'string') continue;
    const match = tagPattern.exec(item.tag_name);
    if (!match) continue;
    const component = match[1] as Component;
    const current = best[component];
    if (current && compareRelease(match[2], current.version) <= 0) continue;
    best[component] = { version: match[2], tag: item.tag_name, assets: Array.isArray(item.assets) ? item.assets : [] };
  }
  const result: Published = {};
  const errors: string[] = [];
  for (const component of ['agent', 'client'] as Component[]) {
    const found = best[component];
    if (!found) {
      if (previous[component]) result[component] = previous[component];
      continue;
    }
    if (previous[component]?.tag === found.tag) {
      result[component] = previous[component];
      continue;
    }
    const asset = (name: string) => {
      const url = found.assets.find((item) => item?.name === name)?.browser_download_url;
      return typeof url === 'string' && safeDownload(url, repo) ? url : undefined;
    };
    const descriptor = asset(`${component}-release.json`);
    try {
      if (!descriptor) throw new Error('thiếu descriptor');
      const data = JSON.parse(await get(fetch, descriptor, 65536)) as Record<string, unknown>;
      const release = verify(component, data?.[component]);
      if (release.version !== found.version) throw new Error('descriptor khác phiên bản của tag');
      result[component] = { tag: found.tag, release, download: asset(downloadAsset[component]) };
    } catch (error) {
      // Bản mới lỗi (chưa upload xong, sai chữ ký...): giữ bản cũ, lần sau thử lại.
      if (previous[component]) result[component] = previous[component];
      errors.push(`${found.tag}: ${(error as Error).message}`);
    }
  }
  return { published: result, errors };
}

async function get(fetch: Fetch, url: string, limit: number): Promise<string> {
  const response = await fetch(url, {
    headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'pc-cloud-server' },
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) throw new Error(`${url} trả ${response.status}`);
  const text = await response.text();
  if (text.length > limit) throw new Error(`${url} quá lớn`);
  return text;
}

// Chỉ nhận link tải asset của đúng repo trên github.com.
function safeDownload(value: string, repo: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && url.hostname === 'github.com' && !url.username && !url.password &&
      url.pathname.toLowerCase().startsWith(`/${repo.toLowerCase()}/releases/download/`);
  } catch {
    return false;
  }
}
