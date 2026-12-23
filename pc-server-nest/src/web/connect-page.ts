// Trang tray mở để liên kết PC (/pilot/connect#<claim>): proof nằm sau dấu # nên không lên server qua
// URL/Referer; script đọc rồi POST lên /pilot/login. Trang đứng riêng, không cần bản build SPA.
export const connectPage = `<!doctype html><html lang="vi"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Kích hoạt PC · PC Cloud</title>
<style>
body{margin:0;min-height:100vh;display:grid;place-items:center;background:#f3f1ec;color:#16150f;font:15px/1.55 system-ui,"Segoe UI",sans-serif}
main{box-sizing:border-box;width:min(440px,calc(100vw - 32px));padding:32px;background:#fff;border:1px solid #ddd8cc;border-radius:10px}
.brand{display:flex;align-items:center;gap:10px;font-weight:700;font-size:20px}
.mark{width:30px;height:30px;border-radius:6px;background:#ff5a1f;display:grid;place-items:center}
.eyebrow{margin:28px 0 0;font-size:12px;font-weight:700;letter-spacing:.08em;color:#9c2d04}
h1{margin:6px 0 12px;font-size:26px;line-height:1.25}
p{margin:0 0 20px}.note{margin:20px 0 0;font-size:13px;color:#5f5b50}.note a{color:#9c2d04}
button{width:100%;height:46px;border:0;border-radius:6px;background:#16150f;color:#fff;font:inherit;font-weight:600;cursor:pointer}
button:focus-visible{outline:3px solid #ff5a1f;outline-offset:2px}[hidden]{display:none}
</style>
<main><div class="brand"><span class="mark"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="12" rx="1"/><path d="M7 20h10M9 16v4M15 16v4"/></svg></span>PC Cloud</div>
<div class="eyebrow">KÍCH HOẠT PC</div><h1>Gắn PC này vào tài khoản của bạn</h1>
<form method="post" action="/pilot/login"><input name="proof" type="hidden">
<p>Đăng nhập Discord để thành chủ máy này. Sau đó bạn đặt tên, giá và bật cho thuê trên trang PC của tôi.</p>
<button>Tiếp tục với Discord</button>
<p class="note">Khi tiếp tục, bạn đồng ý <a href="/terms" target="_blank" rel="noopener">Điều khoản sử dụng</a> của PC Cloud.</p>
<p class="note">Tự chuyển sang Discord sau vài giây. Trang này do PC Cloud Agent mở trên máy bạn; nếu bạn không cài gì, hãy đóng tab.</p></form>
<p id="invalid" hidden>Link kích hoạt không đầy đủ. Trên PC cần kích hoạt, bấm biểu tượng PC Cloud ở khay hệ thống rồi chọn Kích hoạt PC.</p></main>
<script>
const proof=location.hash.slice(1),form=document.forms[0];history.replaceState(null,"",location.pathname);
// Tray mở trang này ngay sau khi cài: tự chuyển sang Discord, khỏi phải bấm thêm.
if(/^[0-9a-fA-F]{64}$/.test(proof)){form.proof.value=proof;setTimeout(()=>form.submit(),2500)}
else{form.hidden=true;document.getElementById("invalid").hidden=false}
</script></html>`;

export const connectCSP = "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'";
