// Package cleanup: tự dọn desktop của PC sau một phiên thuê.
//
// Trước phiên, Capture ghi lại những gì đang có trên máy (Baseline). Sau phiên, Clean chỉ bỏ những gì mới xuất hiện:
// tiến trình, file trong các thư mục cá nhân, mục tự khởi động. Dữ liệu đăng nhập của launcher và trình duyệt thì xóa
// khi nó đã đổi trong phiên, kể cả của chủ máy, vì không tách được tài khoản của ai trong cùng một kho.
//
// Agent chạy quyền admin còn khách từng điều khiển desktop này, nên mọi thao tác xóa đi qua os.Root và kiểm lại định
// danh thư mục gốc: khách đổi một thư mục thành junction trỏ sang chỗ khác cũng không lừa được agent xóa hộ.
// Không gỡ được mã độc khách cố tình cài. Lỗi hoặc không chắc thì để nguyên phần đó, dọn tiếp phần khác và trả lỗi: PC
// vẫn mở lại cho khách kế tiếp, chủ máy thấy còn sót gì.
//
// Thông báo lỗi được gửi lên server: chỉ ghi tên nhóm, không ghi đường dẫn hay tên file của khách.
package cleanup

import (
	"context"
	"errors"
	"fmt"
	"io/fs"
	"log"
	"runtime/debug"
	"slices"
	"strconv"
	"strings"
	"time"
)

// process: một tiến trình của user desktop, trong phiên Windows của agent.
type process struct {
	PID     uint32 `json:"pid"`
	Parent  uint32 `json:"-"`
	Created int64  `json:"created"`
	Path    string `json:"-"`
}

func (p process) key() string { return fmt.Sprintf("%d/%d", p.PID, p.Created) }

// setting: một giá trị registry kiểu chuỗi (mục tự khởi động).
type setting struct {
	Kind uint32 `json:"kind"`
	Data string `json:"data"`
}

// system: phần phụ thuộc hệ điều hành.
type system interface {
	// user trả định danh của user đang chạy agent, lỗi nếu desktop không thuộc user đó.
	user() (string, error)
	folders() ([]folder, error)
	logins() ([]login, error)
	// userSteam: thư mục Steam mà user đang dùng tự ghi lại, rỗng nếu không có Steam ở đó.
	userSteam() (string, error)
	processes() ([]process, error)
	kill(process) error
	// keep trả hàm nhận ra tiến trình nền của Windows, agent hoặc phần mềm mà host cần, không đóng.
	keep() func(path string) bool
	self() uint32 // PID của agent
	autoruns() (map[string]setting, error)
	setAutorun(key string, old *setting) error // nil: xóa mục
	registryLogins() (map[string]string, error)
	clearRegistryLogin(key string) error
}

// folder: thư mục cá nhân cần theo dõi file mới. Shallow: chỉ xét mục ngay bên trong, không vào thư mục đã có sẵn.
type folder struct {
	Label   string
	Path    string
	Shallow bool
	Recycle bool
	Err     error // không dọn được thư mục này, ví dụ đang đồng bộ OneDrive
}

// login: dữ liệu đăng nhập của một ứng dụng, là Rel bên trong thư mục Base.
type login struct {
	Label string
	Base  string
	Rel   string
	Late  bool // ứng dụng có thể được cài trong phiên, khi đó chưa có trong bản chụp
}

// Cleaner chụp trạng thái và dọn máy.
type Cleaner struct{ sys system }

// New trả nil khi hệ điều hành này không tự dọn được.
func New() *Cleaner {
	sys := newSystem()
	if sys == nil {
		return nil
	}
	return &Cleaner{sys: sys}
}

