// Package traystate: định dạng trạng thái agent ghi ra `pilot-status/state.json` cho tray
// (pc-cloud-tray.exe) đọc, cùng logic tính trạng thái tổng hợp và nội dung chẩn đoán.
//
// Tách package riêng (không để trong package main) vì dùng chung giữa 2 binary: agent (ghi,
// chạy quyền admin) và tray (đọc, chạy quyền user thường) — xem CLAUDE.md § Tổ chức code.
//
// Tương thích ngược: các field cũ (name/account/status/advice/login/manage/updated/login_*)
// giữ nguyên tên + ý nghĩa để tray PowerShell cũ (pilot-tray.ps1) vẫn đọc được khi agent đã
// tự cập nhật nhưng tray chưa được cài lại.
package traystate

import (
	"fmt"
	"strings"

	"pc-agent/internal/proto"
)

// SchemaVersion: tăng khi đổi ý nghĩa field (không tăng khi chỉ thêm field mới).
const SchemaVersion = 2

// StaleAfter: quá số giây này không thấy agent ghi lại file thì tray coi là agent không chạy.
// Agent ghi lại file ít nhất mỗi HeartbeatEvery giây.
const (
	StaleAfter     = 45
	HeartbeatEvery = 10
)

// Level: trạng thái tổng hợp dạng máy đọc. Status là bản tiếng Việt hiển thị cho người dùng.
const (
	LevelChecking  = "checking"
	LevelReady     = "ready"
	LevelAttention = "attention"
	LevelOffline   = "offline"
)

// Mức chỉ dùng để hiển thị trong tray (View.Level), KHÔNG ghi ra state.json: tray cũ không biết
// 2 giá trị này. State vẫn là ready/attention kèm Phase, tray mới tự suy ra.
const (
	ViewRented   = "rented"
	ViewCleaning = "cleaning"
)

var viewStatus = map[string]string{ViewRented: "Đang thuê", ViewCleaning: "Chờ dọn"}

var levelStatus = map[string]string{
	LevelChecking:  "Đang kiểm tra",
	LevelReady:     "Sẵn sàng",
	LevelAttention: "Cần xử lý",
	LevelOffline:   "Offline",
}

// severity: mức nghiêm trọng để gộp trạng thái local với trạng thái server gửi xuống.
var severity = map[string]int{LevelReady: 0, LevelChecking: 1, LevelAttention: 2, LevelOffline: 3}

// StatusText trả chuỗi tiếng Việt của level hoặc mức hiển thị (rỗng nếu lạ).
func StatusText(level string) string {
	if s, ok := viewStatus[level]; ok {
		return s
	}
	return levelStatus[level]
}

// LevelOf đổi ngược chuỗi Status (server cũ chỉ gửi chuỗi tiếng Việt) sang level.
func LevelOf(status string) string {
	if status == "Mất kết nối" { // tên cũ trước khi dùng chung chữ với web (server Go, state.json cũ)
		return LevelOffline
	}
	for l, s := range levelStatus {
		if s == status {
			return l
		}
	}
	return ""
}

// Mức của từng mục kiểm tra.
const (
	CheckOK      = "ok"
	CheckWarn    = "warn"
	CheckFail    = "fail"
	CheckPending = "pending" // chưa có dữ liệu
	CheckSkip    = "skip"    // không áp dụng (vd Tailscale chưa cài nhưng không bắt buộc)
)

// Check: 1 dòng trong cửa sổ chẩn đoán.
type Check struct {
	ID     string `json:"id"`
	Label  string `json:"label"`
	Level  string `json:"level"`
	Detail string `json:"detail,omitempty"`
	Hint   string `json:"hint,omitempty"` // bước xử lý tiếp theo, chỉ có khi warn/fail
}

