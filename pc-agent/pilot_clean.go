// Tự dọn desktop sau phiên thuê (internal/cleanup): chụp trạng thái máy lúc giữ máy, dọn khi server yêu cầu.
//
// Server gửi pilot.clean {attempt} khi host đã ngắt khách và chủ máy bật tự dọn, gửi lại theo host.health tới khi có
// pilot.clean-result. Kết quả nào thì server cũng mở lại PC cho khách kế tiếp, nên mọi nhánh lỗi đều phải báo kết quả.
package main

import (
	"context"
	"errors"
	"log"
	"os"
	"path/filepath"
	"sync"
	"time"

	"pc-agent/internal/cleanup"
	"pc-agent/internal/collect"
	"pc-agent/internal/traystate"
)

const (
	cleanTimeout  = 2 * time.Minute
	cleanAttempts = 2
	// Dọn trễ hơn mức này sau khi ngắt khách (host mất mạng, máy tắt) thì file mới có thể là của chủ máy.
	cleanWindow = 10 * time.Minute
	// Thao tác chuột phím cuối cùng của khách có thể đến ngay sát lúc ngắt.
	cleanIdleSlack = 15 * time.Second
)

// cleanResult: message pilot.clean-result.
type cleanResult struct {
	Attempt string `json:"attempt"`
	OK      bool   `json:"ok"`
	Error   string `json:"error,omitempty"`
}

type desktopCleaner interface {
	Capture(ctx context.Context, attempt string) (*cleanup.Baseline, error)
	Clean(ctx context.Context, b *cleanup.Baseline) error
}

// pilotCleaner nil: máy này không tự dọn, mọi phương thức là no-op.
type pilotCleaner struct {
	dir     string // thư mục cài agent
	desktop desktopCleaner
	report  func(cleanResult)
	now     func() time.Time
	idle    func() int64 // số giây từ thao tác chuột phím cuối, -1 là không đo được
	retry   time.Duration
	limit   time.Duration // hạn chụp trạng thái

	mu      sync.Mutex
	running string // attempt đang dọn
	cancel  context.CancelFunc
	done    chan struct{}
	paused  bool        // agent sắp cập nhật
	tried   string      // attempt đã chụp, kể cả khi không lưu được
	last    cleanResult // kết quả gần nhất, để trả lời lệnh gửi lặp mà không dọn lần nữa
}

func newPilotCleaner(dir string, report func(cleanResult)) *pilotCleaner {
	desktop := cleanup.New()
	if desktop == nil || !isPilotInstallDir(dir) {
		return nil
	}
	return &pilotCleaner{dir: dir, desktop: desktop, report: report, now: time.Now, idle: collect.IdleSeconds,
		retry: 5 * time.Second, limit: cleanup.CaptureTimeout}
}

// pilot-private chỉ admin đọc và ghi được: khách sửa được bản chụp là chọn được file nào bị xóa.
func (c *pilotCleaner) baselinePath() string {
	return filepath.Join(c.dir, "pilot-private", "clean-baseline.json")
}

// capture chụp máy trước khi khách vào. Lỗi thì phiên vẫn chạy, chỉ là không tự dọn được.
func (c *pilotCleaner) capture(ctx context.Context, attempt string) {
	if c == nil {
		return
	}
	// Lệnh giữ máy có thể gửi lặp sau khi khách đã vào: mỗi phiên chỉ chụp một lần, kể cả khi lần đó lỗi.
	c.mu.Lock()
	tried := c.tried == attempt
	c.tried = attempt
	c.mu.Unlock()
	if tried {
		return
	}
	if old, err := cleanup.Load(c.baselinePath()); err == nil && old.Attempt == attempt {
		return
	}
	started := time.Now()
	b, err := c.snapshot(ctx, attempt)
	log.Printf("tự dọn: đọc trạng thái máy mất %s", time.Since(started).Round(time.Millisecond))
	if err != nil {
		log.Printf("tự dọn: không chụp được trạng thái máy, phiên này không tự dọn: %v", err)
		b = cleanup.Failed(attempt, err)
	}
	for _, problem := range b.Problems() {
		log.Printf("tự dọn: không chụp được %s", problem)
	}
	if err := b.Save(c.baselinePath()); err != nil {
		log.Print("tự dọn: không lưu được trạng thái máy")
		// Bản của phiên trước còn đó thì attempt không khớp, start sẽ báo lỗi.
	}
}

