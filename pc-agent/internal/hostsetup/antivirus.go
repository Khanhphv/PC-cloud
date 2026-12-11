// Cảnh báo (không chặn/sửa được) khi có phần mềm antivirus/bảo mật bên thứ 3 đang chạy:
// các phần mềm này thường có firewall riêng, độc lập Windows Firewall, nên dù agent báo
// Windows Firewall "mở" vẫn có thể bị chặn ở tầng này — để người dùng biết mà tự kiểm tra.
package hostsetup

import "strings"

// avSignatures: tên tiến trình (không có ".exe", so khớp không phân biệt hoa/thường) của các
// phần mềm antivirus/bảo mật bên thứ 3 phổ biến -> tên hiển thị. Không đầy đủ, chỉ các hãng
// thường gặp; bỏ sót thì agent im lặng, không coi là lỗi.
var avSignatures = map[string]string{
	"avastsvc":       "Avast",
	"avastui":        "Avast",
	"avgsvc":         "AVG",
	"avguard":        "Avira",
	"avgnt":          "Avira",
	"bdagent":        "Bitdefender",
	"vsserv":         "Bitdefender",
	"ekrn":           "ESET",
	"egui":           "ESET",
	"mbam":           "Malwarebytes",
	"mbamservice":    "Malwarebytes",
	"ccsvchst":       "Norton/Symantec",
	"nortonsecurity": "Norton",
	"avp":            "Kaspersky",
	"kavfs":          "Kaspersky",
	"mcshield":       "McAfee",
	"mfemms":         "McAfee",
	"sophoshealth":   "Sophos",
	"savservice":     "Sophos",
	"wrsa":           "Webroot",
	"cfp":            "Comodo Firewall",
	"zlclient":       "ZoneAlarm",
	"tmbmsrv":        "Trend Micro",
	"pccntmon":       "Trend Micro",
}

// detectSecuritySoftware so khớp danh sách tên tiến trình đang chạy (có hoặc không ".exe")
// với avSignatures, trả tên hiển thị không trùng, theo thứ tự gặp trong procs.
func detectSecuritySoftware(procs []string) []string {
	seen := map[string]bool{}
	var out []string
	for _, p := range procs {
		name := strings.ToLower(strings.TrimSuffix(strings.TrimSpace(p), ".exe"))
		disp, ok := avSignatures[name]
		if !ok || seen[disp] {
			continue
		}
		seen[disp] = true
		out = append(out, disp)
	}
	return out
}
