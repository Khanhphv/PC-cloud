// Phần đa ngôn ngữ cần trình duyệt và React; hàm thuần ở lib/i18n.ts.
import { NativeSelect } from '@mantine/core';
import { Fragment, ReactNode } from 'react';
import { defaultLang, Lang, langCookie, languages, pickLang, setLang, t, template, TextKey, withoutLang } from './lib/i18n';

function remember(lang: Lang) {
  document.cookie = `${langCookie}=${lang}; Path=/; Max-Age=31536000; SameSite=Lax${location.protocol === 'https:' ? '; Secure' : ''}`;
}

let choice: Lang | undefined;

// Gọi một lần trước khi render. Chưa chọn thì không ghi cookie; server cũng tự hiện tiếng Anh.
export function initLang() {
  choice = pickLang(location.search, document.cookie);
  if (choice) remember(choice);
  const search = withoutLang(location.search);
  if (search !== location.search) history.replaceState(null, '', location.pathname + search + location.hash);
  setLang(chosenLang());
}

export function chosenLang(): Lang {
  return choice ?? defaultLang;
}

// undefined khi người dùng chưa chọn.
export function langChoice(): Lang | undefined {
  return choice;
}

// Đổi ngôn ngữ thì tải lại trang: mọi chữ đang hiện (kể cả thông báo đã lưu trong state) đổi cùng lúc.
export function LanguageSwitch() {
  return (
    <NativeSelect size="xs" className="language" aria-label={t('ui.language')} value={chosenLang()}
      data={languages.map(({ value, label }) => ({ value, label }))}
      onChange={(event) => { remember(event.currentTarget.value as Lang); location.reload(); }} />
  );
}

// Câu có link hoặc thẻ ở giữa: rich('login.termsSignIn', { link: <a…/> }).
export function rich(key: TextKey, nodes: Record<string, ReactNode>): ReactNode {
  return template(key).split(/\{(\w+)\}/).map((part, i) => <Fragment key={i}>{i % 2 ? nodes[part] : part}</Fragment>);
}
