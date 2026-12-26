package main

import (
	"context"
	"crypto/ed25519"
	"crypto/sha256"
	_ "embed"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"encoding/xml"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"strconv"
	"strings"
	"time"

	"pc-agent/internal/proto"
)

// CI nhúng khóa công khai Ed25519 dạng base64. Bản dev vẫn chạy được khi chưa có khóa.
var updatePublicKey string

//go:embed scripts/apply-update.ps1
var applyUpdateScript string

var errSunshineBusy = errors.New("Sunshine đang có phiên hoặc chưa xác định được trạng thái")

var versionPattern = regexp.MustCompile(`^(0|[1-9][0-9]{0,5})\.(0|[1-9][0-9]{0,5})\.(0|[1-9][0-9]{0,5})$`)

type updateRequest struct {
	ID        int64  `json:"id"`
	Version   string `json:"version"`
	URL       string `json:"url"`
	SHA256    string `json:"sha256"`
	Signature string `json:"signature"`
	Immediate bool   `json:"immediate"`
}

type updateResult struct {
	ID     int64  `json:"id"`
	Status string `json:"status"`
	Detail string `json:"detail,omitempty"`
}

type agentUpdater struct {
	dir      string
	key      ed25519.PublicKey
	jobs     chan updateRequest
	approval chan int64
	stop     context.CancelFunc
	ob       *outbox
	agentID  string
	port     int
	cleaner  *pilotCleaner
}

func newAgentUpdater(dir, server, id string, ob *outbox, stop context.CancelFunc, port int) *agentUpdater {
	target, err := url.Parse(server)
	key, _ := base64.StdEncoding.DecodeString(updatePublicKey)
	installed := filepath.Join(os.Getenv("ProgramFiles"), "PC Cloud Agent")
	if runtime.GOOS != "windows" || runtime.GOARCH != "amd64" || err != nil || target.Scheme != "wss" ||
		os.Getenv("ProgramFiles") == "" || !strings.EqualFold(dir, installed) || len(key) != ed25519.PublicKeySize {
		return nil
	}
	return &agentUpdater{dir: dir, key: key, jobs: make(chan updateRequest, 8), approval: make(chan int64, 8), stop: stop, ob: ob, agentID: id, port: port}
}

func (u *agentUpdater) report(id int64, status, detail string) {
	u.ob.Push(envelope(u.agentID, "agent.update-status", updateResult{id, status, detail}))
}

func (u *agentUpdater) handle(cmd proto.Command) {
	var job updateRequest
	if json.Unmarshal(cmd.Data, &job) != nil || job.ID < 1 {
		return
	}
	switch cmd.Type {
	case "agent.update":
		select {
		case u.jobs <- job:
		default:
			log.Println("hàng đợi cập nhật agent đang đầy")
		}
	case "agent.update-approved":
		select {
		case u.approval <- job.ID:
		default:
		}
	case "agent.update-confirmed":
		if job.Version == agentVersion {
			pending, err := os.ReadFile(filepath.Join(u.dir, "update-pending.txt"))
			if err == nil && strings.TrimSpace(string(pending)) == strconv.FormatInt(job.ID, 10) {
				if err := os.WriteFile(filepath.Join(u.dir, "update-ready.txt"), pending, 0600); err != nil {
					log.Printf("ghi xác nhận cập nhật: %v", err)
				}
			}
		}
	}
}

