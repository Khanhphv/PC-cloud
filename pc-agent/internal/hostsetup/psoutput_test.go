package hostsetup

import (
	"errors"
	"strings"
	"testing"
)

func TestPSError(t *testing.T) {
	run := errors.New("exit status 1")
	progress := `<Obj S="progress" RefId="0"><TN RefId="0"><T>System.Management.Automation.PSCustomObject</T><T>System.Object</T></TN><MS><I64 N="SourceId">1</I64><PR N="Record"><AV>Preparing modules for first use.</AV><AI>0</AI></PR></MS></Obj>`
	clixml := "#< CLIXML\r\n" + `<Objs Version="1.1.0.1" xmlns="http://schemas.microsoft.com/powershell/2004/04">` +
		strings.Repeat(progress, 3) +
		`<S S="Error">Every Windows Firewall profile must be enabled for pilot_x000D__x000A_</S>` +
		`<S S="Error">At line:5 char:5 &amp; more_x000D__x000A_</S></Objs>`

	cases := []struct{ name, stderr, want string }{
		// Ca F-20 2026-12-25: phần progress đứng trước chiếm hết 300 ký tự, log mất câu lỗi thật.
		{"CLIXML có progress đứng trước", clixml, "exit status 1: Every Windows Firewall profile must be enabled for pilot At line:5 char:5 & more"},
		{"chữ thường", "Access is denied.\r\n", "exit status 1: Access is denied."},
		{"CLIXML chỉ có progress", "#< CLIXML\r\n<Objs>" + progress + "</Objs>", "exit status 1"},
		{"không có stderr", "", "exit status 1"},
	}
	for _, c := range cases {
		err := PSError(run, c.stderr)
		if err.Error() != c.want {
			t.Errorf("%s: %q, muốn %q", c.name, err, c.want)
		}
		if !errors.Is(err, run) {
			t.Errorf("%s: mất lỗi gốc", c.name)
		}
	}
	if got := PSError(run, strings.Repeat("ế", 5000)).Error(); len([]rune(got)) > 600 || !strings.HasSuffix(got, "ế...") {
		t.Errorf("lỗi dài phải cắt theo ký tự, got %d ký tự", len([]rune(got)))
	}
}
