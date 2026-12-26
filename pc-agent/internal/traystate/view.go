package traystate

import (
	"fmt"
	"net/url"
	"strconv"
	"strings"
	"time"
	"unicode/utf16"
)

// LoginWait: hạn chờ người dùng hoàn tất đăng nhập Discord trên trình duyệt.
const LoginWait = 180 * time.Second

// StartupGrace: tray vừa chạy (lúc đăng nhập Windows) mà state.json còn từ phiên trước thì
// chưa kết luận agent chết — agent cũng đang khởi động.
const StartupGrace = 90 * time.Second

// View: những gì tray hiển thị cho 1 State (logic thuần, không phụ thuộc Win32 để test được).
type View struct {
	Level   string // LevelXxx hoặc ViewXxx — chọn icon
	Title   string // "<tên máy> · <tài khoản>"
	Detail  string // dòng trạng thái trong menu
	Tooltip string // tối đa 127 ký tự (giới hạn NOTIFYICONDATA.szTip)
	Until   int64  // hạn phiên đang chạy (unix ms), 0 = không có
	Passing bool   // trạng thái quá độ của lượt thuê (đang giữ máy, đang ngắt): chưa bật thông báo
}

// Tracker giữ trạng thái phía tray giữa các lần đọc state.json: đang chờ đăng nhập Discord,
// thông báo đăng nhập gần nhất, level đã báo (để chỉ bật thông báo khi level thật sự đổi).
// Port từ logic của pilot-tray.ps1.
type Tracker struct {
	started       time.Time // lần Present đầu tiên
	waiting       time.Time
	loginBaseline string
	loginMessage  string
	notified      string // level đã thông báo gần nhất; "" = chưa có level ổn định nào
	autoLogin     bool   // đã tự mở trang kích hoạt trong lần chạy tray này
}

// AutoLogin: PC chưa kích hoạt và tray chưa tự mở trang đăng nhập lần nào trong lần chạy này →
// trả true (một lần) để tray mở trình duyệt ngay sau khi cài, chủ máy khỏi phải tìm icon.
func (t *Tracker) AutoLogin(st *State, now time.Time) bool {
	if t.autoLogin || st == nil || !st.NeedsLogin || !SafeLink(st.Login) || now.Unix()-st.Updated > StaleAfter {
		return false
	}
	t.autoLogin = true
	t.StartLogin(st, now)
	return true
}

func loginKey(st *State) string {
	if st == nil {
		return "/"
	}
	return strconv.FormatInt(st.LoginUpdated, 10) + "/" + st.LoginResult
}

// StartLogin: người dùng vừa bấm "Đăng nhập Discord".
func (t *Tracker) StartLogin(st *State, now time.Time) {
	t.loginMessage = ""
	t.waiting = now
	t.loginBaseline = loginKey(st)
}

// Present tính View từ State đọc được (nil = chưa đọc được file).
func (t *Tracker) Present(st *State, now time.Time) View {
	if t.started.IsZero() {
		t.started = now
	}
	v := View{Level: LevelChecking, Title: "PC Cloud"}
	if st == nil {
		v.Detail = "Đang kiểm tra · chờ agent khởi động"
		v.Tooltip = tooltip("PC Cloud", v.Detail)
		return v
	}
	v.Title = joinNonEmpty(" · ", st.Name, st.Account)
	if v.Title == "" {
		v.Title = "PC Cloud"
	}
	v.Level = st.Level
	if v.Level == "" {
		v.Level = LevelOf(st.Status)
	}
	if v.Level == "" {
		v.Level = LevelChecking
	}
	v.Detail = joinNonEmpty(" · ", st.Status, st.Advice)
	v.applySession(st, now)

	stale := now.Unix()-st.Updated > StaleAfter
	switch {
	case stale && st.Updated < t.started.Unix() && now.Sub(t.started) < StartupGrace:
		v.Level, v.Until, v.Passing = LevelChecking, 0, false
		v.Detail = "Đang kiểm tra · chờ agent khởi động"
	case stale:
		v.Level, v.Until, v.Passing = LevelOffline, 0, false
		v.Detail = "Agent không phản hồi · kiểm tra PC Cloud Agent còn chạy không"
	case !t.waiting.IsZero() && st.LoginResult != "" && loginKey(st) != t.loginBaseline:
		t.waiting = time.Time{}
		switch st.LoginResult {
		case "cancelled":
			t.loginMessage = "Đã hủy đăng nhập Discord · có thể thử lại"
		case "denied":
			t.loginMessage = "Tài khoản Discord đã bị thu hồi quyền chủ máy"
		case "error":
			t.loginMessage = "Đăng nhập Discord thất bại · hãy thử lại"
		default:
			t.loginMessage = ""
		}
		if t.loginMessage != "" {
			v.Detail = t.loginMessage
		}
	case !t.waiting.IsZero() && st.Account == "":
		if now.Sub(t.waiting) < LoginWait {
			v.Detail = "Đang chờ đăng nhập Discord trên trình duyệt"
		} else {
			v.Detail = "Đăng nhập chưa hoàn tất · hãy thử lại"
			t.waiting = time.Time{}
		}
	case st.Account != "":
		t.waiting = time.Time{}
		t.loginMessage = ""
	case t.loginMessage != "":
		v.Detail = t.loginMessage
	}
	if v.Detail == "" {
		v.Detail = StatusText(v.Level)
	}
	v.Tooltip = tooltip("PC Cloud", v.Detail)
	return v
}

