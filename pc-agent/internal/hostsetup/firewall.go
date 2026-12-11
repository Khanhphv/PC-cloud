package hostsetup

import (
	"context"
	"encoding/json"
	"log"
	"slices"
	"strconv"
	"strings"

	"pc-agent/internal/proto"
)

// fwGroup: mọi rule do agent tạo đều nằm trong group này, để tìm/xóa/tạo lại cho gọn
// mà không đụng tới rule của người dùng hay của bộ cài Sunshine.
const fwGroup = "pc-agent"

// sunshinePorts tính các port stream Moonlight cần đi vào, từ port gốc P của Sunshine (mặc định 47989):
//   - TCP: P-5 (HTTPS pair), P (HTTP), P+21 (RTSP)
//   - UDP: P+9, P+10, P+11 (video/control/audio), P+13 (mic), P+21 (RTSP)
//
// KHÔNG mở P+1 (web UI quản trị): web UI chỉ dùng từ chính máy host.
func sunshinePorts(base int) (tcp, udp []int) {
	if base <= 0 {
		base = defaultPort
	}
	return []int{base - 5, base, base + 21}, []int{base + 9, base + 10, base + 11, base + 13, base + 21}
}

// fwRule: 1 rule đọc được từ Windows Firewall (các trường để dạng chuỗi như PowerShell trả về).
type fwRule struct {
	ID      string `json:"id"`   // Name (định danh duy nhất của rule)
	Name    string `json:"name"` // DisplayName
	Enabled string `json:"enabled"`
	Action  string `json:"action"`
	Dir     string `json:"dir"`
	Proto   string `json:"proto"`
	Ports   string `json:"ports"` // "47984,47989,48010" hoặc "Any"
	Program string `json:"program"`
}

// fwState: ảnh chụp những gì liên quan tới Sunshine trong Windows Firewall.
type fwState struct {
	ServiceRunning bool         `json:"service_running"` // dịch vụ Windows Firewall (MpsSvc) có đang chạy không — false thì mọi trường dưới đây KHÔNG tin được (rỗng do không đọc được, không phải do không chặn gì)
	Profiles       string       `json:"profiles"`        // các profile đang bật, ngăn cách bằng dấu phẩy
	Rules          flex[fwRule] `json:"rules"`           // rule trong group pc-agent
	AppAllow       flex[fwRule] `json:"app_allow"`       // rule Allow inbound đang bật cho sunshine.exe, không giới hạn port
	Blocking       flex[fwRule] `json:"blocking"`        // rule Block inbound đang bật cho sunshine.exe
	PortBlock      flex[fwRule] `json:"port_block"`      // rule Block inbound đang bật theo port trùng cổng Sunshine, KHÔNG gắn sunshine.exe (vd. GPO/rule hệ thống)
}

// flex đọc được cả mảng JSON lẫn dạng {"value":[...],"Count":n} mà Windows PowerShell 5.1
// đôi khi sinh ra khi ConvertTo-Json một mảng.
type flex[T any] []T

func (f *flex[T]) UnmarshalJSON(b []byte) error {
	var arr []T
	if err := json.Unmarshal(b, &arr); err == nil {
		*f = arr
		return nil
	}
	var wrap struct {
		Value []T `json:"value"`
	}
	if err := json.Unmarshal(b, &wrap); err == nil && wrap.Value != nil {
		*f = wrap.Value
		return nil
	}
	var one T // PowerShell có thể trả 1 object thay vì mảng 1 phần tử
	if err := json.Unmarshal(b, &one); err != nil {
		return err
	}
	*f = []T{one}
	return nil
}

