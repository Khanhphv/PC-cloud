//go:build !windows

package hostsetup

import (
	"context"
	"errors"
	"os/exec"
)

// Ngoài Windows: chỉ báo cáo "unsupported".
func platSupported() bool                                     { return false }
func isElevated() bool                                        { return false }
func sunshinePaths() (string, string)                         { return "", "" }
func tailscaleExe() string                                    { return "" }
func sunshineService() (string, bool, bool)                   { return "", false, false }
func restartService(context.Context, string) error            { return errors.New("unsupported") }
func fileVersion(string) string                               { return "" }
func runMSI(context.Context, string, string, ...string) error { return errors.New("unsupported") }
func hideWindow(*exec.Cmd)                                    {}
func protect(b []byte) ([]byte, error)                        { return nil, errors.New("unsupported") }
func unprotect(b []byte) ([]byte, error)                      { return nil, errors.New("unsupported") }

func fwRead(context.Context, string, []int, []int) (fwState, error) {
	return fwState{}, errors.New("unsupported")
}
func fwApply(context.Context, string, []int, []int) error { return errors.New("unsupported") }
func fwEnable(context.Context) error                      { return errors.New("unsupported") }
func fwDisable(context.Context, []string) error           { return errors.New("unsupported") }

func runningProcessNames(context.Context) ([]string, error) { return nil, errors.New("unsupported") }

func PilotNetworkGate(context.Context, int64) error   { return errors.New("unsupported") }
func StartPilotRecoveryService(context.Context) error { return errors.New("unsupported") }