// applySession đổi sang "Đang thuê" / "Chờ dọn" theo lượt thuê trên PC. Lỗi nặng hơn (mất
// kết nối, mục kiểm tra hỏng, việc khác server đang nhắc) vẫn được ưu tiên.
func (v *View) applySession(st *State, now time.Time) {
	switch st.Phase {
	case "arming", "armed":
		if v.Level == LevelReady {
			v.Level, v.Passing = ViewRented, true
			v.Detail = "Đang thuê · chờ người thuê vào máy"
		}
	case "committing", "running":
		if v.Level == LevelReady {
			v.Level, v.Until = ViewRented, st.Until
			if left := st.Until - now.UnixMilli(); left >= 60_000 {
				v.Detail = fmt.Sprintf("Đang thuê · còn %d phút", left/60_000)
			} else {
				v.Detail = "Đang thuê · sắp hết giờ"
			}
		}
	case "cleanup":
		if v.Level == LevelReady {
			v.Level, v.Passing = ViewCleaning, true
			v.Detail = "Chờ dọn · đang ngắt phiên"
		}
	case "dirty":
		for _, c := range st.Checks {
			if c.Level == CheckFail {
				return
			}
		}
		if v.Level == LevelReady || v.Level == LevelAttention {
			v.Level = ViewCleaning
			switch st.AdviceCode {
			case CodeAutoCleaning:
				v.Passing = true
				v.Detail = "Đang tự dọn · PC sẽ tự mở lại cho thuê"
			case CodeCleanFailed:
				v.Detail = "Chờ dọn · PC không tự dọn được, kiểm tra desktop rồi xác nhận trên web"
			default:
				v.Detail = "Chờ dọn · kiểm tra desktop rồi xác nhận trên web"
			}
		}
	default:
		if v.Level == LevelReady && st.Enabled != nil && !*st.Enabled {
			v.Detail = "Sẵn sàng · đang tắt cho thuê"
		}
	}
}

// ManageLink: link mở đúng PC này trên web (clean: thẳng màn dọn máy). Rỗng nếu không có link
// an toàn. Tray chỉ mở web chứ không gửi lệnh: người thuê điều khiển chính desktop này, phần mềm
// họ để lại có thể tự bấm xác nhận.
func ManageLink(st *State, clean bool) string {
	if st == nil || !SafeLink(st.Manage) {
		return ""
	}
	if st.AgentID == "" || strings.ContainsAny(st.Manage, "?#") {
		return st.Manage
	}
	link := st.Manage + "?pc=" + url.QueryEscape(st.AgentID)
	if clean {
		link += "&action=clean"
	}
	return link
}

// Notification: thông báo nổi (balloon) cần bật, rỗng = không bật.
type Notification struct {
	Title, Text string
	Warning     bool
}

// Notify: gọi sau mỗi Present. Chỉ báo khi level ổn định đổi khác level đã báo; bỏ qua
// "Đang kiểm tra" (trạng thái quá độ). Lần đầu thấy level ổn định thì chỉ báo nếu là lỗi —
// không làm phiền mỗi lần đăng nhập Windows khi máy vẫn bình thường.
func (t *Tracker) Notify(v View) Notification {
	if v.Level == LevelChecking || v.Passing || v.Level == t.notified {
		return Notification{}
	}
	first := t.notified == ""
	t.notified = v.Level
	switch v.Level {
	case LevelReady:
		if first {
			return Notification{}
		}
		return Notification{Title: "PC Cloud · Sẵn sàng", Text: "Máy đã sẵn sàng cho thuê."}
	case ViewRented:
		text := "Đừng tắt máy hay chơi trên PC này."
		if v.Until > 0 {
			text = "Phiên kết thúc lúc " + time.UnixMilli(v.Until).Format("15:04") + ". " + text
		}
		return Notification{Title: "Có người đang thuê máy này", Text: text}
	case ViewCleaning:
		return Notification{Title: "Phiên đã kết thúc, hãy dọn máy", Text: "Kiểm tra desktop rồi xác nhận để PC quay lại danh sách cho thuê.", Warning: true}
	case LevelAttention:
		return Notification{Title: "PC Cloud · Cần xử lý", Text: v.Detail, Warning: true}
	case LevelOffline:
		return Notification{Title: "PC Cloud · Offline", Text: v.Detail, Warning: true}
	}
	return Notification{}
}

func joinNonEmpty(sep string, parts ...string) string {
	var out []string
	for _, p := range parts {
		if p = strings.TrimSpace(p); p != "" {
			out = append(out, p)
		}
	}
	return strings.Join(out, sep)
}

// tooltip: NOTIFYICONDATA.szTip tối đa 127 đơn vị UTF-16 (+ ký tự 0), tính theo UTF-16 chứ
// không theo rune (emoji/ký tự ngoài BMP chiếm 2 đơn vị).
func tooltip(title, detail string) string {
	const max = 127
	s := title + "\n" + detail
	if len(utf16.Encode([]rune(s))) <= max {
		return s
	}
	var b strings.Builder
	n := 0
	for _, r := range s {
		w := utf16.RuneLen(r)
		if n+w > max-1 { // chừa 1 cho dấu …
			break
		}
		b.WriteRune(r)
		n += w
	}
	return b.String() + "…"
}

// SafeLink: chỉ mở link https không có user:pass (state.json có thể bị sửa nếu ACL sai —
// không để tray mở file:// hay chạy lệnh tùy ý).
func SafeLink(raw string) bool {
	if !strings.HasPrefix(raw, "https://") {
		return false
	}
	host := strings.TrimPrefix(raw, "https://")
	if i := strings.IndexAny(host, "/?#"); i >= 0 {
		host = host[:i]
	}
	return host != "" && !strings.Contains(host, "@") && !strings.ContainsAny(raw, " \t\r\n\"")
}
