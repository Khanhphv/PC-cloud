//go:build windows

package hostsetup

import (
	"context"
	"strings"
	"time"
)

const psListProcesses = `
$ErrorActionPreference = 'SilentlyContinue'
(Get-Process | Select-Object -ExpandProperty ProcessName) -join ','
`

func runningProcessNames(ctx context.Context) ([]string, error) {
	out, err := runPS(ctx, 15*time.Second, psListProcesses)
	if err != nil {
		return nil, err
	}
	var names []string
	for _, n := range strings.Split(strings.TrimSpace(string(out)), ",") {
		if n = strings.TrimSpace(n); n != "" {
			names = append(names, n)
		}
	}
	return names, nil
}
