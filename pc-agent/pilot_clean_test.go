package main

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"pc-agent/internal/cleanup"
	"pc-agent/internal/proto"
	"pc-agent/internal/traystate"
)

type fakeDesktop struct {
	hang     chan struct{} // chụp đứng im tới khi đóng kênh, như ổ đĩa treo
	captures int
	captured error
	cleans   int
	results  []error // kết quả từng lần dọn, hết thì nil
	block    bool    // dọn tới khi bị hủy
	panics   bool
	started  chan struct{}
}

func (f *fakeDesktop) Capture(_ context.Context, attempt string) (*cleanup.Baseline, error) {
	f.captures++
	if f.hang != nil {
		<-f.hang
	}
	if f.captured != nil {
		return nil, f.captured
	}
	return &cleanup.Baseline{Schema: 2, Attempt: attempt}, nil
}

func (f *fakeDesktop) Clean(ctx context.Context, _ *cleanup.Baseline) error {
	f.cleans++
	if f.panics {
		panic("lỗi lập trình")
	}
	if f.block {
		close(f.started)
		<-ctx.Done()
		return ctx.Err()
	}
	if len(f.results) == 0 {
		return nil
	}
	err := f.results[0]
	f.results = f.results[1:]
	return err
}

var (
	cleanAttempt = strings.Repeat("a", 32)
	cleanUntil   = time.Now().Add(time.Hour).UnixMilli() // khách bấm Kết thúc trước hạn
)

func newTestCleaner(t *testing.T, desktop *fakeDesktop) (*pilotCleaner, chan cleanResult) {
	t.Helper()
	dir := t.TempDir()
	if err := os.Mkdir(filepath.Join(dir, "pilot-private"), 0o700); err != nil {
		t.Fatal(err)
	}
	results := make(chan cleanResult, 10)
	c := &pilotCleaner{dir: dir, desktop: desktop, now: time.Now, idle: func() int64 { return 3600 }, limit: 5 * time.Second, report: func(r cleanResult) { results <- r }}
	if err := saveGuard(dir, pilotGuard{Attempt: cleanAttempt, Phase: "cleaned", Until: cleanUntil}); err != nil {
		t.Fatal(err)
	}
	return c, results
}

func waitResult(t *testing.T, results chan cleanResult) cleanResult {
	t.Helper()
	select {
	case r := <-results:
		return r
	case <-time.After(10 * time.Second):
		t.Fatal("không có kết quả dọn")
		return cleanResult{}
	}
}

func TestPilotCleanReportsOnceAndReplays(t *testing.T) {
	desktop := &fakeDesktop{results: []error{errors.New("file đang bị khóa")}}
	c, results := newTestCleaner(t, desktop)
	ctx := context.Background()
	c.capture(ctx, cleanAttempt)
	c.start(ctx, cleanAttempt)
	if r := waitResult(t, results); !r.OK || r.Attempt != cleanAttempt {
		t.Fatalf("result = %+v", r)
	}
	if desktop.cleans != 2 {
		t.Fatalf("dọn %d lần, muốn thử lại đúng một lần", desktop.cleans)
	}
	c.start(ctx, cleanAttempt)
	if r := waitResult(t, results); !r.OK || desktop.cleans != 2 {
		t.Fatalf("lệnh gửi lặp: %+v, đã dọn %d lần", r, desktop.cleans)
	}
}

// Lỗi rồi thì không tự dọn lại: chủ máy có thể đang dọn tay trên máy.
func TestPilotCleanFailureIsNotRetriedForever(t *testing.T) {
	locked := errors.New("file đang bị khóa")
	desktop := &fakeDesktop{results: []error{locked, locked}}
	c, results := newTestCleaner(t, desktop)
	c.capture(context.Background(), cleanAttempt)
	for range 2 {
		c.start(context.Background(), cleanAttempt)
		if r := waitResult(t, results); r.OK || r.Error != locked.Error() {
			t.Fatalf("result = %+v", r)
		}
	}
	if desktop.cleans != 2 {
		t.Fatalf("dọn %d lần", desktop.cleans)
	}
}

