package main

import (
	"encoding/json"
	"io"
	"os"
	"path/filepath"

	"pc-agent/internal/traystate"
)

// logTailBytes/logTailLines: phần cuối agent.log đưa vào chẩn đoán.
const (
	logTailBytes = 64 << 10
	logTailLines = 40
)

func exeDir() string {
	exe, err := os.Executable()
	if err != nil {
		return "."
	}
	return filepath.Dir(exe)
}

func statePath(dir string) string { return filepath.Join(dir, "pilot-status", "state.json") }
func logPath(dir string) string   { return filepath.Join(dir, "agent.log") }

// readState: nil nếu chưa có file hoặc file hỏng (agent chưa chạy / đang ghi dở).
func readState(path string) *traystate.State {
	b, err := os.ReadFile(path)
	if err != nil {
		return nil
	}
	var st traystate.State
	if json.Unmarshal(b, &st) != nil {
		return nil
	}
	return &st
}

// readLogTail: tối đa logTailLines dòng cuối của agent.log (chưa lọc — gọi RedactLines sau).
func readLogTail(path string) []string {
	f, err := os.Open(path)
	if err != nil {
		return nil
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil {
		return nil
	}
	partial := false
	if info.Size() > logTailBytes {
		if _, err := f.Seek(-logTailBytes, io.SeekEnd); err != nil {
			return nil
		}
		partial = true
	}
	b, err := io.ReadAll(io.LimitReader(f, logTailBytes))
	if err != nil {
		return nil
	}
	return traystate.TailLines(string(b), logTailLines, partial)
}