// firewall kiểm tra Windows Firewall cho các port stream của Sunshine.
// fix=true (mode auto + có quyền admin): tạo lại rule của agent nếu thiếu/sai,
// và TẮT (không xóa) các rule Block đang chặn sunshine.exe — thường do người dùng bấm
// "Cancel" ở hộp thoại firewall lúc Sunshine chạy lần đầu. Tắt thì bật lại được trong wf.msc.
func firewall(ctx context.Context, basePort int, fix bool) proto.FirewallStatus {
	tcp, udp := sunshinePorts(basePort)
	exe, _ := sunshinePaths()
	fs := proto.FirewallStatus{TCP: tcp, UDP: udp}

	st, err := fwRead(ctx, exe, tcp, udp)
	if err != nil {
		fs.Error = "đọc firewall: " + err.Error()
		return fs
	}
	if ok, msg := firewallReadOK(st); !ok {
		// Dịch vụ MpsSvc tắt: các lệnh Get-NetFirewall* trả rỗng thay vì lỗi, trước đây
		// bị hiểu nhầm thành "không có rule nào chặn" -> Open=true sai. Coi như không đọc
		// được (giống nhánh lỗi ở trên), không tự tạo/tắt rule gì (cũng sẽ thất bại).
		fs.Error = msg
		return fs
	}
	if fix {
		changed := false
		if !rulesMatch(st.Rules, exe, tcp, udp) {
			log.Printf("firewall: tạo lại rule group %q (TCP %v, UDP %v)", fwGroup, tcp, udp)
			if err := fwApply(ctx, exe, tcp, udp); err != nil {
				fs.Error = "tạo rule firewall: " + err.Error()
			}
			changed = true
		}
		if len(st.Blocking) > 0 {
			ids := make([]string, 0, len(st.Blocking))
			for _, r := range st.Blocking {
				ids = append(ids, r.ID)
				log.Printf("firewall: tắt rule đang chặn sunshine.exe: %q (%s)", r.Name, r.Proto)
			}
			if err := fwDisable(ctx, ids); err != nil && fs.Error == "" {
				fs.Error = "tắt rule chặn sunshine.exe: " + err.Error()
			}
			changed = true
		}
		if changed {
			if st2, err := fwRead(ctx, exe, tcp, udp); err == nil {
				st = st2
			} else if fs.Error == "" {
				fs.Error = "đọc lại firewall: " + err.Error()
			}
		}
	}
	// Rule Block theo port không gắn sunshine.exe (vd. GPO/rule hệ thống): chỉ phát hiện + log,
	// không tự tắt — khác rule gắn trực tiếp sunshine.exe (thường chỉ do người dùng bấm "Cancel"
	// ở hộp thoại lúc Sunshine chạy lần đầu, tắt an toàn hơn).
	for _, r := range st.PortBlock {
		log.Printf("firewall: rule Block theo port trùng cổng Sunshine, không gắn sunshine.exe (cần admin tự kiểm tra, agent không tự tắt): %q (%s, port %s, program %s)",
			r.Name, r.Proto, r.Ports, r.Program)
	}

	summarizeFirewall(&fs, st, exe, tcp, udp)
	return fs
}

// summarizeFirewall điền fs từ st (đã đọc) — tách riêng khỏi I/O (PowerShell) để test được thuần Go.
func summarizeFirewall(fs *proto.FirewallStatus, st fwState, exe string, tcp, udp []int) {
	fs.Checked = true
	for _, p := range strings.Split(st.Profiles, ",") {
		if p = strings.TrimSpace(p); p != "" {
			fs.Profiles = append(fs.Profiles, p)
		}
	}
	fs.RulesOK = rulesMatch(st.Rules, exe, tcp, udp)
	fs.AppAllow = len(st.AppAllow) > 0
	for _, r := range st.Blocking {
		fs.Blocking = append(fs.Blocking, r.Name+" ("+r.Proto+")")
	}
	for _, r := range st.PortBlock {
		prog := r.Program
		if prog == "" || prog == "*" || prog == "Any" {
			prog = "không gắn chương trình"
		}
		fs.PortBlock = append(fs.PortBlock, r.Name+" ("+r.Proto+", "+prog+")")
	}
	fs.Open = len(fs.Profiles) == 0 || ((fs.RulesOK || fs.AppAllow) && len(fs.Blocking) == 0 && len(fs.PortBlock) == 0)
}

// firewallReadOK: dịch vụ Windows Firewall (MpsSvc) không chạy thì không tin được bất cứ
// trường nào khác trong st — tách riêng để test được không cần PowerShell.
func firewallReadOK(st fwState) (ok bool, errMsg string) {
	if !st.ServiceRunning {
		return false, "dịch vụ Windows Firewall (MpsSvc) không chạy — không xác định được có chặn Moonlight hay không"
	}
	return true, ""
}

// rulesMatch: group pc-agent có đúng 2 rule (TCP + UDP), đang bật, Allow inbound,
// gắn đúng sunshine.exe và đúng bộ port. Lệch bất kỳ điểm nào thì tạo lại cả group.
func rulesMatch(rules []fwRule, exe string, tcp, udp []int) bool {
	if len(rules) != 2 {
		return false
	}
	want := map[string][]int{"TCP": tcp, "UDP": udp}
	for _, r := range rules {
		ports, ok := want[strings.ToUpper(r.Proto)]
		if !ok || r.Enabled != "True" || r.Action != "Allow" || r.Dir != "Inbound" ||
			!strings.EqualFold(r.Program, exe) || !samePorts(r.Ports, ports) {
			return false
		}
		delete(want, strings.ToUpper(r.Proto))
	}
	return len(want) == 0
}

func samePorts(got string, want []int) bool {
	var g []int
	for _, s := range strings.Split(got, ",") {
		n, err := strconv.Atoi(strings.TrimSpace(s))
		if err != nil {
			return false // "Any" hoặc dải "a-b": không phải rule do agent tạo
		}
		g = append(g, n)
	}
	w := slices.Clone(want)
	slices.Sort(g)
	slices.Sort(w)
	return slices.Equal(g, w)
}

func joinInts(v []int) string {
	s := make([]string, len(v))
	for i, n := range v {
		s[i] = strconv.Itoa(n)
	}
	return strings.Join(s, ",")
}