func TestPilotCleanRefuses(t *testing.T) {
	other := strings.Repeat("b", 32)
	guard := func(g pilotGuard) func(*testing.T, *pilotCleaner) {
		return func(t *testing.T, c *pilotCleaner) {
			if err := saveGuard(c.dir, g); err != nil {
				t.Fatal(err)
			}
		}
	}
	cases := map[string]func(*testing.T, *pilotCleaner){
		"khách còn trong máy": guard(pilotGuard{Attempt: cleanAttempt, Phase: "committing", Until: cleanUntil}),
		"phiên khác":          guard(pilotGuard{Attempt: other, Phase: "cleaned", Until: cleanUntil}),
		// Host mất mạng: khách bị ngắt đúng hạn, guard ghi muộn.
		"hết hạn từ lâu": guard(pilotGuard{Attempt: cleanAttempt, Phase: "cleaned", Until: time.Now().Add(-11 * time.Minute).UnixMilli()}),
		// Chủ máy ngồi vào sau khi khách bị ngắt 5 phút, rồi máy mới có mạng.
		"chủ máy đang dùng": func(_ *testing.T, c *pilotCleaner) {
			c.now = func() time.Time { return time.Now().Add(5 * time.Minute) }
			c.idle = func() int64 { return 20 }
		},
		"không đo được chuột phím": func(_ *testing.T, c *pilotCleaner) { c.idle = func() int64 { return -1 } },
		"để quá lâu": func(_ *testing.T, c *pilotCleaner) {
			c.now = func() time.Time { return time.Now().Add(11 * time.Minute) }
		},
		"đồng hồ chạy lùi": func(_ *testing.T, c *pilotCleaner) { c.now = func() time.Time { return time.Now().Add(-time.Hour) } },
		"mất bản chụp": func(t *testing.T, c *pilotCleaner) {
			if err := os.Remove(c.baselinePath()); err != nil {
				t.Fatal(err)
			}
		},
		"bản chụp phiên khác": func(t *testing.T, c *pilotCleaner) {
			if err := (&cleanup.Baseline{Schema: 2, Attempt: other}).Save(c.baselinePath()); err != nil {
				t.Fatal(err)
			}
		},
	}
	for name, change := range cases {
		t.Run(name, func(t *testing.T) {
			desktop := &fakeDesktop{}
			c, results := newTestCleaner(t, desktop)
			c.capture(context.Background(), cleanAttempt)
			change(t, c)
			c.start(context.Background(), cleanAttempt)
			if r := waitResult(t, results); r.OK || r.Error == "" || desktop.cleans != 0 {
				t.Fatalf("result = %+v, đã dọn %d lần", r, desktop.cleans)
			}
		})
	}
}

// Chụp lại khi khách đã vào thì file của khách thành file có sẵn. Lần chụp lỗi cũng không được chụp lại.
func TestPilotCleanCapturesOncePerSession(t *testing.T) {
	for _, failure := range []error{nil, errors.New("quá nhiều file")} {
		desktop := &fakeDesktop{captured: failure}
		c, results := newTestCleaner(t, desktop)
		c.capture(context.Background(), cleanAttempt)
		c.capture(context.Background(), cleanAttempt)
		if desktop.captures != 1 {
			t.Fatalf("chụp %d lần", desktop.captures)
		}
		c.start(context.Background(), cleanAttempt)
		if r := waitResult(t, results); r.OK != (failure == nil) {
			t.Fatalf("result = %+v", r)
		}
	}
}

func TestPilotCleanStopWaits(t *testing.T) {
	desktop := &fakeDesktop{block: true, started: make(chan struct{})}
	c, results := newTestCleaner(t, desktop)
	c.capture(context.Background(), cleanAttempt)
	c.start(context.Background(), cleanAttempt)
	<-desktop.started
	if !c.busy() {
		t.Fatal("đang dọn mà báo rảnh")
	}
	if err := c.stop(context.Background()); err != nil {
		t.Fatal(err)
	}
	if c.busy() || len(results) != 0 {
		t.Fatal("bị hủy mà vẫn chạy hoặc báo kết quả")
	}
}