func (u *agentUpdater) run(ctx context.Context) {
	failureFile := filepath.Join(u.dir, "update-failed.txt")
	var lastFailed int64
	if failure, err := os.ReadFile(failureFile); err == nil {
		lastFailed, _ = strconv.ParseInt(strings.TrimSpace(string(failure)), 10, 64)
		if lastFailed > 0 {
			u.report(lastFailed, "failed", "đã khôi phục bản trước vì bản mới không khởi động hoặc không kết nối lại")
		}
	}

	tick := time.NewTicker(15 * time.Second)
	defer tick.Stop()
	var pending updateRequest
	for {
		select {
		case <-ctx.Done():
			return
		case job := <-u.jobs:
			if job.ID <= lastFailed || job.ID <= pending.ID {
				continue
			}
			if err := u.check(job); err != nil {
				u.report(job.ID, "failed", err.Error())
				lastFailed = job.ID
				continue
			}
			pending = job
		case <-tick.C:
		}
		if pending.ID == 0 {
			continue
		}
		// Không chồng lên lượt cài trước trong lúc helper xác nhận hoặc rollback.
		marker := filepath.Join(u.dir, "update-pending.txt")
		if info, err := os.Stat(marker); err == nil {
			if time.Since(info.ModTime()) < 3*time.Minute {
				continue
			}
			// Sau khi tắt máy giữa chừng, helper cũ không còn chạy.
			if err := os.Remove(marker); err != nil {
				continue
			}
		}
		if !pending.Immediate && !u.sunshineIdle(ctx) {
			u.report(pending.ID, "waiting", "đang đợi Sunshine rảnh hoặc chưa xác định được trạng thái")
			continue
		}
		if err := u.stage(ctx, pending); err != nil {
			if errors.Is(err, errSunshineBusy) {
				u.report(pending.ID, "waiting", err.Error())
				continue
			}
			u.report(pending.ID, "failed", err.Error())
			lastFailed = pending.ID
			pending = updateRequest{}
			continue
		}
		return
	}
}

func (u *agentUpdater) check(job updateRequest) error {
	if !versionPattern.MatchString(job.Version) || !versionPattern.MatchString(agentVersion) {
		return errors.New("phiên bản agent không hợp lệ")
	}
	current, target := strings.Split(agentVersion, "."), strings.Split(job.Version, ".")
	newer := false
	for i := range current {
		a, _ := strconv.Atoi(current[i])
		b, _ := strconv.Atoi(target[i])
		if a != b {
			newer = b > a
			break
		}
	}
	if !newer {
		return errors.New("gói cập nhật phải mới hơn phiên bản đang chạy")
	}
	hash, err := hex.DecodeString(job.SHA256)
	sig, sigErr := base64.StdEncoding.DecodeString(job.Signature)
	uri, uriErr := url.Parse(job.URL)
	if err != nil || len(hash) != sha256.Size || sigErr != nil || uriErr != nil ||
		uri.Scheme != "https" || uri.Hostname() == "" || uri.User != nil || strings.ContainsAny(job.URL, "\r\n") {
		return errors.New("thông tin gói cập nhật không hợp lệ")
	}
	message := strings.Join([]string{"pc-cloud-release-v1", "agent", "windows-x64", job.Version, job.URL, job.SHA256, ""}, "\n")
	if !ed25519.Verify(u.key, []byte(message), sig) {
		return errors.New("chữ ký bản phát hành không hợp lệ")
	}
	return nil
}

// Rảnh: không có phiên thuê nào đang giữ máy và Sunshine không stream. Phải xét cả phiên thuê vì lúc chờ hình hoặc
// khách tạm thoát stream thì Sunshine vẫn báo rảnh. Phiên quá hạn mà dọn chưa xong thì không chặn: bản cập nhật có
// thể chính là thứ sửa được nó.
func (u *agentUpdater) sunshineIdle(ctx context.Context) bool {
	if g, err := readGuard(u.dir); err == nil && g.Attempt != "" && g.Phase != "cleaned" && g.Until > time.Now().UnixMilli() {
		return false
	}
	if u.cleaner.busy() {
		return false
	}
	req, err := http.NewRequestWithContext(ctx, "GET", fmt.Sprintf("http://127.0.0.1:%d/serverinfo", u.port), nil)
	if err != nil {
		return false
	}
	client := http.Client{Timeout: 4 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error {
		return http.ErrUseLastResponse
	}}
	resp, err := client.Do(req)
	if err != nil {
		return false
	}
	defer resp.Body.Close()
	var info struct {
		State string `xml:"state"`
		Code  string `xml:"status_code,attr"`
	}
	return resp.StatusCode == http.StatusOK && xml.NewDecoder(io.LimitReader(resp.Body, 65536)).Decode(&info) == nil &&
		info.Code == "200" && strings.HasSuffix(info.State, "_SERVER_FREE")
}

