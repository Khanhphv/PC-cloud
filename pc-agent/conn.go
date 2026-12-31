// Kết nối WebSocket tới server và xử lý lệnh server gửi xuống.
package main

import (
	"context"
	"encoding/binary"
	"encoding/json"
	"errors"
	"log"
	"net/http"
	"time"

	"github.com/gorilla/websocket"

	"pc-agent/internal/collect"
	"pc-agent/internal/hostsetup"
	"pc-agent/internal/proto"
	"pc-agent/internal/traystate"
)

// maxLogEnvelopesPerIteration: số envelope agent.log gửi tối đa mỗi vòng trước khi quay lại xét
// ob — xem comment ở chỗ dùng.
const maxLogEnvelopesPerIteration = 5

func runConn(ctx context.Context, url, token, agentID string, hello proto.Hello,
	ob, logOb *outbox, pings *pingStats, cmds *cmdHandler) error {

	h := http.Header{}
	h.Set("Authorization", "Bearer "+token)
	h.Set("X-Agent-ID", agentID)
	cmds.tray.SetConn(traystate.ConnConnecting, nil)
	d := websocket.Dialer{HandshakeTimeout: 10 * time.Second}
	conn, resp, err := d.DialContext(ctx, url, h)
	if err != nil {
		if resp != nil && resp.StatusCode == http.StatusUnauthorized {
			err = errUnauthorized
		}
		cmds.tray.SetConn(traystate.ConnDisconnected, err)
		return err
	}
	defer conn.Close()
	log.Println("đã kết nối server")
	cmds.tray.SetConn(traystate.ConnConnected, nil)
	defer func() { cmds.tray.SetConn(traystate.ConnDisconnected, nil) }()

	if err := writeEnv(conn, envelope(agentID, proto.TypeHello, hello)); err != nil {
		return err
	}

	// đo RTT bằng ping/pong; payload = số thứ tự ping
	conn.SetPongHandler(func(data string) error {
		if len(data) == 8 {
			pings.recv(binary.BigEndian.Uint64([]byte(data)))
		}
		return nil
	})

	readErr := make(chan error, 1)
	go func() {
		for {
			_, msg, err := conn.ReadMessage()
			if err != nil {
				readErr <- err
				return
			}
			var cmd proto.Command
			if json.Unmarshal(msg, &cmd) == nil {
				cmds.handle(ctx, cmd)
			}
		}
	}()

	healthCtx, cancelHealth := context.WithCancel(ctx)
	defer cancelHealth()
	healthReports := make(chan hostsetup.Health)
	go func() {
		ticker := time.NewTicker(8 * time.Second)
		defer ticker.Stop()
		for {
			probe, cancel := context.WithTimeout(healthCtx, 4*time.Second)
			health := cmds.mgr.Health(probe)
			cancel()
			health.CanClean = cmds.cleaner != nil
			health.CanSwitchTailnet = cmds.mgr.CanSwitchTailnet()
			if guard, err := readGuard(exeDir()); err == nil {
				health = hideBlockedHost(health, cmds.mgr.PilotFirewallError(), guard, time.Now().UnixMilli())
			}
			select {
			case healthReports <- health:
			case <-healthCtx.Done():
				return
			}
			select {
			case <-ticker.C:
			case <-healthCtx.Done():
				return
			}
		}
	}()
	pingTick := time.NewTicker(2 * time.Second)
	defer pingTick.Stop()

	for {
		// gửi hết message đang chờ (gồm cả message tích lại khi mất mạng) — ob (metrics/hello/
		// host-status) trước, logOb (agent.log) sau: log dồn dập lúc lỗi không được chiếm chỗ
		// của các message quan trọng hơn cho việc kết nối lại/pairing.
		for {
			env, ok := ob.Peek()
			if !ok {
				break
			}
			if err := writeEnv(conn, env); err != nil {
				return err
			}
			ob.Pop()
		}
		// Tối đa maxLogEnvelopesPerIteration/lần, không xả hết logOb 1 mạch: sau khi mất mạng lâu
		// rồi nối lại, logOb có thể tồn rất nhiều envelope — xả hết liền sẽ trễ việc quay lại
		// kiểm tra ob (vd pair result vừa Push trong lúc đang xả) tới vòng for ngoài kế tiếp.
		for i := 0; i < maxLogEnvelopesPerIteration; i++ {
			env, ok := logOb.Peek()
			if !ok {
				break
			}
			if err := writeEnv(conn, env); err != nil {
				return err
			}
			logOb.Pop()
		}
		if _, ok := logOb.Peek(); ok {
			continue // còn backlog logOb: lặp lại ngay (ob được xét lại ở đầu vòng), không chờ select
		}

		select {
		case <-ctx.Done():
			_ = conn.WriteControl(websocket.CloseMessage,
				websocket.FormatCloseMessage(websocket.CloseNormalClosure, "bye"), time.Now().Add(time.Second))
			return nil
		case err := <-readErr:
			return err
		case health := <-healthReports:
			if err := writeEnv(conn, envelope(agentID, "host.health", health)); err != nil {
				return err
			}
		case <-ob.notify:
		case <-logOb.notify:
		case <-pingTick.C:
			b := make([]byte, 8)
			binary.BigEndian.PutUint64(b, pings.next())
			if err := conn.WriteControl(websocket.PingMessage, b, time.Now().Add(5*time.Second)); err != nil {
				return err
			}
		}
	}
}

