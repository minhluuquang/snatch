package main

import (
	"crypto/rand"
	"embed"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"os"
	"runtime"
	"time"

	"github.com/snatch-app/snatch-setup/internal/installer"
	"github.com/snatch-app/snatch-setup/internal/ui"
)

//go:embed payload/*
var payloadFS embed.FS

func randomToken() string {
	b := make([]byte, 16)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}

func loadPayload() (extZip []byte, helperBin []byte) {
	extZip, _ = payloadFS.ReadFile("payload/extension.zip")
	helperName := "payload/snatch-helper"
	if runtime.GOOS == "windows" {
		helperName = "payload/snatch-helper.exe"
	}
	helperBin, _ = payloadFS.ReadFile(helperName)
	return extZip, helperBin
}

func main() {
	extZip, helperBin := loadPayload()
	engine := installer.NewEngine(extZip, helperBin)
	token := randomToken()

	// Start installation immediately in background so Step 1 finishes in seconds
	go engine.Run()

	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		fmt.Fprintf(os.Stderr, "failed to start setup server: %v\n", err)
		os.Exit(1)
	}

	quitCh := make(chan struct{}, 1)

	checkAuth := func(r *http.Request) bool {
		return r.Header.Get("X-Snatch-Token") == token || r.URL.Query().Get("token") == token
	}

	mux := http.NewServeMux()
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		_, _ = w.Write(ui.IndexHTML)
	})
	mux.HandleFunc("/api/state", func(w http.ResponseWriter, r *http.Request) {
		if !checkAuth(r) {
			http.Error(w, "forbidden", http.StatusForbidden)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(engine.Snapshot())
	})
	mux.HandleFunc("/api/connected", func(w http.ResponseWriter, r *http.Request) {
		if !checkAuth(r) {
			http.Error(w, "forbidden", http.StatusForbidden)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]bool{"connected": engine.CheckConnected()})
	})
	mux.HandleFunc("/api/copy-path", func(w http.ResponseWriter, r *http.Request) {
		if !checkAuth(r) {
			http.Error(w, "forbidden", http.StatusForbidden)
			return
		}
		_ = installer.CopyToClipboard(installer.DefaultExtensionDir())
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"ok":true}`))
	})
	mux.HandleFunc("/api/open-folder", func(w http.ResponseWriter, r *http.Request) {
		if !checkAuth(r) {
			http.Error(w, "forbidden", http.StatusForbidden)
			return
		}
		_ = installer.OpenFolder(installer.DefaultExtensionDir())
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"ok":true}`))
	})
	mux.HandleFunc("/api/quit", func(w http.ResponseWriter, r *http.Request) {
		if !checkAuth(r) {
			http.Error(w, "forbidden", http.StatusForbidden)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"ok":true}`))
		select {
		case quitCh <- struct{}{}:
		default:
		}
	})

	srv := &http.Server{Handler: mux}
	go func() { _ = srv.Serve(ln) }()

	wizardURL := fmt.Sprintf("http://%s/?token=%s", ln.Addr().String(), token)
	if os.Getenv("SNATCH_SETUP_NO_BROWSER") == "" {
		_ = installer.LaunchAppWindow(wizardURL)
	} else {
		fmt.Println("SNATCH_SETUP_URL=" + wizardURL)
	}

	select {
	case <-quitCh:
		time.Sleep(250 * time.Millisecond)
	case <-time.After(15 * time.Minute):
	}
}
