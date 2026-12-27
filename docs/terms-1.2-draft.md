# Bản nháp Điều khoản 1.2: PC tự dọn sau phiên

Đã chép vào `terms*.md` ở nhánh `docs/terms-1.2` (2026-12-27), ghi áp dụng từ 2027-01-03. Merge chậm hơn thì sửa lại ngày.

Chưa áp dụng. App bắt người dùng đồng ý lại ngay khi bản mới lên server, nên **chỉ chép vào `pc-server-nest/web/public/terms*.md` bằng một PR riêng, merge đúng ngày áp dụng**, sau khi báo trước ít nhất 7 ngày. Không áp dụng trước bản 1.1 (2026-12-31).

**Chỉ gắn tag phát hành agent có tự dọn sau khi bản 1.2 đã áp dụng.** Agent đó là thứ làm tính năng thật sự bật.

Khi chép: đổi phiên bản, ngày áp dụng và thêm một dòng ở bảng lịch sử, giống nhau ở cả ba file (`test/terms.test.ts` so từng dòng).

## Mục 3.4, thay câu cuối ("PC Cloud chưa tự khóa hay xóa dữ liệu sau phiên.")

- **vi:** Khi phiên kết thúc, PC có thể tự đóng ứng dụng, xóa file mới trong các thư mục thường dùng và xóa dữ liệu launcher, trình duyệt; những gì bị xóa không lấy lại được. Việc dọn này không bảo đảm xóa hết mọi thứ bạn để lại, và người thuê sau có thể thấy phần còn sót; hãy tự đăng xuất trước khi kết thúc.
- **en:** When the session ends, the PC may close apps, delete new files in common folders and erase launcher and browser data automatically; anything deleted cannot be recovered. This cleanup is not guaranteed to remove everything you leave behind, and the next renter may see what is left; sign out of your accounts before you finish.
- **zh:** 会话结束后，主机可能会自动关闭应用、删除常用文件夹中的新文件，并清除启动器和浏览器数据；被删除的内容无法恢复。此清理不保证能删除你留下的全部内容，下一位租用者可能会看到残留内容；请在结束前自行退出账号。

## Mục 4.1, thay gạch đầu dòng "Sau mỗi phiên, bạn xác nhận đã dọn desktop sạch…"

- **vi:** Sau mỗi phiên, PC **tự dọn rồi mở lại cho thuê**; mục này bật sẵn và bạn tắt được cho từng PC trên web. Khi dọn, agent đóng ứng dụng đang mở; xóa file xuất hiện trong phiên ở Desktop, Downloads, Documents, Pictures, Videos, Music và Thùng rác; gỡ mục tự khởi động mới; và **xóa toàn bộ dữ liệu của launcher, trình duyệt có thay đổi trong phiên, kể cả tài khoản, bookmark và mật khẩu đã lưu của chính bạn**. File do ứng dụng của bạn tải về trong phiên cũng bị xóa. Dữ liệu đã xóa không lấy lại được. Việc dọn không gỡ được phần mềm độc hại, file ở thư mục hoặc ổ khác, và tài khoản thêm vào Windows. **PC vẫn được mở lại khi chưa dọn sạch**; web cho bạn biết phần còn sót. Nếu bạn đã tắt tự dọn thì bạn phải **xác nhận đã dọn desktop sạch** trước khi PC được cho thuê tiếp.
- **en:** After each session, the PC **cleans itself and is rented out again**; this is on by default and you can turn it off for each PC on the website. During cleanup the agent closes open apps; deletes files that appeared during the session in Desktop, Downloads, Documents, Pictures, Videos, Music and the Recycle Bin; removes new startup entries; and **erases all data of launchers and browsers that changed during the session, including your own accounts, bookmarks and saved passwords**. Files your own apps download during the session are deleted too. Deleted data cannot be recovered. Cleanup cannot remove malware, files in other folders or drives, or accounts added to Windows. **The PC opens again even if cleanup was incomplete**; the website shows you what is left. If you turned this off, you must **confirm that you have cleaned up the desktop** before the PC is rented out again.
- **zh:** 每次会话结束后，主机会**自动清理并重新开放出租**；此功能默认开启，你可以在网站上为每台主机单独关闭。清理时，Agent 会关闭已打开的应用；删除会话期间在桌面、下载、文档、图片、视频、音乐文件夹和回收站中出现的文件；移除新增的开机启动项；并**清除会话期间有变化的启动器和浏览器的全部数据，包括你自己的账号、书签和已保存的密码**。会话期间由你自己的应用下载的文件也会被删除。已删除的数据无法恢复。清理无法清除恶意软件、其他文件夹或磁盘中的文件，以及添加到 Windows 的账号。**即使未完全清理，主机也会重新开放**，网站会显示剩余内容。如果你已关闭此功能，你必须先**确认已清理桌面**，主机才能继续出租。

Mục 3.1 của bản hiện tại nói tiền giữ được trả "khi chủ máy báo đã dọn máy hoặc chậm nhất 10 phút": vẫn đúng, vì tiền chốt lúc host ngắt xong, trước khi dọn.

## Dòng lịch sử

- **vi:** Mục 3.4, 4.1: PC tự dọn sau phiên, bật sẵn, chủ máy tắt được
- **en:** Sections 3.4 and 4.1: PCs clean themselves after a session, on by default, owners can turn it off
- **zh:** 第 3.4、4.1 条：主机在会话结束后自动清理，默认开启，机主可关闭
