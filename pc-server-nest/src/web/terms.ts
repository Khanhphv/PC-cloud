import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Lang } from '../request-lang';

// Điều khoản sử dụng: web/public/terms.md (vite chép vào dist/web-app/terms.md) là bản gốc cho web (/terms)
// và app (GET /api/public/terms, app Qt tự render Markdown); terms.en.md, terms.zh.md là bản dịch.
// Đầu file có dòng "**Phiên bản:** X · **Áp dụng từ:** YYYY-MM-DD": app so `version` để bắt đồng ý lại.

export interface Terms {
  lang: Lang;
  version: string;
  effective: string;
  /** Markdown đã bỏ HTML comment (ghi chú cho người sửa file, Qt không ẩn được). */
  markdown: string;
}

const sources: Record<Lang, { file: string; header: RegExp }> = {
  vi: { file: 'terms.md', header: /\*\*Phiên bản:\*\*\s*([0-9][0-9A-Za-z.-]*)\s.*?\*\*Áp dụng từ:\*\*\s*(\d{4}-\d{2}-\d{2})/u },
  en: { file: 'terms.en.md', header: /\*\*Version:\*\*\s*([0-9][0-9A-Za-z.-]*)\s.*?\*\*Effective from:\*\*\s*(\d{4}-\d{2}-\d{2})/u },
  zh: { file: 'terms.zh.md', header: /\*\*版本：\*\*\s*([0-9][0-9A-Za-z.-]*)\s.*?\*\*生效日期：\*\*\s*(\d{4}-\d{2}-\d{2})/u },
};

// Đọc và parse. Thiếu file hoặc thiếu dòng phiên bản → undefined (route trả 503, server vẫn chạy).
function readTerms(root: string, lang: Lang): Terms | undefined {
  const file = join(root, sources[lang].file);
  if (!existsSync(file)) return undefined;
  const markdown = readFileSync(file, 'utf8').replace(/<!--[\s\S]*?-->\s*/gu, '').trim();
  const match = sources[lang].header.exec(markdown);
  if (!match) {
    console.warn(`terms: ${file} thiếu dòng phiên bản và ngày áp dụng, không dùng file này`);
    return undefined;
  }
  return { lang, version: match[1], effective: match[2], markdown };
}

// Bản dịch chỉ dùng khi cùng phiên bản và ngày áp dụng với bản gốc: người đọc bản dịch cũ sẽ đồng ý nhầm nội dung.
export function loadTerms(root: string, lang: Lang = 'vi'): Terms | undefined {
  const original = readTerms(root, 'vi');
  if (!original || lang === 'vi') return original;
  const translated = readTerms(root, lang);
  if (translated && translated.version === original.version && translated.effective === original.effective) return translated;
  console.warn(`terms: ${sources[lang].file} thiếu hoặc khác phiên bản với terms.md, phát bản tiếng Việt`);
  return original;
}

export const termsCSP = "default-src 'none'; style-src 'unsafe-inline'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'";

const style = `
:root{color-scheme:light}
body{margin:0;background:#f3f1ec;color:#16150f;font:16px/1.6 system-ui,"Segoe UI","Microsoft YaHei",sans-serif}
header{display:flex;align-items:center;justify-content:space-between;gap:16px;padding:16px 24px;border-bottom:1px solid #ddd8cc;background:#fff}
.brand{display:flex;align-items:center;gap:10px;font-weight:700;font-size:20px;color:inherit;text-decoration:none}
.mark{width:30px;height:30px;border-radius:6px;background:#ff5a1f;display:grid;place-items:center}
nav a{margin-left:18px;color:#16150f;font-weight:600;text-decoration:none}nav a:hover{text-decoration:underline}
main{box-sizing:border-box;width:min(820px,calc(100vw - 32px));margin:32px auto 64px;padding:32px 36px;background:#fff;border:1px solid #ddd8cc;border-radius:10px}
.langs{display:flex;gap:14px;margin-bottom:20px;font-size:13px}
h1{font-size:30px;line-height:1.2;margin:0 0 12px}h2{font-size:21px;margin:36px 0 10px;padding-top:12px;border-top:1px solid #eee9de}h3{font-size:17px;margin:22px 0 6px}
p,li{margin:0 0 10px}ul,ol{padding-left:24px}a{color:#9c2d04}hr{border:0;border-top:1px solid #ddd8cc;margin:28px 0}
table{width:100%;border-collapse:collapse;margin:12px 0 18px;font-size:14.5px}th,td{text-align:left;vertical-align:top;padding:8px 10px;border:1px solid #ddd8cc}th{background:#f3f1ec}
code{font:13px/1.4 ui-monospace,Consolas,monospace;background:#f3f1ec;padding:1px 5px;border-radius:4px}
@media (max-width:640px){main{padding:20px 16px}table{display:block;overflow-x:auto}td:first-child{min-width:140px}header{padding:12px 16px}nav a{margin-left:12px}}
`;

