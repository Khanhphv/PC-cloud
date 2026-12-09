package hostsetup

import (
	"strings"
	"testing"
)

func TestSunshineUUID(t *testing.T) {
	for data, want := range map[string]string{`<root status_code="200"><uniqueid>host-a</uniqueid></root>`: "host-a", `<root status_code="503"><uniqueid>a</uniqueid></root>`: "", "<root>": "", "": ""} {
		if got := sunshineUUID(strings.NewReader(data)); got != want {
			t.Errorf("got %q want %q", got, want)
		}
	}
}
