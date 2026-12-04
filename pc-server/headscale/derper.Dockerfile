# Build binary derper (mã nguồn mở của Tailscale) từ source, cùng base image với pc-server
# (golang:1.26-alpine / alpine:3.22) để nhất quán toolchain trong repo.
# Ghim derper đúng version client Tailscale đã ghim (PinnedTailscaleVersion ở pc-agent/hostsetup.go)
# thay vì @latest — @latest từng kéo về tailscale.com v1.106.4 đòi go >= 1.27.4, build lỗi trên
# golang:1.26-alpine (log thật 2026-12-04, xem decisions-log.md). GOTOOLCHAIN=auto để go tự tải
# toolchain mới hơn nếu version ghim đòi hỏi, không phải đoán đúng version base image.
FROM golang:1.26-alpine AS build
ENV GOTOOLCHAIN=auto
RUN go install tailscale.com/cmd/derper@v1.106.3

FROM alpine:3.22
RUN apk add --no-cache ca-certificates
COPY --from=build /root/go/bin/derper /usr/local/bin/derper
ENTRYPOINT ["/usr/local/bin/derper"]