// Capture ghi lại trạng thái máy trước khi khách vào. Phần nào không đọc được thì ghi lý do vào bản chụp, các phần khác
// vẫn dọn được. Tiến trình chụp sau các thư mục, để ứng dụng chủ máy tự mở trong lúc đang chụp không bị tính là của khách.
func (c *Cleaner) Capture(ctx context.Context, attempt string) (*Baseline, error) {
	user, err := c.sys.user()
	if err != nil {
		return nil, err
	}
	b := &Baseline{Schema: baselineSchema, Attempt: attempt, User: user, Missing: map[string]string{}}
	group := func(name string, read func() error) {
		if err := Try(read); err != nil {
			b.Missing[name] = reason(err)
		}
	}
	budget := &budget{left: maxEntries}
	group(groupLogins, func() error {
		logins, err := c.sys.logins()
		for _, l := range logins {
			s := loginState{Label: l.Label, Base: l.Base, Rel: l.Rel}
			before := *budget
			if err := Try(func() (err error) { s, err = captureLogin(ctx, l, budget); return }); err != nil {
				*budget = before // một ứng dụng quá nhiều file không làm các phần sau hết lượt
				s = loginState{Label: l.Label, Base: l.Base, Rel: l.Rel, Error: reason(err)}
			}
			b.Logins = append(b.Logins, s)
		}
		return err
	})
	group(groupFolders, func() error {
		folders, err := c.sys.folders()
		for _, f := range folders {
			var t tree
			before := *budget
			err := f.Err
			if err == nil {
				err = Try(func() (err error) { t, err = captureTree(ctx, f, budget); return })
			}
			if err != nil {
				*budget = before
				t = tree{Label: f.Label, Path: f.Path, Error: reason(err)}
			}
			b.Folders = append(b.Folders, t)
		}
		return err
	})
	group(groupProcesses, func() error {
		processes, err := c.sys.processes()
		for _, p := range processes {
			b.Processes = append(b.Processes, p.key())
		}
		return err
	})
	group(groupAutoruns, func() (err error) { b.Autoruns, err = c.sys.autoruns(); return })
	group(groupRegistry, func() (err error) { b.Registry, err = c.sys.registryLogins(); return })
	if errors.Is(ctx.Err(), context.Canceled) {
		return nil, ctx.Err()
	}
	// Lấy giờ sau cùng: chưa có khách nào vào trước lúc này, nên file chủ máy tạo trong lúc đang chụp vẫn được giữ.
	b.Taken = time.Now()
	return b, nil
}

// Try đổi panic thành lỗi: một phần hỏng không được kéo theo cả agent hay các phần khác.
func Try(run func() error) (err error) {
	defer func() {
		if r := recover(); r != nil {
			log.Printf("tự dọn: panic: %v\n%s", r, debug.Stack())
			err = errors.New("agent gặp lỗi nội bộ")
		}
	}()
	return run()
}

func reason(err error) string {
	if errors.Is(err, context.DeadlineExceeded) {
		return "đọc quá lâu"
	}
	return bare(err).Error()
}