const brand = '<span class="mark"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="12" rx="1"/><path d="M7 20h10M9 16v4M15 16v4"/></svg></span>PC Cloud';

const chrome: Record<Lang, { tag: string; name: string; title: string; home: string; login: string }> = {
  en: { tag: 'en', name: 'English', title: 'Terms of Use', home: 'Home', login: 'Sign in' },
  vi: { tag: 'vi', name: 'Tiếng Việt', title: 'Điều khoản sử dụng', home: 'Trang chủ', login: 'Đăng nhập' },
  zh: { tag: 'zh-Hans', name: '简体中文', title: '使用条款', home: '首页', login: '登录' },
};

const switcher = (current: Lang) => (Object.keys(chrome) as Lang[]).map((lang) => lang === current ? `<b>${chrome[lang].name}</b>`
  : `<a href="?lang=${lang}" lang="${chrome[lang].tag}">${chrome[lang].name}</a>`).join('');

// Phiên bản đang áp dụng, gửi kèm danh sách PC để app chỉ tải lại điều khoản khi đổi. Đọc file một lần cho mỗi thư mục;
// chưa có file thì lần sau thử lại (build web có thể xong muộn).
const versions = new Map<string, string | undefined>();

export function termsVersion(root: string): string | undefined {
  if (!versions.has(root) && existsSync(join(root, sources.vi.file))) versions.set(root, readTerms(root, 'vi')?.version);
  return versions.get(root);
}

// Trang HTML tĩnh cùng kiểu với connect-page.ts. Nội dung là file của mình nên không cần sanitizer.
// `marked` chỉ phát hành ESM, còn server build CommonJS: nạp bằng import() động (Node16 giữ nguyên import()).
// choice: ngôn ngữ người đọc đã chọn; link Đăng nhập mang theo vì web quản lý ở host khác, không chung cookie.
export async function renderTermsPage(terms: Terms, choice?: Lang): Promise<string> {
  const { marked } = await import('marked');
  const body = marked.parse(terms.markdown, { async: false, gfm: true }) as string;
  const text = chrome[terms.lang];
  return `<!doctype html><html lang="${text.tag}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${text.title} · PC Cloud</title><style>${style}</style></head><body>
<header><a class="brand" href="/">${brand}</a><nav><a href="/">${text.home}</a><a href="/app/${choice ? '?lang=' + choice : ''}">${text.login}</a></nav></header>
<main><div class="langs">${switcher(terms.lang)}</div>${body}</main></body></html>`;
}

// Đọc và render một lần cho mỗi thư mục web và ngôn ngữ (file không đổi khi server đang chạy; test đổi PC_CLOUD_WEB_DIR).
const cache = new Map<string, Promise<{ terms?: Terms; page?: string }>>();

export function termsFor(root: string, lang: Lang, choice?: Lang): Promise<{ terms?: Terms; page?: string }> {
  const key = `${lang}:${choice ?? ''}:${root}`;
  let entry = cache.get(key);
  if (!entry) {
    const terms = loadTerms(root, lang);
    if (!terms) return Promise.resolve({}); // thiếu file thì không cache, lần sau thử lại (build web có thể xong muộn)
    entry = renderTermsPage(terms, choice).then((page) => ({ terms, page }));
    cache.set(key, entry);
    entry.catch(() => cache.delete(key));
  }
  return entry;
}
