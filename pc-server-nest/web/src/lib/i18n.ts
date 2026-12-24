// Đa ngôn ngữ cho web (Anh, Việt, Trung giản thể). Hàm thuần, test ở test/web-i18n.test.ts.
// Mỗi câu là một dòng [vi, en, zh] trong lib/text/*: thiếu một bản là tsc báo lỗi.
// Đừng gọi t() ở hằng số cấp module: ngôn ngữ đổi theo khu (khu quản trị luôn tiếng Việt), nên phải
// tra lúc render.
import { moneyText } from './text/money';
import { pcText } from './text/pcs';
import { siteText } from './text/site';
import { uiText } from './text/ui';

export type Lang = 'vi' | 'en' | 'zh';
export type Phrase = readonly [vi: string, en: string, zh: string];

export const languages: ReadonlyArray<{ value: Lang; label: string; tag: string }> = [
  { value: 'en', label: 'English', tag: 'en' },
  { value: 'vi', label: 'Tiếng Việt', tag: 'vi' },
  { value: 'zh', label: '简体中文', tag: 'zh-Hans' },
];

export const texts = { ...uiText, ...siteText, ...pcText, ...moneyText };
export type TextKey = keyof typeof texts;

// Chưa chọn thì hiện tiếng Anh (người dùng chốt 2026-12-24).
export const defaultLang: Lang = 'en';
export const langCookie = 'pc_lang';

const column: Record<Lang, 0 | 1 | 2> = { vi: 0, en: 1, zh: 2 };
let active: Lang = 'vi';

export function setLang(lang: Lang) {
  active = lang;
}

export function currentLang(): Lang {
  return active;
}

export function langTag(lang: Lang): string {
  return languages.find((item) => item.value === lang)!.tag;
}

// Câu gốc, còn nguyên {tham số}.
export function template(key: TextKey): string {
  const phrase: Phrase = texts[key];
  return phrase[column[active]];
}

export function t(key: TextKey, params: Record<string, string | number> = {}): string {
  return template(key).replace(/\{(\w+)\}/g, (whole, name: string) => name in params ? String(params[name]) : whole);
}

function parseLang(value: string | null | undefined): Lang | undefined {
  return languages.find((item) => item.value === value)?.value;
}

// ?lang= (link từ trang giới thiệu, khác host nên không chung cookie) thắng cookie. undefined: chưa chọn; đừng
// lưu hay gửi tiếp mặc định như một lựa chọn, nó sẽ đè ngôn ngữ người dùng đã chọn ở host kia.
export function pickLang(search: string, cookies: string): Lang | undefined {
  const saved = cookies.split(';').map((part) => part.trim()).find((part) => part.startsWith(langCookie + '='));
  return parseLang(new URLSearchParams(search).get('lang')) ?? parseLang(saved?.slice(langCookie.length + 1));
}

// Bỏ ?lang= sau khi đã nhớ. Phần còn lại giữ nguyên từng ký tự: returnPath (format.ts) kiểm rất chặt.
export function withoutLang(search: string): string {
  const rest = search.replace(/^\?/, '').split('&').filter((part) => part && !/^lang(=|$)/.test(part)).join('&');
  return rest && '?' + rest;
}

export function dashboardHref(choice: Lang | undefined): string {
  return choice ? '/app/?lang=' + choice : '/app/';
}

// Khu quản trị chỉ có tiếng Việt. Người khác lỡ mở link quản trị vẫn thấy ngôn ngữ của mình.
export function areaLang(path: string, chosen: Lang, admin: boolean): Lang {
  return admin && /^\/app\/admin(\/|$)/.test(path) ? 'vi' : chosen;
}
