// Chu kỳ app tự làm mới dữ liệu (giây), gửi kèm danh sách PC để chỉnh được mà không phải phát hành app.
// App giới hạn lại các số này (pc-client/app/gui/PilotView.qml), nên gõ nhầm ở đây không làm app gọi dồn dập hay ngừng hỏi.
export const refreshHints = {
  // Danh sách PC, giá, ví: đang dùng app / đang ở cửa sổ khác. Thu nhỏ app thì không hỏi.
  active: 15,
  background: 60,
  // Số dư lúc chờ tiền về: hỏi nhanh trong topup_fast_for giây đầu, sau đó chậm lại.
  topup_fast: 5,
  topup_fast_for: 120,
  topup_slow: 15,
};