// State: nội dung state.json.
type State struct {
	Schema       int     `json:"schema"`
	AgentVersion string  `json:"agent_version,omitempty"`
	AgentID      string  `json:"agent_id,omitempty"`
	Pilot        bool    `json:"pilot"`
	Level        string  `json:"level"`
	Checks       []Check `json:"checks,omitempty"`
	// NeedsLogin: PC chưa được kích hoạt (chưa gắn tài khoản chủ máy) — tray mời đăng nhập
	// Discord và tự mở trình duyệt một lần.
	NeedsLogin bool `json:"needs_login,omitempty"`
	// Lượt thuê hiện tại trên PC, chỉ có khi đang kết nối server (server cũ không gửi → rỗng).
	Phase   string `json:"phase,omitempty"`   // arming/armed/committing/running/cleanup/dirty
	Until   int64  `json:"until,omitempty"`   // hạn của phase, unix ms
	Attempt string `json:"attempt,omitempty"` // mã lần kết nối, để gửi hỗ trợ
	Enabled *bool  `json:"enabled,omitempty"` // chủ máy có đang mở cho thuê không; nil = chưa biết
	// AdviceCode: mã của lời nhắc từ server (pcStatus ở pc-server-nest), tray chỉ dùng các mã CodeXxx.
	AdviceCode string `json:"advice_code,omitempty"`

	// Field cũ (pilot-tray.ps1 cũng đọc).
	LoginResult  string `json:"login_result"`
	LoginUpdated int64  `json:"login_updated"`
	Account      string `json:"account"`
	Name         string `json:"name"`
	Status       string `json:"status"`
	Advice       string `json:"advice"`
	Manage       string `json:"manage"`
	Login        string `json:"login"`
	// Terms: trang Điều khoản sử dụng trên web (server phục vụ /terms), chỉ có ở chế độ pilot.
	Terms   string `json:"terms,omitempty"`
	Updated int64  `json:"updated"`
}

// ServerStatus: payload lệnh `pilot.status` server gửi xuống (pc-server/pilot_web.go).
type ServerStatus struct {
	Status       string `json:"status"`
	Advice       string `json:"advice"`
	Account      string `json:"account"`
	Name         string `json:"name"`
	LoginResult  string `json:"login_result"`
	LoginUpdated int64  `json:"login_updated"`
	Phase        string `json:"phase"`
	Until        int64  `json:"until"`
	Attempt      string `json:"attempt"`
	Enabled      *bool  `json:"enabled"`
	AdviceCode   string `json:"advice_code"`
}

// Mã lời nhắc của server khi phase là dirty.
const (
	CodeAutoCleaning = "auto_cleaning" // agent đang tự dọn, chủ máy không phải làm gì
)

// Trạng thái kết nối WebSocket tới server.
const (
	ConnConnecting   = "connecting"
	ConnConnected    = "connected"
	ConnDisconnected = "disconnected"
)

// Inputs: mọi dữ liệu agent đang có, Compose gộp thành State.
type Inputs struct {
	AgentVersion string
	AgentID      string
	Pilot        bool
	Conn         string
	ConnError    string
	Host         *proto.HostStatus // nil = chưa chạy xong lần kiểm tra Sunshine đầu tiên
	Server       *ServerStatus     // nil = server chưa gửi pilot.status (hoặc không phải pilot)
	// Pending: server báo PC chưa có chủ (phản hồi kích hoạt), agent chưa có token để kết nối.
	Pending bool
}

// ActivationAdvice: lời nhắc khi PC chưa được kích hoạt.
const ActivationAdvice = "PC chưa kích hoạt: bấm \"Đăng nhập Discord\" để liên kết PC với tài khoản của bạn."

