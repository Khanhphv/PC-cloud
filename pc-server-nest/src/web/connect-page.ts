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
    joins: 'Discord sẽ hỏi thêm quyền đưa bạn vào server PC Cloud. PC Cloud nhắn riêng cho bạn qua đó khi PC cần bạn xử lý.',
    join: {
      title: 'Cần vào server Discord', heading: 'Vào server Discord của PC Cloud để kích hoạt PC',
      intro: 'PC Cloud nhắn riêng cho chủ máy qua Discord khi PC cần xử lý, nên bạn cần ở trong server này. Chúng tôi chưa tự thêm bạn vào được.',
      button: 'Vào server Discord',
      note: 'Vào server xong, trên PC cần kích hoạt bấm biểu tượng PC Cloud ở khay hệ thống rồi chọn Kích hoạt PC lần nữa. Nếu Discord không cho vào, hãy liên hệ quản trị PC Cloud.',
    },
  },
  en: {
    tag: 'en', name: 'English', title: 'Activate PC', heading: 'Link this PC to your account',
    intro: 'Sign in with Discord to become the owner of this PC. Then set a name and a price and turn renting on from the My PCs page.',
    button: 'Continue with Discord', agree: ['By continuing, you agree to the PC Cloud ', 'Terms of Use', '.'],
    note: 'You will be sent to Discord in a few seconds. This page was opened by PC Cloud Agent on your PC; if you did not install anything, close this tab.',
    invalid: 'This activation link is incomplete. On the PC you want to activate, click the PC Cloud icon in the system tray and choose Activate PC.',
    joins: 'Discord will also ask to add you to the PC Cloud server. PC Cloud uses it to message you privately when your PC needs attention.',
    join: {
      title: 'Join our Discord server', heading: 'Join the PC Cloud Discord server to activate your PC',
      intro: 'PC Cloud messages PC owners privately on Discord when a PC needs attention, so you need to be in this server. We could not add you automatically.',
      button: 'Join the Discord server',
      note: 'After joining, go to the PC you want to activate, click the PC Cloud icon in the system tray and choose Activate PC again. If Discord does not let you in, contact a PC Cloud admin.',
    },
  },
  zh: {
    tag: 'zh-Hans', name: '简体中文', title: '激活主机', heading: '将此主机关联到你的账号',
    intro: '使用 Discord 登录，成为此主机的机主。之后可在“我的主机”页面设置名称、价格并开启出租。',
    button: '使用 Discord 继续', agree: ['继续即表示你同意 PC Cloud 的', '使用条款', '。'],
    note: '几秒后将自动跳转到 Discord。此页面由你电脑上的 PC Cloud Agent 打开；如果你没有安装过任何程序，请关闭此标签页。',
    invalid: '激活链接不完整。请在需要激活的主机上点击系统托盘中的 PC Cloud 图标，然后选择“激活主机”。',
    joins: 'Discord 还会询问是否将你加入 PC Cloud 服务器。当主机需要你处理时，PC Cloud 会通过它私信通知你。',
    join: {
      title: '需要加入 Discord 服务器', heading: '加入 PC Cloud 的 Discord 服务器以激活主机',
      intro: '当主机需要处理时，PC Cloud 会通过 Discord 私信通知机主，因此你需要加入该服务器。我们未能自动将你加入。',
      button: '加入 Discord 服务器',
      note: '加入后，请在需要激活的主机上点击系统托盘中的 PC Cloud 图标，然后再次选择“激活主机”。如果 Discord 不允许你加入，请联系 PC Cloud 管理员。',
    },
  },
} satisfies Record<Lang, unknown>;

// Link đổi ngôn ngữ mang lại proof ở sau dấu # (script), nên đổi xong vẫn kích hoạt tiếp được.
const switcher = (lang: Lang) => (['en', 'vi', 'zh'] as const).map((item) => item === lang ? `<b>${texts[item].name}</b>`
  : `<a href="?lang=${item}" lang="${texts[item].tag}">${texts[item].name}</a>`).join('');

function shell(tag: string, title: string, body: string): string {
  return `<!doctype html><html lang="${tag}"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title} · PC Cloud</title>
<style>
body{margin:0;min-height:100vh;display:grid;place-items:center;background:#f3f1ec;color:#16150f;font:15px/1.55 system-ui,"Segoe UI","Microsoft YaHei",sans-serif}
main{box-sizing:border-box;width:min(440px,calc(100vw - 32px));padding:32px;background:#fff;border:1px solid #ddd8cc;border-radius:10px}
.brand{display:flex;align-items:center;gap:10px;font-weight:700;font-size:20px}
.mark{width:30px;height:30px;border-radius:6px;background:#ff5a1f;display:grid;place-items:center}
.langs{display:flex;gap:14px;margin-top:20px;font-size:13px}.langs a{color:#9c2d04}
.eyebrow{margin:24px 0 0;font-size:12px;font-weight:700;letter-spacing:.08em;color:#9c2d04}
h1{margin:6px 0 12px;font-size:26px;line-height:1.25}
p{margin:0 0 20px}.note{margin:20px 0 0;font-size:13px;color:#5f5b50}.note a{color:#9c2d04}
button,.button{box-sizing:border-box;width:100%;height:46px;border:0;border-radius:6px;background:#16150f;color:#fff;font:inherit;font-weight:600;cursor:pointer}
.button{display:grid;place-items:center;text-decoration:none}
button:focus-visible,.button:focus-visible{outline:3px solid #ff5a1f;outline-offset:2px}[hidden]{display:none}
</style>
<main><div class="brand"><span class="mark"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="12" rx="1"/><path d="M7 20h10M9 16v4M15 16v4"/></svg></span>PC Cloud</div>
${body}</html>`;
}

// joins: Discord sẽ hỏi thêm quyền đưa chủ máy vào server (discord-guild.ts), nói trước để họ không bất ngờ.
export function connectPage(lang: Lang, joins = false): string {
  const text = texts[lang];
  return shell(text.tag, text.title, `<nav class="langs">${switcher(lang)}</nav>
<div class="eyebrow">${text.title.toUpperCase()}</div><h1>${text.heading}</h1>
<form method="post" action="/pilot/login"><input name="proof" type="hidden">
<p>${text.intro}</p>${joins ? `\n<p>${text.joins}</p>` : ''}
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
</script>`);
}

// Không tự thêm được chủ máy vào server Discord. invite đã kiểm dạng ở settings.ts.
export function joinServerPage(lang: Lang, invite: string): string {
  const { tag, join } = texts[lang];
  return shell(tag, join.title, `<div class="eyebrow">${join.title.toUpperCase()}</div><h1>${join.heading}</h1>
<p>${join.intro}</p>
<a class="button" href="${invite}" target="_blank" rel="noopener noreferrer">${join.button}</a>
<p class="note">${join.note}</p></main>`);
}

export const connectCSP = "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'";
