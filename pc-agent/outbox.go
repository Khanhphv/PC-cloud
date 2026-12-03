// Hàng đợi message có giới hạn, giữ lại khi mất mạng.
package main

import (
	"sync"

	"pc-agent/internal/proto"
)

type outbox struct {
	mu     sync.Mutex
	q      []proto.Envelope
	max    int
	notify chan struct{}
}

func newOutbox(max int) *outbox { return &outbox{max: max, notify: make(chan struct{}, 1)} }

func (o *outbox) Push(e proto.Envelope) {
	o.mu.Lock()
	o.q = append(o.q, e)
	if len(o.q) > o.max {
		o.q = o.q[len(o.q)-o.max:] // bỏ message cũ nhất
	}
	o.mu.Unlock()
	select {
	case o.notify <- struct{}{}:
	default:
	}
}

func (o *outbox) Peek() (proto.Envelope, bool) {
	o.mu.Lock()
	defer o.mu.Unlock()
	if len(o.q) == 0 {
		return proto.Envelope{}, false
	}
	return o.q[0], true
}

func (o *outbox) Pop() {
	o.mu.Lock()
	if len(o.q) > 0 {
		o.q = o.q[1:]
	}
	o.mu.Unlock()
}

func (o *outbox) Len() int { o.mu.Lock(); defer o.mu.Unlock(); return len(o.q) }
