# ---- build ----
FROM golang:1.26-alpine AS build
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY . .
RUN CGO_ENABLED=0 go build -ldflags "-s -w" -o /out/pc-server .

# ---- run ----
FROM alpine:3.22
RUN apk add --no-cache ca-certificates tzdata && adduser -D -u 10001 app && mkdir /data && chown app /data
USER app
COPY --from=build /out/pc-server /usr/local/bin/pc-server
VOLUME /data
EXPOSE 8080
ENTRYPOINT ["pc-server", "-addr", ":8080", "-db", "/data/pcdata.db"]
