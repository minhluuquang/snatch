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

func DetectInstalledBrowsers() []InstalledBrowser {
	if runtime.GOOS == "darwin" {
		specs := []struct {
			id, name, extURL string
			paths            []string
		}{
			{"chrome", "Google Chrome", "chrome://extensions", []string{"/Applications/Google Chrome.app"}},
			{"browseros", "BrowserOS", "chrome://extensions", []string{"/Applications/BrowserOS neo.app", "/Applications/BrowserOS.app"}},
			{"brave", "Brave", "brave://extensions", []string{"/Applications/Brave Browser.app"}},
			{"arc", "Arc", "arc://extensions", []string{"/Applications/Arc.app"}},
			{"edge", "Microsoft Edge", "edge://extensions", []string{"/Applications/Microsoft Edge.app"}},
			{"vivaldi", "Vivaldi", "vivaldi://extensions", []string{"/Applications/Vivaldi.app"}},
		}
		var out []InstalledBrowser
		for _, s := range specs {
			for _, p := range s.paths {
				if _, err := os.Stat(p); err == nil {
					out = append(out, InstalledBrowser{ID: s.id, Name: s.name, ExtensionsURL: s.extURL, ExePath: p})
					break
				}
			}
		}
		return out
	}

	specs := []struct{ id, name, extURL, bin string }{
		{"chrome", "Google Chrome", "chrome://extensions", "google-chrome"},
		{"brave", "Brave", "brave://extensions", "brave-browser"},
		{"edge", "Microsoft Edge", "edge://extensions", "microsoft-edge"},
		{"chromium", "Chromium", "chrome://extensions", "chromium"},
	}
	var out []InstalledBrowser
	for _, s := range specs {
		if p, err := exec.LookPath(s.bin); err == nil {
			out = append(out, InstalledBrowser{ID: s.id, Name: s.name, ExtensionsURL: s.extURL, ExePath: p})
		}
	}
	return out
}

func ActivateBrowser(b InstalledBrowser) error {
	if b.ExePath == "" {
		return nil
	}
	if runtime.GOOS == "darwin" {
		return exec.Command("open", "-a", b.ExePath).Start()
	}
	return exec.Command(b.ExePath).Start()
}

func unixTargets() []browserTarget {
	home, _ := os.UserHomeDir()
	if runtime.GOOS == "darwin" {
		appSupport := filepath.Join(home, "Library", "Application Support")
		return []browserTarget{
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
	}
	cfg := filepath.Join(home, ".config")
	return []browserTarget{
		{Name: "Chrome", BaseDir: filepath.Join(cfg, "google-chrome"), Force: true},
		{Name: "Brave", BaseDir: filepath.Join(cfg, "BraveSoftware", "Brave-Browser")},
		{Name: "Edge", BaseDir: filepath.Join(cfg, "microsoft-edge")},
		{Name: "Vivaldi", BaseDir: filepath.Join(cfg, "vivaldi")},
		{Name: "Chromium", BaseDir: filepath.Join(cfg, "chromium")},
	}
}

func registerAllBrowsers(hostName, extID, helperPath string) ([]string, error) {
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

	for _, t := range unixTargets() {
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

func unregisterAllBrowsers(hostName string) {
	for _, t := range unixTargets() {
		_ = os.Remove(filepath.Join(t.BaseDir, "NativeMessagingHosts", hostName+".json"))
	}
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
		return exec.Command("open", url).Start()
	}
	for _, b := range DetectInstalledBrowsers() {
		cmd := exec.Command(b.ExePath, "--app="+url, "--window-size=480,520")
		if err := cmd.Start(); err == nil {
			return nil
		}
	}
	return exec.Command("xdg-open", url).Start()
}

func adHocSignIfMac(binPath string) {
	if runtime.GOOS == "darwin" {
		_ = exec.Command("codesign", "-s", "-", "--force", binPath).Run()
	}
}
