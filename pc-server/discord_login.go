package main

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"os"
	"regexp"
	"strings"
	"time"
)

const discordRedirect = "http://127.0.0.1:47831/discord/callback"

var discordVerifier = regexp.MustCompile("^[A-Za-z0-9_-]{43,128}$")

type discordLogin struct {
	clientID, secret string
	client           *http.Client
}

func registerDiscord(mux *http.ServeMux, login discordLogin) {
	mux.HandleFunc("GET /api/v1/pilot/discord", requireTLS(login.config))
	mux.HandleFunc("POST /api/v1/pilot/discord", requireTLS(login.exchange))
}

func discordFromEnv() discordLogin {
	return discordLogin{os.Getenv("DISCORD_CLIENT_ID"), os.Getenv("DISCORD_CLIENT_SECRET"), &http.Client{
		Timeout: 8 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}}
}

func (d discordLogin) config(w http.ResponseWriter, r *http.Request) {
	if d.clientID == "" || d.secret == "" {
		http.Error(w, "Discord login unavailable", 503)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(map[string]string{"client_id": d.clientID, "redirect_uri": discordRedirect})
}

func (d discordLogin) discordUser(ctx context.Context, code, verifier string) (string, error) {
	return d.exchangeIdentity(ctx, code, verifier, discordRedirect)
}
func (d discordLogin) exchangeIdentity(ctx context.Context, code, verifier, redirect string) (string, error) {
	form := url.Values{"grant_type": {"authorization_code"}, "redirect_uri": {redirect}, "code": {code}, "code_verifier": {verifier}}
	req, err := http.NewRequestWithContext(ctx, "POST", "https://discord.com/api/v10/oauth2/token", strings.NewReader(form.Encode()))
	if err != nil {
		return "", err
	}
	req.SetBasicAuth(d.clientID, d.secret)
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	res, err := d.client.Do(req)
	if err != nil {
		return "", err
	}
	defer res.Body.Close()
	var token struct {
		Access string `json:"access_token"`
	}
	if res.StatusCode != 200 || json.NewDecoder(io.LimitReader(res.Body, 16384)).Decode(&token) != nil || token.Access == "" {
		return "", errors.New("Discord denied exchange")
	}
	req, err = http.NewRequestWithContext(ctx, "GET", "https://discord.com/api/v10/users/@me", nil)
	if err != nil {
		return "", err
	}
	req.Header.Set("Authorization", "Bearer "+token.Access)
	me, err := d.client.Do(req)
	if err != nil {
		return "", err
	}
	defer me.Body.Close()
	var user struct{ ID string }
	if me.StatusCode != 200 || json.NewDecoder(io.LimitReader(me.Body, 16384)).Decode(&user) != nil || user.ID == "" {
		return "", errors.New("Discord identity unavailable")
	}
	return user.ID, nil
}

func (d discordLogin) exchange(w http.ResponseWriter, r *http.Request) {
	if d.clientID == "" || d.secret == "" {
		http.Error(w, "Discord login unavailable", 503)
		return
	}
	var body struct{ Code, Verifier string }
	if json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&body) != nil || body.Code == "" || !discordVerifier.MatchString(body.Verifier) {
		http.Error(w, "invalid request", 400)
		return
	}
	id, err := d.discordUser(r.Context(), body.Code, body.Verifier)
	if err != nil {
		http.Error(w, "Discord login failed", 401)
		return
	}
	var token [32]byte
	rand.Read(token[:])
	hash := sha256.Sum256(token[:])
	tx, err := db.BeginTx(r.Context(), nil)
	if err != nil {
		http.Error(w, "database unavailable", 503)
		return
	}
	defer tx.Rollback()
	var owner string
	err = tx.QueryRow("SELECT renter FROM pilot_discord_accounts WHERE discord_id=?", id).Scan(&owner)
	if errors.Is(err, sql.ErrNoRows) {
		http.Error(w, "account not invited", 403)
		return
	}
	if err == nil {
		_, err = tx.Exec("DELETE FROM pilot_logins WHERE expires<=unixepoch()")
	}
	if err == nil {
		_, err = tx.Exec("INSERT INTO pilot_logins(token_hash,discord_id,renter,expires) VALUES(?,?,?,unixepoch()+86400*2)", hash[:], id, owner)
	}
	if err != nil || tx.Commit() != nil {
		http.Error(w, "database unavailable", 503)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(map[string]string{"token": hex.EncodeToString(token[:])})
}
