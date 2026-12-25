// Package proto định nghĩa các message trao đổi giữa agent và server.
package proto

import "encoding/json"

// Các loại message agent -> server
const (
	TypeHello    = "hello"     // thông tin cố định, gửi khi kết nối
	TypeMetrics  = "metrics"   // chỉ số realtime, gửi định kỳ
	TypeNetwork  = "network"   // kết quả test mạng (STUN + speedtest)
	TypeAgentLog = "agent.log" // dòng log chi tiết (giai đoạn dev, gửi theo lô) — xem CLAUDE.md
)

// Các lệnh server -> agent (v0 chỉ có lệnh đọc, không điều khiển máy)
const (
	CmdNetworkTest = "network.test"
)

// Quản lý host (Sunshine + Tailscale)
const (
	TypeHostStatus = "host.status" // agent -> server: trạng thái Sunshine/Tailscale
	TypePairResult = "sunshine.pair.result"

	CmdHostRefresh    = "host.refresh"    // server -> agent: kiểm tra/cài/cấu hình lại ngay
	CmdSunshinePair   = "sunshine.pair"   // server -> agent: nhập PIN Moonlight
	CmdTailscaleSetup = "tailscale.setup" // server -> agent: cài + join Tailscale
)

// Envelope là khung chung cho mọi message.
type Envelope struct {
	Type    string          `json:"type"`
	AgentID string          `json:"agent_id"`
	TS      int64           `json:"ts"` // unix seconds, theo đồng hồ agent
	Data    json.RawMessage `json:"data,omitempty"`
}

// Command: server -> agent. Data tùy theo loại lệnh.
type Command struct {
	Type string          `json:"type"`
	Data json.RawMessage `json:"data,omitempty"`
}

// ---------- hello ----------

type Hello struct {
	CanUpdate    bool          `json:"can_update,omitempty"`
	AgentVersion string        `json:"agent_version"`
	Machine      MachineInfo   `json:"machine"`
	GPUs         []GPUInfo     `json:"gpus"`
	Displays     []DisplayInfo `json:"displays"`
	LocalIPs     []string      `json:"local_ips"`
}

type MachineInfo struct {
	Hostname        string     `json:"hostname"`
	OS              string     `json:"os"`
	Platform        string     `json:"platform"`
	PlatformVersion string     `json:"platform_version"`
	Arch            string     `json:"arch"`
	CPUModel        string     `json:"cpu_model"`
	CPUCores        int        `json:"cpu_cores"`
	CPUThreads      int        `json:"cpu_threads"`
	RAMTotalMB      uint64     `json:"ram_total_mb"`
	Disks           []DiskInfo `json:"disks"`
	BootTime        uint64     `json:"boot_time"`
}

type DiskInfo struct {
	Mount   string  `json:"mount"`
	TotalGB float64 `json:"total_gb"`
	FreeGB  float64 `json:"free_gb"`
}

type GPUInfo struct {
	Index         int    `json:"index"`
	Name          string `json:"name"`
	Vendor        string `json:"vendor"` // NVIDIA / AMD / Intel / Virtual / Unknown
	DriverVersion string `json:"driver_version"`
	VRAMMB        uint64 `json:"vram_mb"`
	Encoder       string `json:"encoder"` // NVENC / AMF / QuickSync / none (suy ra theo hãng)
	Source        string `json:"source"`  // nvidia-smi / wmi
}

type DisplayInfo struct {
	Adapter   string `json:"adapter"`
	Width     int    `json:"width"`
	Height    int    `json:"height"`
	RefreshHz int    `json:"refresh_hz"`
}

// ---------- metrics ----------

type Metrics struct {
	IntervalSec int         `json:"interval_sec"`
	CPUPct      float64     `json:"cpu_pct"`
	RAMPct      float64     `json:"ram_pct"`
	RAMUsedMB   uint64      `json:"ram_used_mb"`
	GPUs        []GPUMetric `json:"gpus,omitempty"`
	IdleSec     int64       `json:"idle_sec"` // -1 = không đo được
	NetRxKbps   float64     `json:"net_rx_kbps"`
	NetTxKbps   float64     `json:"net_tx_kbps"`
	// RTT tới server đo bằng WebSocket ping (tầng TCP). -1 = chưa có số liệu.
	RTTAvgMs  float64 `json:"rtt_avg_ms"`
	RTTMaxMs  float64 `json:"rtt_max_ms"`
	JitterMs  float64 `json:"jitter_ms"`
	PingLoss  float64 `json:"ping_loss_pct"`
	PingCount int     `json:"ping_count"`
}

type GPUMetric struct {
	Index       int     `json:"index"`
	UtilPct     float64 `json:"util_pct"`
	TempC       float64 `json:"temp_c"`
	VRAMUsedMB  uint64  `json:"vram_used_mb"`
	EncSessions int     `json:"enc_sessions"`
}

// ---------- network test ----------

