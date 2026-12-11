package hostsetup

import "testing"

func TestDetectSecuritySoftware(t *testing.T) {
	cases := []struct {
		name  string
		procs []string
		want  []string
	}{
		{"không có gì khớp", []string{"explorer", "chrome", "sunshine"}, nil},
		{"khớp 1, có .exe và không phân biệt hoa thường", []string{"explorer", "AVP.exe", "chrome"}, []string{"Kaspersky"}},
		{"nhiều tiến trình cùng 1 hãng chỉ báo 1 lần", []string{"bdagent", "vsserv", "explorer"}, []string{"Bitdefender"}},
		{"nhiều hãng, giữ đúng thứ tự gặp lần đầu", []string{"ekrn", "avastui", "egui"}, []string{"ESET", "Avast"}},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			got := detectSecuritySoftware(c.procs)
			if len(got) != len(c.want) {
				t.Fatalf("got %v, want %v", got, c.want)
			}
			for i := range got {
				if got[i] != c.want[i] {
					t.Fatalf("got %v, want %v", got, c.want)
				}
			}
		})
	}
}