func (u *agentUpdater) awaitApproval(ctx context.Context, job int64) error {
	u.report(job, "installing", "")
	ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	for {
		select {
		case id := <-u.approval:
			if id == job {
				return nil
			}
		case <-ctx.Done():
			return errors.New("server không xác nhận yêu cầu cài đặt")
		}
	}
}

func (u *agentUpdater) stage(ctx context.Context, job updateRequest) error {
	client := http.Client{Timeout: 3 * time.Minute, CheckRedirect: func(req *http.Request, via []*http.Request) error {
		if req.URL.Scheme != "https" || req.URL.User != nil || len(via) >= 8 {
			return errors.New("chuyển hướng tải cập nhật không hợp lệ")
		}
		return nil
	}}
	req, err := http.NewRequestWithContext(ctx, "GET", job.URL, nil)
	if err != nil {
		return err
	}
	resp, err := client.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("tải gói agent: HTTP %d", resp.StatusCode)
	}
	stage, err := os.CreateTemp(u.dir, "pc-agent-update-*.exe")
	if err != nil {
		return err
	}
	started := false
	defer func() {
		if !started {
			_ = os.Remove(stage.Name())
		}
	}()
	h := sha256.New()
	const maxBytes = 128 * 1024 * 1024
	n, err := io.Copy(io.MultiWriter(stage, h), io.LimitReader(resp.Body, maxBytes+1))
	closeErr := stage.Close()
	if err != nil || closeErr != nil || n == 0 || n > maxBytes || hex.EncodeToString(h.Sum(nil)) != job.SHA256 {
		return errors.New("file cập nhật không đầy đủ hoặc sai SHA-256")
	}
	if !job.Immediate && !u.sunshineIdle(ctx) {
		return errSunshineBusy
	}
	helper, err := os.CreateTemp(u.dir, "apply-update-*.ps1")
	if err != nil {
		return err
	}
	defer func() {
		if !started {
			_ = os.Remove(helper.Name())
		}
	}()
	_, err = helper.WriteString(applyUpdateScript)
	closeErr = helper.Close()
	if err != nil || closeErr != nil {
		return errors.New("không tạo được trình cài cập nhật")
	}
	if err := u.awaitApproval(ctx, job.ID); err != nil {
		return err
	}
	if !job.Immediate && !u.sunshineIdle(ctx) {
		return errSunshineBusy
	}
	// Cập nhật ngay (Immediate) không đợi rảnh. Script cài chạy ngoài agent nên bộ dọn đang chạy sẽ đóng nhầm nó.
	resume, err := u.cleaner.pause(ctx)
	if err != nil {
		return err
	}
	defer func() {
		if !started {
			resume()
		}
	}()
	powershell := filepath.Join(os.Getenv("SystemRoot"), "System32", "WindowsPowerShell", "v1.0", "powershell.exe")
	scheduleCtx, cancel := context.WithTimeout(ctx, 12*time.Second)
	defer cancel()
	cmd := exec.CommandContext(scheduleCtx, powershell, "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File",
		helper.Name(), "-AgentPID", strconv.Itoa(os.Getpid()), "-Stage", stage.Name(), "-Job", strconv.FormatInt(job.ID, 10), "-Schedule")
	hideChild(cmd)
	if output, err := cmd.CombinedOutput(); err != nil {
		log.Printf("Task Scheduler từ chối lịch cập nhật: %v %s", err, output)
		return errors.New("không chạy được tác vụ cài cập nhật Windows")
	}
	started = true
	u.stop()
	return nil
}
