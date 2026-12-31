package hostsetup

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"pc-agent/internal/proto"
)

var joinPCCloud = proto.TailscaleSetup{AuthKey: "khoa-bi-mat", LoginServer: "https://hs.pc.test"}

// fakeTailscale nhớ các lệnh đã gọi; reply trả lời theo hai từ đầu của lệnh, thiếu thì coi như thành công.
type fakeTailscale struct {
	calls []string
	reply map[string]func() (string, error)
}

func (f *fakeTailscale) run(ctx context.Context, args ...string) ([]byte, error) {
	f.calls = append(f.calls, strings.Join(args, " "))
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	for prefix, reply := range f.reply {
		if strings.HasPrefix(strings.Join(args, " "), prefix) {
			out, err := reply()
			return []byte(out), err
		}
	}
	return nil, nil
}

func says(out string) func() (string, error) { return func() (string, error) { return out, nil } }

func onForeignNetwork() *fakeTailscale {
	return &fakeTailscale{reply: map[string]func() (string, error){
		"debug prefs":   says(`{"ControlURL":"https://controlplane.tailscale.com"}`),
		"switch --list": says(`[{"id":"cu1","selected":false},{"id":"cu2","selected":true}]`),
		"status":        says(`{"BackendState":"Running","Self":{"Online":true}}`),
	}}
}

func (f *fakeTailscale) called(prefix string) (found []string) {
	for _, call := range f.calls {
		if strings.HasPrefix(call, prefix) {
			found = append(found, call)
		}
	}
	return found
}

func TestSwitchTailnetKeepsTheOldAccount(t *testing.T) {
	f := onForeignNetwork()
	journal := filepath.Join(t.TempDir(), "move")
	f.reply["login"] = func() (string, error) {
		raw, err := os.ReadFile(journal) // phải ghi trước khi rời mạng cũ
		if err != nil || strings.Contains(string(raw), "khoa-bi-mat") {
			t.Errorf("sổ chuyển mạng = %q, %v", raw, err)
		}
		return "", nil
	}
	if switched, err := switchTailnet(context.Background(), f.run, journal, joinPCCloud, "MAY-1"); err != nil || !switched {
		t.Fatal(switched, err)
	}
	if fileExists(journal) {
		t.Fatal("chuyển xong mà còn sổ")
	}
	login := f.called("login")
	if len(login) != 1 || !strings.Contains(login[0], "--login-server=https://hs.pc.test") || !strings.Contains(login[0], "--auth-key=khoa-bi-mat") {
		t.Fatalf("login = %v", login)
	}
	for _, forbidden := range []string{"logout", "up", "switch cu", "switch remove"} {
		if got := f.called(forbidden); len(got) != 0 {
			t.Fatalf("không được gọi %v", got)
		}
	}
}

func TestSwitchTailnetGoesBackWhenItFails(t *testing.T) {
	tailnetOnlineWait, tailnetOnlinePoll = 5*time.Millisecond, time.Millisecond
	t.Cleanup(func() { tailnetOnlineWait, tailnetOnlinePoll = 30*time.Second, time.Second })
	for name, broken := range map[string]map[string]func() (string, error){
		"đăng nhập lỗi": {"login": func() (string, error) { return "", errors.New("khóa khoa-bi-mat hết hạn") }},
		"không online":  {"status": says(`{"BackendState":"Running","Self":{"Online":false}}`)},
	} {
		t.Run(name, func(t *testing.T) {
			f := onForeignNetwork()
			for command, reply := range broken {
				f.reply[command] = reply
			}
			journal := filepath.Join(t.TempDir(), "move")
			switched, err := switchTailnet(context.Background(), f.run, journal, joinPCCloud, "MAY-1")
			if switched || fileExists(journal) || err == nil || strings.Contains(err.Error(), "khoa-bi-mat") {
				t.Fatalf("err = %v (phải có lỗi và không lộ khóa)", err)
			}
			if back := f.called("switch cu"); len(back) != 1 || back[0] != "switch cu2" {
				t.Fatalf("quay lại = %v, muốn đúng tài khoản đang dùng", back)
			}
		})
	}
}