// Clean đưa máy về như lúc chụp và kiểm lại. nil nghĩa là không còn gì sót trong phạm vi đã nêu ở đầu package.
// Một phần lỗi thì vẫn dọn tiếp các phần khác, để dữ liệu của khách nằm lại trên máy ít nhất có thể.
func (c *Cleaner) Clean(ctx context.Context, b *Baseline) error {
	user, err := c.sys.user()
	if err != nil {
		return err
	}
	if user != b.User {
		return errors.New("tài khoản Windows đã đổi so với lúc bắt đầu phiên")
	}
	var errs []error
	step := func(label string, run func() error) {
		if ctx.Err() != nil {
			return
		}
		if err := Try(run); err != nil {
			errs = append(errs, fmt.Errorf("%s: %w", label, bare(err)))
		}
	}
	// Khách chuyển Desktop hoặc AppData đi chỗ khác thì file và đăng nhập của khách nằm ở chỗ mới.
	var installed []login
	step(groupLogins, func() (err error) { installed, err = c.sys.logins(); return })
	step("vị trí thư mục", func() error { return c.sameLocations(b, installed) })
	step("Steam", func() error { return c.steamKnown(installed) })
	// Đóng ứng dụng trước: chúng khóa file và ghi lại đăng nhập lúc thoát.
	step("đóng ứng dụng", func() error { return c.closeApps(ctx, b) })
	for _, l := range b.Logins {
		if l.Error == "" {
			step("đăng xuất "+l.Label, func() error { return l.clear(ctx) })
		}
	}
	for _, l := range installed {
		// Chỉ mục Late: các mục khác luôn có trong bản chụp, khác đường dẫn thì sameLocations đã báo lỗi.
		if l.Late && !b.missing(groupLogins) && !b.hasLogin(l) {
			step("đăng xuất "+l.Label, func() error { return loginState{Label: l.Label, Base: l.Base, Rel: l.Rel}.clear(ctx) })
		}
	}
	if !b.missing(groupRegistry) {
		step("đăng xuất trong registry", func() error { return c.clearRegistry(b) })
	}
	// Trước phần xóa file, là phần có thể hết giờ: mục tự khởi động còn lại sẽ chạy trong phiên sau.
	if !b.missing(groupAutoruns) {
		step(groupAutoruns, func() error { return c.restoreAutoruns(b) })
	}
	own := b.ownIDs()
	for _, t := range b.Folders {
		if t.Error == "" {
			step(t.Label, func() error { return t.sweep(ctx, own, b.Taken) })
		}
	}
	// Ứng dụng tự mở lại trong lúc dọn thì có thể đã ghi lại dữ liệu vừa xóa.
	step("kiểm lại ứng dụng", c.appsClosed)
	if ctx.Err() != nil {
		return ctx.Err()
	}
	var skipped []error
	for _, problem := range b.Problems() {
		skipped = append(skipped, errors.New("chưa dọn "+problem))
	}
	if len(errs) == 0 && len(skipped) > 0 {
		return Final(errors.Join(skipped...)) // dọn lại cũng vẫn thiếu bản chụp
	}
	return errors.Join(append(errs, skipped...)...)
}

func (c *Cleaner) sameLocations(b *Baseline, installed []login) error {
	folders, err := c.sys.folders()
	if err != nil {
		return err
	}
	for _, t := range b.Folders {
		if t.Error == "" && !slices.ContainsFunc(folders, func(f folder) bool { return f.Label == t.Label && samePath(f.Path, t.Path) }) {
			return fmt.Errorf("%s đã bị chuyển sang chỗ khác trong phiên", t.Label)
		}
	}
	for _, s := range b.Logins {
		if s.Error == "" && !slices.ContainsFunc(installed, func(l login) bool { return l.Rel == s.Rel && samePath(l.Base, s.Base) }) {
			return fmt.Errorf("dữ liệu %s đã bị chuyển sang chỗ khác trong phiên", s.Label)
		}
	}
	return nil
}

// finalError: dọn lại cũng không chắc hơn. Lần dọn đầu đã đóng ứng dụng nên lần sau không còn thấy dấu hiệu nữa.
type finalError struct{ error }

func (e finalError) Unwrap() error { return e.error }

// Final đánh dấu lỗi không được dọn lại.
func Final(err error) error { return finalError{err} }

// Retryable: dọn thêm lần nữa thì có thể sạch, ví dụ file đang bị khóa.
func Retryable(err error) bool {
	var final finalError
	return !errors.As(err, &final)
}

// steamKnown: Steam mà user dùng phải nằm đúng thư mục cài đọc được, không thì đăng xuất nhầm chỗ.
func (c *Cleaner) steamKnown(installed []login) error {
	const exe = `\steam.exe`
	unknown := Final(errors.New("Steam chạy ở thư mục không xác định được"))
	known := func(dir string) bool {
		return slices.ContainsFunc(installed, func(l login) bool { return l.Late && samePath(l.Base, dir) })
	}
	// Khách thoát Steam trước khi hết phiên thì chỉ còn dấu vết này.
	if dir, err := c.sys.userSteam(); err != nil {
		return err
	} else if dir != "" && !known(dir) {
		return unknown
	}
	all, err := c.sys.processes()
	if err != nil {
		return err
	}
	for _, p := range all {
		if !hasSuffixFold(p.Path, exe) {
			continue
		}
		if !known(p.Path[:len(p.Path)-len(exe)]) {
			return unknown
		}
	}
	return nil
}