func writeEnv(conn *websocket.Conn, env proto.Envelope) error {
	_ = conn.SetWriteDeadline(time.Now().Add(10 * time.Second))
	return conn.WriteJSON(env)
}

func envelope(agentID, typ string, data any) proto.Envelope {
	raw, _ := json.Marshal(data)
	return proto.Envelope{Type: typ, AgentID: agentID, TS: time.Now().Unix(), Data: raw}
}

type cmdHandler struct {
	installKey  string
	agentID     string
	ob          *outbox
	mgr         *hostsetup.Manager
	netTrigger  chan<- string
	hostRefresh chan<- struct{}
	updater     *agentUpdater
	tray        *trayPublisher
	cleaner     *pilotCleaner
}

func (h *cmdHandler) handle(ctx context.Context, cmd proto.Command) {
	switch cmd.Type {
	case "pilot.status":
		var state traystate.ServerStatus
		if h.installKey != "" && json.Unmarshal(cmd.Data, &state) == nil {
			h.tray.SetServer(state)
			h.cleaner.follow(state)
			if h.mgr != nil {
				// Đã liên kết chủ máy = host pilot: agent được cài đè Sunshine bản vá (hostsetup).
				h.mgr.SetPilotLinked(state.Account != "")
			}
		}
	case "pilot.lease":
		var g pilotGuard
		if json.Unmarshal(cmd.Data, &g) == nil {
			// Vòng đọc lệnh đứng chờ ở đây: một lệnh con treo thì máy vẫn online mà không nhận lệnh nào nữa.
			leaseCtx, cancel := context.WithTimeout(ctx, pilotLeaseTimeout)
			err := h.applyLease(leaseCtx, g)
			cancel()
			if err != nil {
				log.Printf("pilot lease: %v", err)
				h.ob.Push(envelope(h.agentID, "pilot.lease-error", newPilotRefusal(g, err)))
			} else {
				if stored, e := readGuard(exeDir()); e == nil && stored.Attempt == g.Attempt {
					g.Committed = stored.Committed
					h.ob.Push(envelope(h.agentID, "pilot.lease-ack", g))
				}
			}
		}
	case "pilot.clean":
		var job struct {
			Attempt string `json:"attempt"`
		}
		if json.Unmarshal(cmd.Data, &job) == nil {
			h.cleaner.start(ctx, job.Attempt)
		}
	case "agent.update", "agent.update-approved", "agent.update-confirmed":
		if h.updater != nil {
			h.updater.handle(cmd)
		}
	case proto.CmdNetworkTest:
		log.Println("server yêu cầu test mạng")
		select {
		case h.netTrigger <- "server":
		default:
		}
	case proto.CmdHostRefresh:
		h.refresh()
	case proto.CmdSunshinePair:
		var req proto.PairRequest
		_ = json.Unmarshal(cmd.Data, &req)
		go func() {
			log.Printf("server yêu cầu ghép nối Moonlight (%s)", req.Name)
			res := proto.PairResult{ReqID: req.ReqID, OK: true}
			if err := h.pairWithGuard(ctx, req); err != nil {
				res.OK, res.Error = false, err.Error()
				log.Printf("ghép nối lỗi: %v", err)
			} else {
				log.Println("ghép nối thành công")
			}
			h.ob.Push(envelope(h.agentID, proto.TypePairResult, res))
			h.refresh()
		}()
	case proto.CmdTailscaleSetup:
		var ts proto.TailscaleSetup
		_ = json.Unmarshal(cmd.Data, &ts)
		go func() {
			log.Println("server yêu cầu cài/kết nối Tailscale")
			if err := h.mgr.SetupTailscale(ctx, ts); err != nil {
				log.Printf("tailscale lỗi: %v", err)
			}
			h.refresh()
		}()
	case "tailscale.switch":
		var ts proto.TailscaleSetup
		_ = json.Unmarshal(cmd.Data, &ts)
		go func() {
			switched, err := h.mgr.SwitchTailscale(ctx, ts, collect.IdleSeconds)
			if err != nil {
				log.Printf("tailscale: %v", err)
			}
			h.ob.Push(envelope(h.agentID, "tailscale.switch-result", newTailnetResult(switched, err)))
			h.refresh()
		}()
	default:
		log.Printf("bỏ qua lệnh không hỗ trợ: %q", cmd.Type)
	}
}