// Compose tính State (chưa có Login/Manage/Updated — agent tự điền) từ Inputs.
func Compose(in Inputs) State {
	st := State{Schema: SchemaVersion, AgentVersion: in.AgentVersion, AgentID: in.AgentID, Pilot: in.Pilot, Name: in.AgentID}
	if in.Host != nil && in.Host.Hostname != "" {
		st.Name = in.Host.Hostname
	}
	st.Checks = checks(in)

	level, advice := LevelReady, ""
	switch {
	case in.Pending:
		level, advice = LevelAttention, ActivationAdvice
		st.NeedsLogin = true
	case in.Conn == ConnDisconnected:
		level, advice = LevelOffline, "Không kết nối được tới server PC Cloud. Kiểm tra mạng Internet của máy."
	case in.Conn != ConnConnected || in.Host == nil:
		level = LevelChecking
	default:
		for _, c := range st.Checks {
			if c.Level == CheckFail {
				level, advice = LevelAttention, c.Hint
				break
			}
		}
	}

	if s := in.Server; s != nil {
		st.Account, st.LoginResult, st.LoginUpdated = s.Account, s.LoginResult, s.LoginUpdated
		if in.Pending {
			st.Account = ""
		}
		if s.Name != "" {
			st.Name = s.Name
		}
		if in.Conn == ConnConnected && !in.Pending {
			st.Phase, st.Until, st.Attempt, st.Enabled = s.Phase, s.Until, s.Attempt, s.Enabled
			st.AdviceCode = s.AdviceCode
		}
		// Trạng thái server chỉ còn ý nghĩa khi đang kết nối; nặng hơn local thì lấy của server
		// (vd chưa liên kết tài khoản, desktop chưa dọn — agent không tự biết được).
		// Chưa xong lần kiểm tra host đầu (vừa bật máy, Sunshine có thể chưa lên) thì chưa tin "Cần xử lý"
		// của server, trừ việc chủ máy phải làm: liên kết tài khoản, dọn desktop.
		starting := in.Host == nil && s.Account != "" && s.Phase != "dirty"
		if sl := LevelOf(s.Status); sl != "" && in.Conn == ConnConnected && severity[sl] > severity[level] && !starting {
			level, advice = sl, s.Advice
		} else if sl == LevelReady && level == LevelReady {
			// Cả hai đều sẵn sàng: server có thể vẫn có lời nhắc (chủ máy đang dùng PC, lần dọn trước còn sót).
			advice = s.Advice
		}
	}
	st.Level, st.Status, st.Advice = level, StatusText(level), advice
	return st
}

func checks(in Inputs) []Check {
	out := []Check{serverCheck(in)}
	h := in.Host
	if h == nil {
		pending := func(id, label string) Check {
			return Check{ID: id, Label: label, Level: CheckPending, Detail: "Đang kiểm tra…"}
		}
		return append(out, pending("sunshine", "Sunshine"), pending("firewall", "Windows Firewall"), pending("tailscale", "Tailscale"))
	}
	if !h.Supported {
		return append(out, Check{ID: "sunshine", Label: "Sunshine", Level: CheckSkip, Detail: "Hệ điều hành này không hỗ trợ làm máy host"})
	}
	out = append(out, sunshineCheck(h), firewallCheck(h), tailscaleCheck(h))
	if len(h.SecuritySoftware) > 0 {
		out = append(out, Check{ID: "security", Label: "Phần mềm bảo mật", Level: CheckWarn,
			Detail: "Đang chạy: " + strings.Join(h.SecuritySoftware, ", "),
			Hint:   "Nếu khách không kết nối được, thêm sunshine.exe vào danh sách cho phép của phần mềm này."})
	}
	return out
}

func serverCheck(in Inputs) Check {
	c := Check{ID: "server", Label: "Server PC Cloud"}
	if in.Pending {
		c.Level, c.Detail, c.Hint = CheckWarn, "Chờ kích hoạt", ActivationAdvice
		return c
	}
	switch in.Conn {
	case ConnConnected:
		c.Level, c.Detail = CheckOK, "Đã kết nối"
	case ConnDisconnected:
		c.Level, c.Detail = CheckFail, "Mất kết nối"
		if in.ConnError != "" {
			c.Detail += ": " + in.ConnError
		}
		c.Hint = "Không kết nối được tới server PC Cloud. Kiểm tra mạng Internet của máy."
	default:
		c.Level, c.Detail = CheckPending, "Đang kết nối…"
	}
	return c
}

