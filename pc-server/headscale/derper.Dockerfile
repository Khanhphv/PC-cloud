# Build binary derper (mã nguồn mở của Tailscale) từ source, cùng base image với pc-server
# (golang:1.26-alpine / alpine:3.22) để nhất quán toolchain trong repo.
FROM golang:1.26-alpine AS build
RUN go install tailscale.com/cmd/derper@latest

FROM alpine:3.22
RUN apk add --no-cache ca-certificates
COPY --from=build /root/go/bin/derper /usr/local/bin/derper
ENTRYPOINT ["/usr/local/bin/derper"]