func (c *Cleaner) closeApps(ctx context.Context, b *Baseline) error {
	targets, err := c.sessionApps(b)
	if err != nil {
		return err
	}
	for _, p := range targets {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		_ = c.sys.kill(p) // đã tự thoát cũng là lỗi; kết quả thật kiểm ngay dưới
	}
	// Tiến trình vừa bị dừng cần một lúc mới biến mất và nhả file.
	alive := map[string]bool{}
	for _, p := range targets {
		alive[p.key()] = true
	}
	for wait := 0; ; wait++ {
		now, err := c.sys.processes()
		if err != nil {
			return err
		}
		var left []string // PID để chủ máy tra trong Task Manager; tên file là dữ liệu riêng
		for _, p := range now {
			if alive[p.key()] {
				left = append(left, strconv.Itoa(int(p.PID)))
			}
		}
		if len(left) == 0 {
			return nil
		}
		if wait >= 20 {
			return fmt.Errorf("còn %d ứng dụng không đóng được (PID %s)", len(left), strings.Join(left[:min(len(left), 5)], ", "))
		}
		if err := sleep(ctx, 500*time.Millisecond); err != nil {
			return err
		}
	}
}

// sessionApps: tiến trình phải đóng, gồm mọi launcher và trình duyệt cùng những gì mở trong phiên.
func (c *Cleaner) sessionApps(b *Baseline) ([]process, error) {
	all, err := c.sys.processes()
	if err != nil {
		return nil, err
	}
	known := map[string]bool{}
	for _, key := range b.Processes {
		known[key] = true
	}
	byPID := map[uint32]process{}
	for _, p := range all {
		byPID[p.PID] = p
	}
	keep := c.sys.keep()
	var out []process
	for _, p := range all {
		if isAccountApp(p.Path) || !b.missing(groupProcesses) && !known[p.key()] && !keep(p.Path) && !c.ours(p, byPID) {
			out = append(out, p)
		}
	}
	return out, nil
}

// ours: agent hoặc lệnh con của nó (PowerShell, msiexec...), đóng là hỏng việc agent đang làm.
func (c *Cleaner) ours(p process, byPID map[uint32]process) bool {
	for range 32 {
		if p.PID == c.sys.self() {
			return true
		}
		parent, ok := byPID[p.Parent]
		// Windows dùng lại PID: tiến trình sinh sau không thể là cha.
		if !ok || parent.PID == p.PID || parent.Created > p.Created {
			return false
		}
		p = parent
	}
	return false
}

func (c *Cleaner) appsClosed() error {
	all, err := c.sys.processes()
	if err != nil {
		return err
	}
	for _, p := range all {
		if isAccountApp(p.Path) {
			return errors.New("một launcher hoặc trình duyệt đã tự mở lại")
		}
	}
	return nil
}

func (c *Cleaner) clearRegistry(b *Baseline) error {
	now, err := c.sys.registryLogins()
	if err != nil {
		return err
	}
	var errs []error
	for key, value := range now {
		if old, ok := b.Registry[key]; ok && old == value {
			continue
		}
		errs = append(errs, c.sys.clearRegistryLogin(key))
	}
	return errors.Join(errs...)
}

func (c *Cleaner) restoreAutoruns(b *Baseline) error {
	now, err := c.sys.autoruns()
	if err != nil {
		return err
	}
	var errs []error
	for key, value := range now {
		old, ok := b.Autoruns[key]
		if ok && old == value {
			continue
		}
		var restore *setting
		if ok {
			restore = &old
		}
		errs = append(errs, c.sys.setAutorun(key, restore))
	}
	return errors.Join(errs...)
}

// bare bỏ đường dẫn khỏi lỗi hệ thống (tên file là dữ liệu riêng của khách hoặc chủ máy).
func bare(err error) error {
	var path *fs.PathError
	if errors.As(err, &path) {
		return path.Err
	}
	return err
}

func sleep(ctx context.Context, d time.Duration) error {
	t := time.NewTimer(d)
	defer t.Stop()
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-t.C:
		return nil
	}
}

func hasSuffixFold(s, suffix string) bool {
	return len(s) >= len(suffix) && strings.EqualFold(s[len(s)-len(suffix):], suffix)
}