func sunshineCheck(h *proto.HostStatus) Check {
	s := h.Sunshine
	c := Check{ID: "sunshine", Label: "Sunshine", Level: CheckFail}
	switch {
	case h.Stage == "disabled":
		c.Level, c.Detail = CheckSkip, "Agent được cấu hình không quản lý Sunshine"
	case h.Stage == "need_admin":
		c.Detail = "Agent thiếu quyền Administrator"
		c.Hint = "Cài lại PC Cloud Agent bằng quyền Administrator để agent tự cài và cấu hình Sunshine."
	case !s.Installed:
		c.Detail = "Chưa cài"
		if h.Error != "" {
			c.Detail = h.Error
		}
		c.Hint = "Agent đang tự cài Sunshine. Nếu lỗi kéo dài, xem sunshine-install.log trong thư mục agent."
	case !s.Running:
		c.Detail = "Service Sunshine không chạy"
		c.Hint = "Khởi động lại máy. Nếu vẫn lỗi, cài lại Sunshine."
	case !s.APIOK:
		c.Detail = "Agent không đăng nhập được Sunshine"
		if s.Error != "" {
			c.Detail += ": " + s.Error
		}
		c.Hint = "Không đổi mật khẩu Sunshine bằng tay. Nếu đã đổi, xóa sunshine_creds.dat trong thư mục agent rồi khởi động lại máy."
	case h.Stage == "error" && h.Error != "" && !strings.Contains(h.Error, "Firewall"):
		// lỗi Firewall đã có mục riêng (firewallCheck)
		c.Detail = h.Error
		c.Hint = "Xem agent.log trong thư mục agent, hoặc bấm \"Sao chép chẩn đoán\" gửi cho hỗ trợ."
		if strings.Contains(h.Error, "cũ hơn") {
			c.Hint = "Agent sẽ tự nâng cấp Sunshine. Nếu không được, cài bản Sunshine mới nhất."
		}
	default:
		c.Level = CheckOK
		c.Detail = "Đang chạy"
		if s.Version != "" {
			c.Detail = "Bản " + s.Version + " đang chạy"
		}
		if s.PairedClients > 0 {
			c.Detail += fmt.Sprintf(", %d thiết bị đã ghép nối", s.PairedClients)
		}
	}
	return c
}

func firewallCheck(h *proto.HostStatus) Check {
	f := h.Firewall
	c := Check{ID: "firewall", Label: "Windows Firewall"}
	switch {
	case h.Stage == "disabled":
		c.Level, c.Detail = CheckSkip, "Không kiểm tra (agent không quản lý Sunshine)"
	case !f.Checked:
		c.Level, c.Detail = CheckWarn, "Không đọc được trạng thái"
		if f.Error != "" {
			c.Detail += ": " + f.Error
		}
		c.Hint = "Agent cần quyền Administrator để kiểm tra Windows Firewall."
	case f.Open && h.Stage == "error" && strings.Contains(h.Error, "Firewall"):
		// Không cản stream nhưng máy cho thuê bắt buộc firewall phải bật (hostsetup.pilotFirewallError).
		c.Level, c.Detail = CheckFail, h.Error
		c.Hint = "Bật Windows Firewall cho cả ba mạng Domain, Private và Public. Agent đã thử tự bật nhưng chưa được."
	case f.Open:
		c.Level, c.Detail = CheckOK, "Cho phép kết nối stream"
		if len(f.Profiles) == 0 {
			c.Detail = "Firewall đang tắt"
		}
	default:
		c.Level, c.Detail = CheckFail, "Đang chặn port stream của Sunshine"
		if n := len(f.Blocking) + len(f.PortBlock); n > 0 {
			c.Detail += fmt.Sprintf(" (%d rule Block)", n)
		}
		c.Hint = "Mở Windows Defender Firewall, tắt các rule Block liên quan tới Sunshine hoặc port 47984-48010."
	}
	return c
}

func tailscaleCheck(h *proto.HostStatus) Check {
	t := h.Tailscale
	c := Check{ID: "tailscale", Label: "Tailscale"}
	switch {
	case !t.Installed:
		c.Level, c.Detail = CheckSkip, "Chưa cài (chỉ cần khi mạng không mở port được)"
	case t.ShieldsUp:
		c.Level, c.Detail = CheckFail, "Đang bật \"Block incoming connections\""
		c.Hint = "Mở Tailscale, tắt \"Block incoming connections\" để khách kết nối được qua Tailscale."
	case t.IP == "":
		c.Level, c.Detail = CheckWarn, "Đã cài nhưng chưa kết nối"
		if t.Error != "" {
			c.Detail += ": " + t.Error
		}
		c.Hint = "Agent sẽ tự kết nối lại Tailscale khi server yêu cầu."
	default:
		c.Level, c.Detail = CheckOK, "Đã kết nối ("+t.IP+")"
	}
	return c
}
