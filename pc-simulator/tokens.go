package main

import (
	"encoding/json"
	"fmt"
	"os"
)

// Server không còn token agent dùng chung (2026-12-18): mỗi máy cần token riêng. File -tokens là
// JSON {agent_id: token} do `node dist/src/issue-agent-token.js <agent_id>...` của pc-server-nest
// in ra. Máy không có trong file dùng -token (để trống thì server từ chối).
func loadTokens(path string) (map[string]string, error) {
	if path == "" {
		return map[string]string{}, nil
	}
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	var tokens map[string]string
	if err := json.Unmarshal(data, &tokens); err != nil {
		return nil, fmt.Errorf("file token không hợp lệ: %w", err)
	}
	return tokens, nil
}

func tokenFor(tokens map[string]string, id, fallback string) string {
	if token, ok := tokens[id]; ok {
		return token
	}
	return fallback
}