// Agent dừng giữa chừng: ctx đã hủy nhưng máy vẫn phải về mạng cũ.
func TestSwitchTailnetGoesBackWhenTheAgentStops(t *testing.T) {
	ctx, stop := context.WithCancel(context.Background())
	f := onForeignNetwork()
	f.reply["login"] = func() (string, error) { stop(); return "", ctx.Err() }
	restored := false
	f.reply["switch cu2"] = func() (string, error) { restored = true; return "", nil }
	if _, err := switchTailnet(ctx, f.run, filepath.Join(t.TempDir(), "move"), joinPCCloud, "MAY-1"); err == nil || !restored {
		t.Fatalf("err = %v, về mạng cũ = %v", err, restored)
	}
}

func TestSwitchTailnetLeavesTheMachineAlone(t *testing.T) {
	cases := map[string]struct {
		setup  proto.TailscaleSetup
		change map[string]func() (string, error)
		fails  bool
	}{
		"đã ở mạng PC Cloud":            {setup: joinPCCloud, change: map[string]func() (string, error){"debug prefs": says(`{"ControlURL":"https://hs.pc.test:8443"}`)}},
		"không đọc được tài khoản":      {setup: joinPCCloud, change: map[string]func() (string, error){"switch --list": says("unknown flag")}, fails: true},
		"không có tài khoản đang dùng":  {setup: joinPCCloud, change: map[string]func() (string, error){"switch --list": says(`[{"id":"cu1"}]`)}, fails: true},
		"server không gửi khóa":         {setup: proto.TailscaleSetup{LoginServer: "https://hs.pc.test"}, fails: true},
		"server không gửi địa chỉ mạng": {setup: proto.TailscaleSetup{AuthKey: "k"}, fails: true},
	}
	for name, c := range cases {
		t.Run(name, func(t *testing.T) {
			f := onForeignNetwork()
			for command, reply := range c.change {
				f.reply[command] = reply
			}
			journal := filepath.Join(t.TempDir(), "move")
			if switched, err := switchTailnet(context.Background(), f.run, journal, c.setup, "MAY-1"); switched || (err != nil) != c.fails {
				t.Fatalf("switched = %v, err = %v", switched, err)
			}
			if fileExists(journal) {
				t.Fatal("không chuyển mà vẫn ghi sổ")
			}
			if login := f.called("login"); len(login) != 0 {
				t.Fatalf("vẫn đăng nhập: %v", login)
			}
		})
	}
}

// Tailscale chủ máy tự cài, bản dưới 1.96: không có --json, chỉ có bảng.
func TestSwitchTailnetReadsTheAccountTableOfOldVersions(t *testing.T) {
	for name, table := range map[string]string{
		"có tài khoản đang dùng": "ID    Tailnet      Account\ncu1   a.ts.net     a@x.com\ncu2   Nhà của tôi  b@x.com*\n",
		"không có":               "ID    Tailnet   Account\ncu1   a.ts.net  a@x.com\n",
	} {
		f := onForeignNetwork()
		f.reply["switch --list"] = says(table)
		switched, err := switchTailnet(context.Background(), f.run, filepath.Join(t.TempDir(), "move"), joinPCCloud, "MAY-1")
		if want := name != "không có"; switched != want || (err == nil) != want {
			t.Fatalf("%s: switched = %v, err = %v", name, switched, err)
		}
	}
}

