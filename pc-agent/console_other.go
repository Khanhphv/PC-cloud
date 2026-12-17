//go:build !windows

package main

import (
	"io"
	"os"
	"os/exec"
)

func setupConsole() io.Writer { return os.Stdout }

func hideChild(*exec.Cmd) {}
