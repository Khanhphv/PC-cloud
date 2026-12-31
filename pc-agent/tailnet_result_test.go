package main

import (
	"errors"
	"fmt"
	"testing"

	"pc-agent/internal/hostsetup"
)

func TestTailnetResult(t *testing.T) {
	for want, got := range map[string]tailnetResult{
		"switched":  newTailnetResult(true, errors.New("không xóa được file")),
		"unchanged": newTailnetResult(false, nil),
		"busy":      newTailnetResult(false, fmt.Errorf("x: %w", hostsetup.ErrTailnetBusy)),
		"failed":    newTailnetResult(false, errors.New("x")),
	} {
		if got.Status != want {
			t.Errorf("status = %q, muốn %q", got.Status, want)
		}
	}
}
