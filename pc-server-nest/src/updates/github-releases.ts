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
const releasesPerPage = 100;
const releasePages = 5;
// Số tag thử tối đa mỗi component khi tag mới hơn lỗi.
const maxCandidates = 3;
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
  // CI tạo prerelease main-build-* mỗi lần push lên main nên tag pc-* có thể nằm sau trang đầu:
  // đọc thêm trang tới khi thấy đủ 2 component (tối đa releasePages trang).
  const list: GitHubRelease[] = [];
  for (let page = 1; page <= releasePages; page++) {
    const items = JSON.parse(await get(fetch,
      `https://api.github.com/repos/${repo}/releases?per_page=${releasesPerPage}&page=${page}`, 4 << 20)) as unknown;
    if (!Array.isArray(items)) throw new Error('GitHub trả danh sách release không hợp lệ');
    list.push(...(items as GitHubRelease[]));
    const tags = new Set(list.map((item) => (typeof item?.tag_name === 'string' && !item.draft && !item.prerelease
      ? tagPattern.exec(item.tag_name)?.[1] : undefined)));
    if (items.length < releasesPerPage || (tags.has('agent') && tags.has('client'))) break;
  }
  // Mỗi component: các tag theo phiên bản giảm dần. Tag mới nhất lỗi (chưa upload xong, sai chữ
  // ký...) thì lùi về tag kế tiếp, kể cả khi server vừa khởi động lại (chưa có bản đã biết).
  const candidates: Record<Component, { version: string; tag: string; assets: GitHubAsset[] }[]> = { agent: [], client: [] };
  for (const item of list) {
    if (!item || item.draft || item.prerelease || typeof item.tag_name !== 'string') continue;
    const match = tagPattern.exec(item.tag_name);
    if (!match) continue;
    candidates[match[1] as Component].push({
      version: match[2], tag: item.tag_name, assets: Array.isArray(item.assets) ? item.assets : [],
    });
  }
  const result: Published = {};
  const errors: string[] = [];
  for (const component of ['agent', 'client'] as Component[]) {
    const ordered = candidates[component].sort((a, b) => compareRelease(b.version, a.version)).slice(0, maxCandidates);
    for (const found of ordered) {
      if (previous[component]?.tag === found.tag) {
        result[component] = previous[component];
        break;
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
        break;
      } catch (error) {
        errors.push(`${found.tag}: ${(error as Error).message}`);
      }
    }
    // Không tag nào dùng được (GitHub lỗi/chưa có bản): giữ bản đã biết.
    if (!result[component] && previous[component]) result[component] = previous[component];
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
