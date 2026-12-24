// Phần đa ngôn ngữ cần trình duyệt và React; hàm thuần ở lib/i18n.ts.
import { NativeSelect } from '@mantine/core';
import { Fragment, ReactNode } from 'react';
import { Lang, langCookie, languages, pickLang, setLang, t, template, TextKey, withoutLang } from './lib/i18n';

function remember(lang: Lang) {
  document.cookie = `${langCookie}=${lang}; Path=/; Max-Age=31536000; SameSite=Lax${location.protocol === 'https:' ? '; Secure' : ''}`;
}

let chosen: Lang = 'en';

// Gọi một lần trước khi render. Cookie luôn được ghi để server đọc cùng lựa chọn với web.
export function initLang() {
  chosen = pickLang(location.search, document.cookie);
  remember(chosen);
  const search = withoutLang(location.search);
  if (search !== location.search) history.replaceState(null, '', location.pathname + search + location.hash);
  setLang(chosen);
}

export function chosenLang(): Lang {
  return chosen;
}

// Đổi ngôn ngữ thì tải lại trang: mọi chữ đang hiện (kể cả thông báo đã lưu trong state) đổi cùng lúc.
export function LanguageSwitch() {
  return (
    <NativeSelect size="xs" className="language" aria-label={t('ui.language')} value={chosen}
      data={languages.map(({ value, label }) => ({ value, label }))}
      onChange={(event) => { remember(event.currentTarget.value as Lang); location.reload(); }} />
  );
}

// Câu có link hoặc thẻ ở giữa: rich('login.termsSignIn', { link: <a…/> }).
export function rich(key: TextKey, nodes: Record<string, ReactNode>): ReactNode {
  return template(key).split(/\{(\w+)\}/).map((part, i) => <Fragment key={i}>{i % 2 ? nodes[part] : part}</Fragment>);
}
