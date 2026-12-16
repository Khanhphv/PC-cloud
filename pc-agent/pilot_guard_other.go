//go:build !windows

package main

import (
	"context"
	"errors"
)

func withPilotLock(fn func() error) error { return fn() }
func schedulePilotExpiry(context.Context, pilotGuard) error {
	return errors.New("pilot expiry requires Windows")
}
