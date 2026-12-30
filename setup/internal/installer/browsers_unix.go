//go:build !windows

package installer

import (
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
)

type browserTarget struct {
	Name    string
	BaseDir string
	Force   bool
}

func registerAllBrowsers(hostName, extID, helperPath string) ([]string, error) {
	home, _ := os.UserHomeDir()

	var targets []browserTarget
	if runtime.GOOS == "darwin" {
		appSupport := filepath.Join(home, "Library", "Application Support")
		targets = []browserTarget{
			{Name: "Chrome", BaseDir: filepath.Join(appSupport, "Google", "Chrome"), Force: true},
			{Name: "BrowserOS", BaseDir: filepath.Join(appSupport, "BrowserClaw")},
			{Name: "BrowserOS", BaseDir: filepath.Join(appSupport, "BrowserOS")},
			{Name: "Brave", BaseDir: filepath.Join(appSupport, "BraveSoftware", "Brave-Browser")},
			{Name: "Edge", BaseDir: filepath.Join(appSupport, "Microsoft Edge")},
			{Name: "Arc", BaseDir: filepath.Join(appSupport, "Arc", "User Data")},
			{Name: "Vivaldi", BaseDir: filepath.Join(appSupport, "Vivaldi")},
			{Name: "Opera", BaseDir: filepath.Join(appSupport, "com.operasoftware.Opera")},
			{Name: "Chromium", BaseDir: filepath.Join(appSupport, "Chromium")},
		}
	} else {
		cfg := filepath.Join(home, ".config")
		targets = []browserTarget{
			{Name: "Chrome", BaseDir: filepath.Join(cfg, "google-chrome"), Force: true},
			{Name: "Brave", BaseDir: filepath.Join(cfg, "BraveSoftware", "Brave-Browser")},
			{Name: "Edge", BaseDir: filepath.Join(cfg, "microsoft-edge")},
			{Name: "Vivaldi", BaseDir: filepath.Join(cfg, "vivaldi")},
			{Name: "Chromium", BaseDir: filepath.Join(cfg, "chromium")},
		}
	}

	manifest := map[string]interface{}{
		"name":            hostName,
		"description":     "Snatch local yt-dlp + extension updater helper",
		"path":            helperPath,
		"type":            "stdio",
		"allowed_origins": []string{"chrome-extension://" + extID + "/"},
	}
	data, err := json.MarshalIndent(manifest, "", "  ")
	if err != nil {
		return nil, err
	}

	seen := make(map[string]bool)
	var registered []string

	for _, t := range targets {
		if !t.Force {
			if info, err := os.Stat(t.BaseDir); err != nil || !info.IsDir() {
				continue
			}
		}
		dir := filepath.Join(t.BaseDir, "NativeMessagingHosts")
		if err := os.MkdirAll(dir, 0o755); err != nil {
			continue
		}
		if err := os.WriteFile(filepath.Join(dir, hostName+".json"), data, 0o644); err != nil {
			continue
		}
		if !seen[t.Name] {
			seen[t.Name] = true
			registered = append(registered, t.Name)
		}
	}
	return registered, nil
}

func CopyToClipboard(text string) error {
	if runtime.GOOS == "darwin" {
		cmd := exec.Command("pbcopy")
		cmd.Stdin = strings.NewReader(text)
		return cmd.Run()
	}
	for _, tool := range [][]string{{"wl-copy"}, {"xclip", "-selection", "clipboard"}} {
		if p, err := exec.LookPath(tool[0]); err == nil {
			cmd := exec.Command(p, tool[1:]...)
			cmd.Stdin = strings.NewReader(text)
			return cmd.Run()
		}
	}
	return nil
}

func OpenFolder(path string) error {
	if runtime.GOOS == "darwin" {
		return exec.Command("open", path).Start()
	}
	return exec.Command("xdg-open", path).Start()
}

func LaunchAppWindow(url string) error {
	if runtime.GOOS == "darwin" {
		// Try launching a clean frameless --app window in an installed Chromium browser
		browsers := []string{
			"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
			"/Applications/BrowserOS neo.app/Contents/MacOS/BrowserOS neo",
			"/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
			"/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
		}
		for _, bin := range browsers {
			if _, err := os.Stat(bin); err == nil {
				cmd := exec.Command(bin, "--app="+url, "--window-size=540,680")
				if err := cmd.Start(); err == nil {
					return nil
				}
			}
		}
		return exec.Command("open", url).Start()
	}
	for _, bin := range []string{"google-chrome", "chromium", "brave-browser", "microsoft-edge"} {
		if p, err := exec.LookPath(bin); err == nil {
			cmd := exec.Command(p, "--app="+url, "--window-size=540,680")
			if err := cmd.Start(); err == nil {
				return nil
			}
		}
	}
	return exec.Command("xdg-open", url).Start()
}

func adHocSignIfMac(binPath string) {
	if runtime.GOOS == "darwin" {
		_ = exec.Command("codesign", "-s", "-", "--force", binPath).Run()
	}
}
