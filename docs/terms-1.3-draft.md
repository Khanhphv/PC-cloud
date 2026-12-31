# Bản nháp Điều khoản 1.3: chủ máy vào server Discord, PC Cloud nhắn riêng

Chưa áp dụng, chờ người dùng duyệt chữ. Cách đưa lên giống bản 1.2 (`terms-1.2-draft.md`): báo trước ít nhất 7 ngày, chép vào cả ba file `pc-server-nest/web/public/terms*.md` bằng một PR riêng, merge đúng ngày áp dụng vì app bắt đồng ý lại ngay.

**Chỉ đặt `DISCORD_GUILD_ID` và `DISCORD_BOT_TOKEN` trên EC2 khi bản này đã áp dụng.** Hai biến đó là thứ làm tính năng bật lên.

Server Discord nên là server riêng cho chủ máy, hoặc ẩn danh sách thành viên: mục 6 đang hứa người thuê không thấy danh tính chủ máy, mà thành viên cùng server thường thấy nhau.

## Mục 4.1, thêm gạch đầu dòng

- **vi:** Để kích hoạt PC, bạn phải ở trong **server Discord của PC Cloud**. Khi bạn đăng nhập Discord để kích hoạt, Discord hỏi quyền và chúng tôi thêm bạn vào server đó. Chúng tôi **nhắn riêng cho bạn trên Discord** khi PC đang cho thuê cần bạn xử lý; không dùng kênh này để quảng cáo. Thành viên khác trong server có thể thấy tên và ảnh Discord của bạn. Rời server thì PC vẫn cho thuê được nhưng bạn không nhận được các tin này.
- **en:** To activate a PC you must be in the **PC Cloud Discord server**. When you sign in with Discord to activate it, Discord asks for your permission and we add you to that server. We **message you privately on Discord** when a PC you rent out needs your attention; we do not use this for advertising. Other members of the server may see your Discord name and picture. If you leave, your PCs can still be rented out but you will not receive these messages.
- **zh:** 激活主机前，你必须加入 **PC Cloud 的 Discord 服务器**。当你使用 Discord 登录以激活主机时，Discord 会征求你的许可，随后我们将你加入该服务器。当你出租的主机需要你处理时，我们会**在 Discord 上私信通知你**，不会用于广告。服务器中的其他成员可能会看到你的 Discord 名称和头像。退出服务器后主机仍可出租，但你将收不到这些消息。

## Mục 4.1, thêm gạch đầu dòng về Tailscale

- **vi:** Khi PC đang bật cho thuê mà Tailscale trên PC ở mạng khác, agent có thể **chuyển Tailscale sang mạng PC Cloud** một lần, lúc không có ai dùng máy. Tài khoản Tailscale cũ vẫn còn trên PC và bạn chuyển lại được, nhưng khi đó khách không thuê được PC.
- **en:** If a PC is open for renting while its Tailscale is on another network, the agent may **switch Tailscale to the PC Cloud network** once, when nobody is using the PC. Your previous Tailscale account stays on the PC and you can switch back, but renters cannot use the PC while it is on another network.
- **zh:** 当主机已开启出租而其 Tailscale 处于其他网络时，Agent 可能会在无人使用主机时**将 Tailscale 切换到 PC Cloud 网络**，仅一次。原有的 Tailscale 账号仍保留在主机上，你可以切换回去，但此时租用者无法使用该主机。

## Mục 6

Dòng "Discord ID", cột "Dùng để":

- **vi:** Định danh tài khoản, phân quyền; với chủ máy: thêm vào server Discord và nhắn riêng khi PC cần xử lý
- **en:** Identifying your account and permissions; for PC owners: adding you to the Discord server and messaging you when a PC needs attention
- **zh:** 识别账号与权限；对机主：加入 Discord 服务器，并在主机需要处理时私信通知

Câu "Dữ liệu đi qua: Discord (đăng nhập)": đổi phần trong ngoặc.

- **vi:** Discord (đăng nhập, nhắn chủ máy)
- **en:** Discord (sign-in, messages to PC owners)
- **zh:** Discord（登录、向机主发送消息）

## Dòng lịch sử

- **vi:** Mục 4.1, 6: chủ máy vào server Discord và nhận tin nhắn riêng; agent có thể chuyển Tailscale của PC đang cho thuê
- **en:** Sections 4.1 and 6: PC owners join the Discord server and receive private messages; the agent may switch Tailscale on a PC that is open for renting
- **zh:** 第 4.1、6 条：机主需加入 Discord 服务器并接收私信；Agent 可能会切换已开启出租的主机的 Tailscale
