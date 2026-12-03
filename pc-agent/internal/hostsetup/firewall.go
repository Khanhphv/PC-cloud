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
	Profiles string       `json:"profiles"`  // các profile đang bật, ngăn cách bằng dấu phẩy
	Rules    flex[fwRule] `json:"rules"`     // rule trong group pc-agent
	AppAllow flex[fwRule] `json:"app_allow"` // rule Allow inbound đang bật cho sunshine.exe, không giới hạn port
	Blocking flex[fwRule] `json:"blocking"`  // rule Block inbound đang bật cho sunshine.exe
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

	st, err := fwRead(ctx, exe)
	if err != nil {
		fs.Error = "đọc firewall: " + err.Error()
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
			if st2, err := fwRead(ctx, exe); err == nil {
				st = st2
			} else if fs.Error == "" {
				fs.Error = "đọc lại firewall: " + err.Error()
			}
		}
	}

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
	fs.Open = len(fs.Profiles) == 0 || ((fs.RulesOK || fs.AppAllow) && len(fs.Blocking) == 0)
	return fs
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