type NetworkTest struct {
	Trigger  string   `json:"trigger"` // schedule / startup / server
	LocalIPs []string `json:"local_ips"`

	// STUN
	PublicIP    string   `json:"public_ip"`
	NATMapping  string   `json:"nat_mapping"` // xem collect.STUNProbe
	MappedAddrs []string `json:"mapped_addrs"`
	PortKept    bool     `json:"port_preserved"`
	STUNError   string   `json:"stun_error,omitempty"`

	// Speedtest
	ISP            string  `json:"isp"`
	SpeedtestHost  string  `json:"speedtest_host"`
	DownMbps       float64 `json:"down_mbps"`
	UpMbps         float64 `json:"up_mbps"`
	PingMs         float64 `json:"ping_ms"`
	JitterMs       float64 `json:"jitter_ms"`
	SpeedtestError string  `json:"speedtest_error,omitempty"`

	DurationSec float64 `json:"duration_sec"`
}

// ---------- host (Sunshine / Tailscale) ----------

type HostStatus struct {
	Supported        bool            `json:"supported"` // false nếu không phải Windows
	Elevated         bool            `json:"elevated"`  // agent có quyền admin không (cần để cài)
	Hostname         string          `json:"hostname"`
	LanIPs           []string        `json:"lan_ips"`
	Stage            string          `json:"stage"` // ready / need_admin / error / unsupported / disabled
	Error            string          `json:"error,omitempty"`
	Sunshine         SunshineStatus  `json:"sunshine"`
	Tailscale        TailscaleStatus `json:"tailscale"`
	Firewall         FirewallStatus  `json:"firewall"`
	SecuritySoftware []string        `json:"security_software,omitempty"` // tên phần mềm antivirus/bảo mật bên thứ 3 phổ biến phát hiện đang chạy (chỉ cảnh báo, agent không chặn/sửa được)
}

type SunshineStatus struct {
	Installed     bool   `json:"installed"`
	Running       bool   `json:"running"`
	APIOK         bool   `json:"api_ok"` // đăng nhập được API nội bộ bằng tài khoản agent quản lý
	Version       string `json:"version"`
	Service       string `json:"service"`
	Port          int    `json:"port"` // port gốc, mặc định 47989
	UPnP          bool   `json:"upnp"`
	Encoder       string `json:"encoder"`
	PairedClients int    `json:"paired_clients"`
	Error         string `json:"error,omitempty"`
}

type TailscaleStatus struct {
	Installed        bool     `json:"installed"`
	IP               string   `json:"ip"`
	ControlURL       string   `json:"control_url,omitempty"`       // server điều phối đang dùng (Headscale của PC Cloud hay mạng khác); rỗng = không đọc được
	ShieldsUp        bool     `json:"shields_up,omitempty"`        // "Block incoming connections" bật trên host — chặn cả Moonlight nối vào qua Tailscale. CHƯA KIỂM CHỨNG cách đọc, xem CLAUDE.md
	SuspiciousRoutes []string `json:"suspicious_routes,omitempty"` // peer khác trong tailnet advertise route đè lên dải CGNAT 100.64.0.0/10 — nghi vấn subnet route lạ, không phải lỗi của host này
	Error            string   `json:"error,omitempty"`
}

// FirewallStatus: Windows Firewall có cho Moonlight đi vào các port stream của Sunshine không.
type FirewallStatus struct {
	Checked   bool     `json:"checked"`              // đọc được trạng thái firewall
	Profiles  []string `json:"profiles,omitempty"`   // các profile đang bật firewall (Domain/Private/Public)
	RulesOK   bool     `json:"rules_ok"`             // rule allow của agent (group "pc-agent") đúng port + đúng sunshine.exe
	AppAllow  bool     `json:"app_allow"`            // có rule allow sunshine.exe mọi port (thường do bộ cài Sunshine tạo)
	TCP       []int    `json:"tcp,omitempty"`        // port TCP cần mở (tính từ port gốc của Sunshine)
	UDP       []int    `json:"udp,omitempty"`        // port UDP cần mở
	Blocking  []string `json:"blocking,omitempty"`   // rule Block inbound đang bật nhắm trực tiếp vào sunshine.exe
	PortBlock []string `json:"port_block,omitempty"` // rule Block inbound đang bật theo port, không gắn sunshine.exe (vd. GPO/rule hệ thống) — agent chỉ phát hiện, không tự tắt
	Open      bool     `json:"open"`                 // firewall không cản Moonlight: tắt hẳn, hoặc (RulesOK/AppAllow) và không còn rule chặn (Blocking/PortBlock đều rỗng)
	Error     string   `json:"error,omitempty"`
}

type PairRequest struct {
	AttemptID string `json:"attempt_id,omitempty"`
	ReqID     string `json:"req_id"`
	PIN       string `json:"pin"`
	Name      string `json:"name"`
}

type PairResult struct {
	ReqID string `json:"req_id"`
	OK    bool   `json:"ok"`
	Error string `json:"error,omitempty"`
}

type TailscaleSetup struct {
	AuthKey     string `json:"auth_key"`
	LoginServer string `json:"login_server,omitempty"` // trống = Tailscale chính hãng; điền URL nếu dùng Headscale
}

// ---------- agent.log ----------

// AgentLog: lô dòng log (đã ghi ra console/agent.log) gửi lên server để giám sát tập trung
// trong giai đoạn phát triển. Dòng chứa thông tin nhạy cảm (mật khẩu quản trị Sunshine) bị lọc
// bỏ trước khi vào đây — xem agent: sensitiveLogLine.
type AgentLog struct {
	Lines []string `json:"lines"`
}
