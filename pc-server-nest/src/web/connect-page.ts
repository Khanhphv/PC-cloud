import type { Lang } from '../request-lang';

// Trang tray mở để liên kết PC (/pilot/connect#<claim>): proof nằm sau dấu # nên không lên server qua
// URL/Referer; script đọc rồi POST lên /pilot/login. Trang đứng riêng, không cần bản build SPA.
const texts = {
  vi: {
    tag: 'vi', name: 'Tiếng Việt', title: 'Kích hoạt PC', heading: 'Gắn PC này vào tài khoản của bạn',
    intro: 'Đăng nhập Discord để thành chủ máy này. Sau đó bạn đặt tên, giá và bật cho thuê trên trang PC của tôi.',
    button: 'Tiếp tục với Discord', agree: ['Khi tiếp tục, bạn đồng ý ', 'Điều khoản sử dụng', ' của PC Cloud.'],
    note: 'Tự chuyển sang Discord sau vài giây. Trang này do PC Cloud Agent mở trên máy bạn; nếu bạn không cài gì, hãy đóng tab.',
    invalid: 'Link kích hoạt không đầy đủ. Trên PC cần kích hoạt, bấm biểu tượng PC Cloud ở khay hệ thống rồi chọn Kích hoạt PC.',
  },
  en: {
    tag: 'en', name: 'English', title: 'Activate PC', heading: 'Link this PC to your account',
    intro: 'Sign in with Discord to become the owner of this PC. Then set a name and a price and turn renting on from the My PCs page.',
    button: 'Continue with Discord', agree: ['By continuing, you agree to the PC Cloud ', 'Terms of Use', '.'],
    note: 'You will be sent to Discord in a few seconds. This page was opened by PC Cloud Agent on your PC; if you did not install anything, close this tab.',
    invalid: 'This activation link is incomplete. On the PC you want to activate, click the PC Cloud icon in the system tray and choose Activate PC.',
  },
  zh: {
    tag: 'zh-Hans', name: '简体中文', title: '激活主机', heading: '将此主机关联到你的账号',
    intro: '使用 Discord 登录，成为此主机的机主。之后可在“我的主机”页面设置名称、价格并开启出租。',
    button: '使用 Discord 继续', agree: ['继续即表示你同意 PC Cloud 的', '使用条款', '。'],
    note: '几秒后将自动跳转到 Discord。此页面由你电脑上的 PC Cloud Agent 打开；如果你没有安装过任何程序，请关闭此标签页。',
    invalid: '激活链接不完整。请在需要激活的主机上点击系统托盘中的 PC Cloud 图标，然后选择“激活主机”。',
  },
} satisfies Record<Lang, unknown>;

// Link đổi ngôn ngữ mang lại proof ở sau dấu # (script), nên đổi xong vẫn kích hoạt tiếp được.
const switcher = (lang: Lang) => (['en', 'vi', 'zh'] as const).map((item) => item === lang ? `<b>${texts[item].name}</b>`
  : `<a href="?lang=${item}" lang="${texts[item].tag}">${texts[item].name}</a>`).join('');

export function connectPage(lang: Lang): string {
  const text = texts[lang];
  return `<!doctype html><html lang="${text.tag}"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${text.title} · PC Cloud</title>
<style>
body{margin:0;min-height:100vh;display:grid;place-items:center;background:#f3f1ec;color:#16150f;font:15px/1.55 system-ui,"Segoe UI","Microsoft YaHei",sans-serif}
main{box-sizing:border-box;width:min(440px,calc(100vw - 32px));padding:32px;background:#fff;border:1px solid #ddd8cc;border-radius:10px}
.brand{display:flex;align-items:center;gap:10px;font-weight:700;font-size:20px}
.mark{width:30px;height:30px;border-radius:6px;background:#ff5a1f;display:grid;place-items:center}
.langs{display:flex;gap:14px;margin-top:20px;font-size:13px}.langs a{color:#9c2d04}
.eyebrow{margin:24px 0 0;font-size:12px;font-weight:700;letter-spacing:.08em;color:#9c2d04}
h1{margin:6px 0 12px;font-size:26px;line-height:1.25}
p{margin:0 0 20px}.note{margin:20px 0 0;font-size:13px;color:#5f5b50}.note a{color:#9c2d04}
button{width:100%;height:46px;border:0;border-radius:6px;background:#16150f;color:#fff;font:inherit;font-weight:600;cursor:pointer}
button:focus-visible{outline:3px solid #ff5a1f;outline-offset:2px}[hidden]{display:none}
</style>
<main><div class="brand"><span class="mark"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="12" rx="1"/><path d="M7 20h10M9 16v4M15 16v4"/></svg></span>PC Cloud</div>
<nav class="langs">${switcher(lang)}</nav>
<div class="eyebrow">${text.title.toUpperCase()}</div><h1>${text.heading}</h1>
<form method="post" action="/pilot/login"><input name="proof" type="hidden">
<p>${text.intro}</p>
<button>${text.button}</button>
<p class="note">${text.agree[0]}<a href="/terms" target="_blank" rel="noopener">${text.agree[1]}</a>${text.agree[2]}</p>
<p class="note">${text.note}</p></form>
<p id="invalid" hidden>${text.invalid}</p></main>
<script>
const proof=location.hash.slice(1),form=document.forms[0];history.replaceState(null,"",location.pathname);
// Tray mở trang này ngay sau khi cài: tự chuyển sang Discord, khỏi phải bấm thêm.
if(/^[0-9a-fA-F]{64}$/.test(proof)){form.proof.value=proof;const timer=setTimeout(()=>form.submit(),2500);
// Đang chọn ngôn ngữ thì thôi tự chuyển, bấm nút để đi tiếp.
["pointerover","focusin"].forEach(e=>document.querySelector(".langs").addEventListener(e,()=>clearTimeout(timer)))}
else{form.hidden=true;document.getElementById("invalid").hidden=false}
if(proof)document.querySelectorAll(".langs a").forEach(a=>{a.hash=proof});
</script></html>`;
}

export const connectCSP = "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'";
