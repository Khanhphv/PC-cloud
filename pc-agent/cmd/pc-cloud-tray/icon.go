package main

import (
	"math"

	"pc-agent/internal/traystate"
)

// Màu chấm trạng thái (RGB), cùng nghĩa với web (web/src/lib/pcs.ts): đỏ = cần xử lý, vàng = chờ dọn, xám = offline.
var levelColor = map[string][3]uint8{
	traystate.LevelReady:     {0x22, 0xc5, 0x5e}, // xanh lá
	traystate.ViewRented:     {0x3b, 0x82, 0xf6}, // xanh dương
	traystate.LevelChecking:  {0x9c, 0xa3, 0xaf}, // xám, vẽ vòng rỗng
	traystate.LevelAttention: {0xef, 0x44, 0x44}, // đỏ
	traystate.ViewCleaning:   {0xf5, 0x9e, 0x0b}, // vàng cam
	traystate.LevelOffline:   {0x9c, 0xa3, 0xaf}, // xám đặc
}

type rgba struct{ r, g, b, a float64 }

// over: chồng màu c (straight alpha) lên dst.
func over(dst rgba, c rgba) rgba {
	a := c.a + dst.a*(1-c.a)
	if a == 0 {
		return rgba{}
	}
	mix := func(x, y float64) float64 { return (x*c.a + y*dst.a*(1-c.a)) / a }
	return rgba{mix(c.r, dst.r), mix(c.g, dst.g), mix(c.b, dst.b), a}
}

func inRoundRect(x, y, x0, y0, x1, y1, r float64) bool {
	if x < x0 || x > x1 || y < y0 || y > y1 {
		return false
	}
	cx := math.Max(x0+r, math.Min(x, x1-r))
	cy := math.Max(y0+r, math.Min(y, y1-r))
	return (x-cx)*(x-cx)+(y-cy)*(y-cy) <= r*r
}

// iconPixels vẽ icon size×size: màn hình máy tính (nền xám đậm, viền sáng — nhìn rõ trên cả
// taskbar sáng lẫn tối) + chấm màu trạng thái ở góc dưới phải. Trả BGRA straight alpha, dòng
// trên cùng trước (đúng định dạng DIB top-down 32bpp mà CreateIconIndirect nhận).
// Vẽ trên lưới đơn vị 16×16, khử răng cưa bằng siêu lấy mẫu 4×4.
func iconPixels(level string, size int) []byte {
	dot, ok := levelColor[level]
	if !ok {
		level, dot = traystate.LevelChecking, levelColor[traystate.LevelChecking]
	}
	hollow := level == traystate.LevelChecking
	border := rgba{0.89, 0.91, 0.94, 1}
	screen := rgba{0.20, 0.25, 0.33, 1}
	dark := rgba{0.07, 0.09, 0.15, 1}
	status := rgba{float64(dot[0]) / 255, float64(dot[1]) / 255, float64(dot[2]) / 255, 1}

	shade := func(x, y float64) rgba { // x, y trong [0,16)
		var c rgba
		// thân màn hình + chân đế
		if inRoundRect(x, y, 0.5, 1.5, 15.5, 11.5, 1.6) {
			c = border
			if inRoundRect(x, y, 1.7, 2.7, 14.3, 10.3, 0.8) {
				c = screen
			}
		}
		if inRoundRect(x, y, 6.5, 11.5, 9.5, 13.5, 0) || inRoundRect(x, y, 4, 13.2, 12, 14.6, 0.6) {
			c = border
		}
		// chấm trạng thái có viền tối tách khỏi màn hình
		dx, dy := x-12, y-12
		d := math.Sqrt(dx*dx + dy*dy)
		if d <= 4.2 {
			c = over(c, dark)
		}
		if d <= 3.2 && (!hollow || d >= 1.9) {
			c = status
		}
		return c
	}

	const ss = 4
	out := make([]byte, size*size*4)
	scale := 16 / float64(size)
	for py := 0; py < size; py++ {
		for px := 0; px < size; px++ {
			var r, g, b, a float64
			for sy := 0; sy < ss; sy++ {
				for sx := 0; sx < ss; sx++ {
					c := shade((float64(px)+(float64(sx)+0.5)/ss)*scale, (float64(py)+(float64(sy)+0.5)/ss)*scale)
					r, g, b, a = r+c.r*c.a, g+c.g*c.a, b+c.b*c.a, a+c.a
				}
			}
			i := (py*size + px) * 4
			if a > 0 {
				out[i+0] = uint8(math.Round(b / a * 255))
				out[i+1] = uint8(math.Round(g / a * 255))
				out[i+2] = uint8(math.Round(r / a * 255))
				out[i+3] = uint8(math.Round(a / (ss * ss) * 255))
			}
		}
	}
	return out
}
