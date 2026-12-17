//go:build !windows

package main

import "errors"

func runTray() error { return errors.New("chỉ hỗ trợ Windows") }
