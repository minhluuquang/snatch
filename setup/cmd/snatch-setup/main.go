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

	// Fresh install starts immediately; existing install opens Smart Hub
	if engine.Snapshot().Phase == "installing" {
		go engine.Run()
	}

	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		fmt.Fprintf(os.Stderr, "failed to start setup server: %v\n", err)
		os.Exit(1)
	}

	quitCh := make(chan struct{}, 1)
	var host *nativeHost

	checkAuth := func(r *http.Request) bool {
		return r.Header.Get("X-Snatch-Token") == token || r.URL.Query().Get("token") == token
	}

	writeJSON := func(w http.ResponseWriter, v interface{}) {
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(v)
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
		writeJSON(w, engine.Snapshot())
	})
	mux.HandleFunc("/api/phase", func(w http.ResponseWriter, r *http.Request) {
		if !checkAuth(r) {
			http.Error(w, "forbidden", http.StatusForbidden)
			return
		}
		var body struct{ Phase string `json:"phase"` }
		_ = json.NewDecoder(r.Body).Decode(&body)
		if body.Phase != "" {
			engine.SetPhase(body.Phase)
		}
		writeJSON(w, engine.Snapshot())
	})
	mux.HandleFunc("/api/install", func(w http.ResponseWriter, r *http.Request) {
		if !checkAuth(r) {
			http.Error(w, "forbidden", http.StatusForbidden)
			return
		}
		engine.StartInstallAsync()
		writeJSON(w, engine.Snapshot())
	})
	mux.HandleFunc("/api/uninstall", func(w http.ResponseWriter, r *http.Request) {
		if !checkAuth(r) {
			http.Error(w, "forbidden", http.StatusForbidden)
			return
		}
		engine.Uninstall()
		writeJSON(w, engine.Snapshot())
	})
	mux.HandleFunc("/api/select-browser", func(w http.ResponseWriter, r *http.Request) {
		if !checkAuth(r) {
			http.Error(w, "forbidden", http.StatusForbidden)
			return
		}
		var body struct{ ID string `json:"id"` }
		_ = json.NewDecoder(r.Body).Decode(&body)
		_, _ = engine.SelectBrowser(body.ID)
		writeJSON(w, engine.Snapshot())
	})
	mux.HandleFunc("/api/window-mode", func(w http.ResponseWriter, r *http.Request) {
		if !checkAuth(r) {
			http.Error(w, "forbidden", http.StatusForbidden)
			return
		}
		var body struct{ Mode string `json:"mode"` }
		_ = json.NewDecoder(r.Body).Decode(&body)
		if host != nil && body.Mode != "" {
			host.SetMode(body.Mode)
		}
		writeJSON(w, map[string]bool{"ok": true})
	})
	mux.HandleFunc("/api/connected", func(w http.ResponseWriter, r *http.Request) {
		if !checkAuth(r) {
			http.Error(w, "forbidden", http.StatusForbidden)
			return
		}
		writeJSON(w, map[string]bool{"connected": engine.CheckConnected()})
	})
	mux.HandleFunc("/api/copy-path", func(w http.ResponseWriter, r *http.Request) {
		if !checkAuth(r) {
			http.Error(w, "forbidden", http.StatusForbidden)
			return
		}
		_ = installer.CopyToClipboard(installer.DefaultExtensionDir())
		writeJSON(w, map[string]bool{"ok": true})
	})
	mux.HandleFunc("/api/copy-text", func(w http.ResponseWriter, r *http.Request) {
		if !checkAuth(r) {
			http.Error(w, "forbidden", http.StatusForbidden)
			return
		}
		var body struct{ Text string `json:"text"` }
		_ = json.NewDecoder(r.Body).Decode(&body)
		if body.Text != "" {
			_ = installer.CopyToClipboard(body.Text)
		}
		writeJSON(w, map[string]bool{"ok": true})
	})
	mux.HandleFunc("/api/open-folder", func(w http.ResponseWriter, r *http.Request) {
		if !checkAuth(r) {
			http.Error(w, "forbidden", http.StatusForbidden)
			return
		}
		_ = installer.OpenFolder(installer.DefaultExtensionDir())
		writeJSON(w, map[string]bool{"ok": true})
	})
	mux.HandleFunc("/api/quit", func(w http.ResponseWriter, r *http.Request) {
		if !checkAuth(r) {
			http.Error(w, "forbidden", http.StatusForbidden)
			return
		}
		writeJSON(w, map[string]bool{"ok": true})
		select {
		case quitCh <- struct{}{}:
		default:
		}
	})

	srv := &http.Server{Handler: mux}
	go func() { _ = srv.Serve(ln) }()

	wizardURL := fmt.Sprintf("http://%s/?token=%s", ln.Addr().String(), token)
	host = startNativeUI(wizardURL, quitCh)
	host.Run()
}