// snapshot trả về đúng hạn cả khi một lệnh đọc ổ đĩa bị treo: khách đang chờ vào máy.
func (c *pilotCleaner) snapshot(ctx context.Context, attempt string) (*cleanup.Baseline, error) {
	ctx, cancel := context.WithTimeout(ctx, c.limit)
	defer cancel()
	type result struct {
		b   *cleanup.Baseline
		err error
	}
	done := make(chan result, 1)
	go func() {
		// Hết giờ sớm hơn hạn chung để bộ chụp kịp trả về những phần đã đọc xong.
		ctx, cancel := context.WithTimeout(ctx, c.limit*4/5)
		defer cancel()
		var b *cleanup.Baseline
		err := cleanup.Try(func() (err error) { b, err = c.desktop.Capture(ctx, attempt); return })
		done <- result{b, err}
	}()
	select {
	case r := <-done:
		return r.b, r.err
	case <-ctx.Done():
		return nil, errors.New("đọc trạng thái máy quá lâu")
	}
}

// start dọn ở goroutine riêng, vì vòng đọc lệnh không được đứng chờ vài phút.
func (c *pilotCleaner) start(ctx context.Context, attempt string) {
	if c == nil || !attemptID.MatchString(attempt) {
		return
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.running != "" || c.paused {
		return
	}
	if c.last.Attempt == attempt {
		c.report(c.last)
		return
	}
	ctx, cancel := context.WithCancel(ctx)
	done := make(chan struct{})
	c.running, c.cancel, c.done = attempt, cancel, done
	go func() {
		defer close(done)
		defer cancel()
		err := cleanup.Try(func() error { return c.clean(ctx, attempt) })
		if errors.Is(err, context.DeadlineExceeded) {
			err = errors.New("dọn quá lâu")
		}
		c.mu.Lock()
		defer c.mu.Unlock()
		c.running = ""
		if errors.Is(err, context.Canceled) {
			return // bị dừng giữa chừng (phiên mới, agent tắt): chưa có kết quả
		}
		c.last = cleanResult{Attempt: attempt, OK: err == nil}
		if err != nil {
			c.last.Error = err.Error()
			log.Printf("tự dọn: chưa sạch: %v", err)
		} else {
			log.Print("tự dọn: xong")
		}
		c.report(c.last)
	}()
}

func (c *pilotCleaner) clean(ctx context.Context, attempt string) error {
	if err := c.waitForUpdate(ctx); err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(ctx, cleanTimeout)
	defer cancel()
	guard, err := readGuard(c.dir)
	if err != nil || guard.Attempt != attempt || guard.Phase != "cleaned" {
		return errors.New("host chưa ngắt xong phiên này")
	}
	info, err := os.Stat(filepath.Join(c.dir, "pilot-guard.json"))
	if err != nil {
		return errors.New("không đọc được lúc phiên kết thúc")
	}
	// Host mất mạng thì khách bị ngắt đúng hạn, còn guard có thể được ghi muộn hơn.
	ended := info.ModTime()
	if until := time.UnixMilli(guard.Until); until.Before(ended) {
		ended = until
	}
	if age := c.now().Sub(ended); age > cleanWindow || age < -time.Minute {
		return errors.New("phiên đã kết thúc quá lâu, trên máy có thể có dữ liệu mới của chủ máy")
	}
	b, err := cleanup.Load(c.baselinePath())
	if err != nil || b.Attempt != attempt {
		return errors.New("không có bản chụp trạng thái máy trước phiên")
	}
	if b.Error != "" {
		return errors.New("không đủ căn cứ để tự dọn: " + b.Error)
	}
	for try := 1; ; try++ {
		if err := c.untouched(ended); err != nil {
			return err
		}
		log.Printf("tự dọn: bắt đầu (lần %d)", try)
		if err = c.desktop.Clean(ctx, b); err == nil || ctx.Err() != nil {
			return err
		}
		if !cleanup.Retryable(err) {
			// Ghi lại để agent khởi động lại rồi nhận lệnh lần nữa cũng không dọn tiếp.
			_ = cleanup.Failed(attempt, err).Save(c.baselinePath())
			return err
		}
		if try == cleanAttempts {
			return err
		}
		log.Printf("tự dọn: lần %d chưa sạch: %v", try, err)
		if err := sleepCtx(ctx, c.retry); err != nil {
			return err
		}
	}
}

// untouched: chưa ai dùng máy tại chỗ từ lúc ngắt khách. Có thì đó là chủ máy, dọn sẽ đóng ứng dụng và xóa file của họ.
func (c *pilotCleaner) untouched(ended time.Time) error {
	idle := c.idle()
	if idle < 0 {
		return errors.New("không biết có ai đang dùng máy hay không")
	}
	if c.now().Add(-time.Duration(idle) * time.Second).After(ended.Add(cleanIdleSlack)) {
		return errors.New("đang có người dùng máy")
	}
	return nil
}

// follow dừng việc dọn khi server không còn chờ: chủ máy vừa xác nhận tay hoặc tắt tự dọn.
// Quản trị thu hồi máy giữa lúc dọn thì kết nối bị cắt nên không có trạng thái mới; lần dọn đó chạy nốt rồi thôi.
func (c *pilotCleaner) follow(state traystate.ServerStatus) {
	if c == nil {
		return
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.running == "" || state.Attempt == c.running && (state.Phase != "dirty" || state.AdviceCode == traystate.CodeAutoCleaning) {
		return // trạng thái gửi ngay trước lệnh dọn có thể còn ở phase cleanup
	}
	log.Print("tự dọn: dừng, chủ máy đã tự xử lý")
	c.cancel()
}

// pause dừng việc dọn và không nhận lệnh dọn mới cho tới khi gọi resume. Dùng khi agent sắp tự cập nhật.
func (c *pilotCleaner) pause(ctx context.Context) (resume func(), err error) {
	if c == nil {
		return func() {}, nil
	}
	set := func(on bool) {
		c.mu.Lock()
		defer c.mu.Unlock()
		c.paused = on
	}
	set(true)
	if err := c.stop(ctx); err != nil {
		set(false)
		return nil, err
	}
	return func() { set(false) }, nil
}

// waitForUpdate chờ apply-update.ps1 xác nhận xong bản agent mới: nó chạy ngoài agent nên bộ dọn sẽ đóng nhầm.
func (c *pilotCleaner) waitForUpdate(ctx context.Context) error {
	for {
		info, err := os.Stat(filepath.Join(c.dir, "update-pending.txt"))
		if err != nil || c.now().Sub(info.ModTime()) > 3*time.Minute {
			return nil
		}
		if err := sleepCtx(ctx, 2*time.Second); err != nil {
			return err
		}
	}
}

func (c *pilotCleaner) busy() bool {
	if c == nil {
		return false
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.running != ""
}

// stop hủy lần dọn đang chạy và chờ nó dừng hẳn. Phải gọi trước khi nhận khách mới: chủ máy có thể vừa xác nhận tay,
// bộ dọn còn chạy sẽ đóng ứng dụng và xóa file của khách mới.
func (c *pilotCleaner) stop(ctx context.Context) error {
	if c == nil {
		return nil
	}
	c.mu.Lock()
	running, cancel, done := c.running, c.cancel, c.done
	c.mu.Unlock()
	if running == "" {
		return nil
	}
	cancel()
	select {
	case <-done:
		return nil
	case <-ctx.Done():
		return errors.New("việc dọn sau phiên trước chưa dừng")
	}
}