func TestPilotCleanWaitsForAgentUpdate(t *testing.T) {
	desktop := &fakeDesktop{}
	c, results := newTestCleaner(t, desktop)
	c.capture(context.Background(), cleanAttempt)
	if err := os.WriteFile(filepath.Join(c.dir, "update-pending.txt"), nil, 0o600); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 50*time.Millisecond)
	defer cancel()
	c.start(ctx, cleanAttempt)
	if r := waitResult(t, results); r.OK || desktop.cleans != 0 {
		t.Fatalf("result = %+v", r)
	}
}

func TestPilotCleanUnsupportedMachine(t *testing.T) {
	var c *pilotCleaner
	c.capture(context.Background(), cleanAttempt)
	c.start(context.Background(), cleanAttempt)
	if c.busy() || c.stop(context.Background()) != nil {
		t.Fatal("máy không hỗ trợ phải là no-op")
	}
}

// Chủ máy xác nhận tay lúc agent đang dọn thì khách mới vào được ngay: bộ dọn phải dừng trước đó.
func TestNewLeaseStopsRunningClean(t *testing.T) {
	desktop := &fakeDesktop{block: true, started: make(chan struct{})}
	c, _ := newTestCleaner(t, desktop)
	c.capture(context.Background(), cleanAttempt)
	h := &cmdHandler{agentID: "host-1", ob: newOutbox(10), cleaner: c}
	h.handle(context.Background(), proto.Command{Type: "pilot.clean", Data: json.RawMessage(`{"attempt":"` + cleanAttempt + `"}`)})
	<-desktop.started
	// Trên máy test không cài được hạn phiên nên lệnh báo lỗi; ở đây chỉ xét việc dọn đã dừng.
	_ = h.applyLease(context.Background(), pilotGuard{Attempt: strings.Repeat("b", 32), Phase: "arming", Until: 1})
	if c.busy() {
		t.Fatal("còn đang dọn khi nhận khách mới")
	}
}

func TestAgentUpdateWaitsForClean(t *testing.T) {
	desktop := &fakeDesktop{block: true, started: make(chan struct{})}
	c, _ := newTestCleaner(t, desktop)
	c.capture(context.Background(), cleanAttempt)
	c.start(context.Background(), cleanAttempt)
	<-desktop.started
	free := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write([]byte(`<root status_code="200"><state>SUNSHINE_SERVER_FREE</state></root>`))
	}))
	defer free.Close()
	target, _ := url.Parse(free.URL)
	port, _ := strconv.Atoi(target.Port())
	u := &agentUpdater{dir: c.dir, port: port, cleaner: c}
	if u.sunshineIdle(context.Background()) {
		t.Error("cập nhật chen vào lúc đang dọn")
	}
	if err := c.stop(context.Background()); err != nil {
		t.Fatal(err)
	}
	if !u.sunshineIdle(context.Background()) {
		t.Error("dọn xong mà vẫn báo bận")
	}
}

// Thao tác cuối của khách ngay lúc ngắt không phải là chủ máy.
func TestPilotCleanIgnoresGuestLastInput(t *testing.T) {
	c, results := newTestCleaner(t, &fakeDesktop{})
	c.idle = func() int64 { return 0 }
	c.capture(context.Background(), cleanAttempt)
	c.start(context.Background(), cleanAttempt)
	if r := waitResult(t, results); !r.OK {
		t.Fatalf("result = %+v", r)
	}
}

func TestPilotCleanCaptureDoesNotHang(t *testing.T) {
	desktop := &fakeDesktop{hang: make(chan struct{})}
	defer close(desktop.hang)
	c, results := newTestCleaner(t, desktop)
	c.limit = 20 * time.Millisecond
	c.capture(context.Background(), cleanAttempt)
	c.start(context.Background(), cleanAttempt)
	if r := waitResult(t, results); r.OK || !strings.Contains(r.Error, "quá lâu") {
		t.Fatalf("result = %+v", r)
	}
}