// Agent bị tắt giữa lúc chuyển: lần chạy sau đọc sổ rồi đưa máy về một mạng dùng được.
func TestRecoverTailnet(t *testing.T) {
	tailnetOnlineWait, tailnetOnlinePoll = 5*time.Millisecond, time.Millisecond
	t.Cleanup(func() { tailnetOnlineWait, tailnetOnlinePoll = 30*time.Second, time.Second })
	const none, onCloud = `[{"id":"cu2","selected":false}]`, `[{"id":"cu2","selected":false},{"id":"moi","selected":true}]`
	cloud := says(`{"ControlURL":"https://hs.pc.test"}`)
	offline := says(`{"BackendState":"NeedsLogin","Self":{"Online":false}}`)
	broken := func() (string, error) { return "", errors.New("chưa chạy") }
	cases := map[string]struct {
		journal string
		change  map[string]func() (string, error)
		joined  bool
		back    bool // gọi switch cu2
		keep    bool // giữ sổ để thử lại
	}{
		"không có gì dở dang":          {},
		"đang ở hồ sơ trống":           {journal: "move", change: map[string]func() (string, error){"switch --list": says(none)}, back: true},
		"đã vào mạng PC Cloud":         {journal: "move", change: map[string]func() (string, error){"switch --list": says(onCloud), "debug prefs": cloud}, joined: true},
		"vào PC Cloud mà không online": {journal: "move", change: map[string]func() (string, error){"switch --list": says(onCloud), "debug prefs": cloud, "status": offline}, back: true},
		"chủ máy đã chọn mạng khác":    {journal: "move"},
		"tài khoản cũ đã bị xóa":       {journal: "move", change: map[string]func() (string, error){"switch --list": says(`[]`)}},
		"chưa quay lại được":           {journal: "move", change: map[string]func() (string, error){"switch --list": says(none), "switch cu2": broken}, back: true, keep: true},
		"Tailscale chưa chạy":          {journal: "move", change: map[string]func() (string, error){"switch": broken}, keep: true},
		"sổ hỏng":                      {journal: "rác"},
	}
	for name, c := range cases {
		t.Run(name, func(t *testing.T) {
			path := filepath.Join(t.TempDir(), "move")
			if c.journal != "" {
				content := c.journal
				if content == "move" {
					content = `{"old":"cu2","server":"https://hs.pc.test"}`
				}
				if err := os.WriteFile(path, []byte(content), 0o600); err != nil {
					t.Fatal(err)
				}
			}
			f := onForeignNetwork()
			if replacement := c.change["switch"]; replacement != nil {
				delete(f.reply, "switch --list")
			}
			for command, reply := range c.change {
				f.reply[command] = reply
			}
			if joined := recoverTailnet(context.Background(), f.run, path); joined != c.joined {
				t.Fatalf("joined = %v", joined)
			}
			if back := len(f.called("switch cu2")) == 1; back != c.back {
				t.Fatalf("quay lại = %v, lệnh: %v", back, f.calls)
			}
			if fileExists(path) != c.keep {
				t.Fatalf("còn sổ = %v", fileExists(path))
			}
			if c.journal == "" && len(f.calls) != 0 {
				t.Fatalf("không có gì dở dang mà vẫn gọi %v", f.calls)
			}
		})
	}
}

// Chạy bằng Tailscale và Headscale thật, do pc-client/tests/network/start.sh gọi: IT_TAILSCALE là lệnh tailscale kèm
// --socket, IT_KEY và IT_SERVER là khóa và địa chỉ mạng muốn vào, IT_FAILS=1 nếu phải hỏng. IT_JOURNAL: thử khôi phục.
func TestSwitchTailnetIT(t *testing.T) {
	command := strings.Fields(os.Getenv("IT_TAILSCALE"))
	if len(command) == 0 {
		t.Skip("chỉ chạy trong IT mạng")
	}
	cli := tailscaleCLI(command[0])
	run := func(ctx context.Context, args ...string) ([]byte, error) {
		return cli(ctx, append(append([]string{}, command[1:]...), args...)...)
	}
	if journal := os.Getenv("IT_JOURNAL"); journal != "" { // lần chuyển trước bị ngắt giữa chừng
		if recoverTailnet(context.Background(), run, journal) || fileExists(journal) {
			t.Fatal("chưa khôi phục xong")
		}
		return
	}
	setup := proto.TailscaleSetup{AuthKey: os.Getenv("IT_KEY"), LoginServer: os.Getenv("IT_SERVER")}
	switched, err := switchTailnet(context.Background(), run, filepath.Join(t.TempDir(), "move"), setup, "PC-IT")
	t.Log("kết quả: ", switched, err)
	if (err != nil) != (os.Getenv("IT_FAILS") == "1") {
		t.Fatalf("err = %v", err)
	}
}