// tailnetResult: message tailscale.switch-result. switched thì server báo chủ máy, busy thì server gửi lại lệnh sau.
type tailnetResult struct {
	Status string `json:"status"` // switched | unchanged | busy | failed
}

func newTailnetResult(switched bool, err error) tailnetResult {
	switch {
	case switched: // vào được mạng rồi thì lỗi còn lại chỉ là dọn file
		return tailnetResult{"switched"}
	case errors.Is(err, hostsetup.ErrTailnetBusy):
		return tailnetResult{"busy"}
	case err != nil:
		return tailnetResult{"failed"}
	}
	return tailnetResult{"unchanged"}
}

func (h *cmdHandler) refresh() {
	select {
	case h.hostRefresh <- struct{}{}:
	default:
	}
}

func (h *cmdHandler) pairWithGuard(ctx context.Context, req proto.PairRequest) error {
	if h.installKey == "" {
		return h.mgr.Pair(ctx, req)
	}
	return withPilotLock(func() error {
		g, err := readGuard(exeDir())
		if err != nil {
			return err
		}
		if g.Attempt == "" || req.Name != "pc-cloud-"+g.Attempt || g.Phase == "cleaned" || time.Now().UnixMilli() >= g.Until {
			return errors.New("pairing requires a live pilot lease")
		}
		return h.mgr.Pair(ctx, req)
	})
}

// applyLease thực hiện lệnh phiên thuê, kèm phần tự dọn. Server chỉ cho khách ghép nối sau khi nhận xác nhận của lệnh
// giữ máy, nên bản chụp luôn có trước khi khách vào.
func (h *cmdHandler) applyLease(ctx context.Context, g pilotGuard) error {
	if g.Phase == "arming" {
		// Bộ dọn treo thì từ chối sớm: chờ hết hạn của lệnh thì khách cũng hết giờ chờ hình mà không biết vì sao.
		stopCtx, cancel := context.WithTimeout(ctx, 30*time.Second)
		err := h.cleaner.stop(stopCtx)
		cancel()
		if err != nil {
			return err
		}
	}
	if err := applyPilotGuard(ctx, exeDir(), g, h.mgr); err != nil {
		return err
	}
	if g.Phase == "arming" {
		h.cleaner.capture(ctx, g.Attempt)
	}
	return nil
}
