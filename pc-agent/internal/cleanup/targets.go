package cleanup

import "strings"

// app: một launcher hoặc trình duyệt giữ đăng nhập của người dùng.
//
// Đường dẫn dưới đây theo hiểu biết chung về từng ứng dụng, không có tài liệu chính thức. Phải kiểm trên Windows thật
// khi thêm hoặc khi ứng dụng lên bản mới: docs/pilot-windows-run.md, docs/unverified-on-windows.md.
type app struct {
	label     string
	processes []string // đuôi đường dẫn file chạy, viết bằng \
	local     []string // trong %LOCALAPPDATA%
	roaming   []string // trong %APPDATA%
	steam     []string // trong thư mục cài Steam
}

var apps = []app{
	{label: "Steam", processes: []string{`\steam.exe`, `\steamwebhelper.exe`}, local: []string{"Steam"},
		steam: []string{"config/loginusers.vdf", "config/config.vdf", "config/htmlcache"}},
	{label: "Epic Games", processes: []string{`\EpicGamesLauncher.exe`, `\EpicWebHelper.exe`}, local: []string{"EpicGamesLauncher/Saved"}},
	{label: "Battle.net", processes: []string{`\Battle.net.exe`}, local: []string{"Battle.net"}, roaming: []string{"Battle.net"}},
	{label: "Riot", processes: []string{`\RiotClientServices.exe`, `\RiotClientUx.exe`, `\Riot Client.exe`, `\LeagueClient.exe`, `\LeagueClientUx.exe`},
		local: []string{"Riot Games/Riot Client/Data"}},
	{label: "EA", processes: []string{`\EADesktop.exe`, `\EALauncher.exe`}, local: []string{"Electronic Arts/EA Desktop"}},
	{label: "Ubisoft", processes: []string{`\upc.exe`, `\UbisoftConnect.exe`, `\UplayWebCore.exe`}, local: []string{"Ubisoft Game Launcher"}},
	{label: "Discord", processes: []string{`\Discord.exe`}, roaming: []string{"discord"}},
	{label: "Chrome", processes: []string{`\chrome.exe`}, local: []string{"Google/Chrome/User Data"}},
	{label: "Edge", processes: []string{`\msedge.exe`}, local: []string{"Microsoft/Edge/User Data"}},
	{label: "Cốc Cốc", processes: []string{`\CocCoc\Browser\Application\browser.exe`}, local: []string{"CocCoc/Browser/User Data"}},
	{label: "Brave", processes: []string{`\brave.exe`}, local: []string{"BraveSoftware/Brave-Browser/User Data"}},
	{label: "Opera", processes: []string{`\opera.exe`}, local: []string{"Opera Software"}, roaming: []string{"Opera Software"}},
	{label: "Firefox", processes: []string{`\firefox.exe`}, local: []string{"Mozilla/Firefox"}, roaming: []string{"Mozilla/Firefox"}},
}

// isAccountApp: launcher hoặc trình duyệt trong bảng, luôn phải đóng dù mở từ trước phiên.
func isAccountApp(path string) bool {
	path = strings.ReplaceAll(path, "/", `\`)
	for _, a := range apps {
		for _, suffix := range a.processes {
			if hasSuffixFold(path, suffix) {
				return true
			}
		}
	}
	return false
}

// appLogins đổi bảng thành đường dẫn thật. steam rỗng: máy chưa cài Steam.
func appLogins(local, roaming, steam string) []login {
	var out []login
	for _, a := range apps {
		for _, set := range []struct {
			base string
			rels []string
			late bool
		}{{local, a.local, false}, {roaming, a.roaming, false}, {steam, a.steam, true}} {
			if set.base == "" {
				continue
			}
			for _, rel := range set.rels {
				out = append(out, login{Label: a.label, Base: set.base, Rel: rel, Late: set.late})
			}
		}
	}
	return out
}