// Chủ máy xác nhận tay hoặc tắt tự dọn trên web thì agent phải dừng, không xóa thứ họ vừa mở.
func TestPilotCleanStopsWhenServerNoLongerWaits(t *testing.T) {
	status := func(attempt, phase, code string) proto.Command {
		raw, err := json.Marshal(traystate.ServerStatus{Attempt: attempt, Phase: phase, AdviceCode: code})
		if err != nil {
			t.Fatal(err)
		}
		return proto.Command{Type: "pilot.status", Data: raw}
	}
	for name, c := range map[string]struct {
		cmd  proto.Command
		busy bool
	}{
		"còn chờ":          {status(cleanAttempt, "dirty", "auto_cleaning"), true},
		"tin gửi từ trước": {status(cleanAttempt, "cleanup", ""), true},
		"đã xác nhận tay":  {status("", "", ""), false},
		"đã tắt tự dọn":    {status(cleanAttempt, "dirty", "clean_desktop"), false},
		"phiên khác":       {status(strings.Repeat("b", 32), "arming", ""), false},
	} {
		t.Run(name, func(t *testing.T) {
			desktop := &fakeDesktop{block: true, started: make(chan struct{})}
			cleaner, results := newTestCleaner(t, desktop)
			cleaner.capture(context.Background(), cleanAttempt)
			cleaner.start(context.Background(), cleanAttempt)
			<-desktop.started
			done := cleaner.done
			h := &cmdHandler{installKey: "k", cleaner: cleaner}
			h.handle(context.Background(), c.cmd)
			if c.busy {
				if !cleaner.busy() {
					t.Fatal("dừng dọn quá sớm")
				}
				_ = cleaner.stop(context.Background())
				return
			}
			select {
			case <-done:
			case <-time.After(5 * time.Second):
				t.Fatal("vẫn dọn")
			}
			if len(results) != 0 {
				t.Fatal("bị dừng mà vẫn báo kết quả")
			}
		})
	}
}

func TestPilotCleanPausedForUpdate(t *testing.T) {
	desktop := &fakeDesktop{}
	c, results := newTestCleaner(t, desktop)
	c.capture(context.Background(), cleanAttempt)
	resume, err := c.pause(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	c.start(context.Background(), cleanAttempt)
	if c.busy() {
		t.Fatal("nhận lệnh dọn khi agent sắp cập nhật")
	}
	resume()
	c.start(context.Background(), cleanAttempt)
	if r := waitResult(t, results); !r.OK {
		t.Fatalf("result = %+v", r)
	}
}

// Lần dọn đầu đóng ứng dụng lạ nên lần hai không còn thấy và sẽ báo sạch sai.
func TestPilotCleanDoesNotRetryFinalError(t *testing.T) {
	desktop := &fakeDesktop{results: []error{cleanup.Final(errors.New("Steam ở chỗ lạ"))}}
	c, results := newTestCleaner(t, desktop)
	c.capture(context.Background(), cleanAttempt)
	c.start(context.Background(), cleanAttempt)
	if r := waitResult(t, results); r.OK || r.Error != "Steam ở chỗ lạ" {
		t.Fatalf("result = %+v", r)
	}
	c.last = cleanResult{} // agent khởi động lại
	c.start(context.Background(), cleanAttempt)
	if r := waitResult(t, results); r.OK || !strings.Contains(r.Error, "Steam ở chỗ lạ") || desktop.cleans != 1 {
		t.Fatalf("sau khi khởi động lại = %+v, dọn %d lần", r, desktop.cleans)
	}
}

// Agent chết giữa lúc dọn thì không có kết quả, server không mở lại PC được.
func TestPilotCleanReportsPanic(t *testing.T) {
	c, results := newTestCleaner(t, &fakeDesktop{panics: true})
	c.capture(context.Background(), cleanAttempt)
	c.start(context.Background(), cleanAttempt)
	if r := waitResult(t, results); r.OK || r.Error == "" {
		t.Fatalf("result = %+v", r)
	}
	if c.busy() {
		t.Fatal("còn báo đang dọn")
	}
}

func TestPilotCleanReportsTimeout(t *testing.T) {
	c, results := newTestCleaner(t, &fakeDesktop{block: true, started: make(chan struct{})})
	c.capture(context.Background(), cleanAttempt)
	ctx, cancel := context.WithTimeout(context.Background(), 50*time.Millisecond)
	defer cancel()
	c.start(ctx, cleanAttempt)
	if r := waitResult(t, results); r.OK || !strings.Contains(r.Error, "quá lâu") {
		t.Fatalf("result = %+v", r)
	}
}
