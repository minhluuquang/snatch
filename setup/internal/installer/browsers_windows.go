//go:build windows

package installer

import (
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
)

func DetectInstalledBrowsers() []InstalledBrowser {
	localApp := os.Getenv("LOCALAPPDATA")
	progFiles := os.Getenv("PROGRAMFILES")
	progFilesX86 := os.Getenv("PROGRAMFILES(X86)")

	specs := []struct {
		id     string
		name   string
		extURL string
		paths  []string
	}{
		{
			id: "chrome", name: "Google Chrome", extURL: "chrome://extensions",
			paths: []string{
				filepath.Join(progFiles, "Google", "Chrome", "Application", "chrome.exe"),
				filepath.Join(progFilesX86, "Google", "Chrome", "Application", "chrome.exe"),
				filepath.Join(localApp, "Google", "Chrome", "Application", "chrome.exe"),
			},
		},
		{
			id: "edge", name: "Microsoft Edge", extURL: "edge://extensions",
			paths: []string{
				filepath.Join(progFilesX86, "Microsoft", "Edge", "Application", "msedge.exe"),
				filepath.Join(progFiles, "Microsoft", "Edge", "Application", "msedge.exe"),
			},
		},
		{
			id: "brave", name: "Brave", extURL: "brave://extensions",
			paths: []string{
				filepath.Join(progFiles, "BraveSoftware", "Brave-Browser", "Application", "brave.exe"),
				filepath.Join(progFilesX86, "BraveSoftware", "Brave-Browser", "Application", "brave.exe"),
				filepath.Join(localApp, "BraveSoftware", "Brave-Browser", "Application", "brave.exe"),
			},
		},
		{
			id: "vivaldi", name: "Vivaldi", extURL: "vivaldi://extensions",
			paths: []string{
				filepath.Join(localApp, "Vivaldi", "Application", "vivaldi.exe"),
				filepath.Join(progFiles, "Vivaldi", "Application", "vivaldi.exe"),
			},
		},
		{
			id: "opera", name: "Opera", extURL: "opera://extensions",
			paths: []string{
				filepath.Join(localApp, "Programs", "Opera", "opera.exe"),
				filepath.Join(localApp, "Programs", "Opera GX", "opera.exe"),
			},
		},
		{
			id: "arc", name: "Arc", extURL: "arc://extensions",
			paths: []string{
				filepath.Join(localApp, "Microsoft", "WindowsApps", "Arc.exe"),
			},
		},
	}

	var found []InstalledBrowser
	for _, s := range specs {
		for _, p := range s.paths {
			if p != "" {
				if info, err := os.Stat(p); err == nil && !info.IsDir() {
					found = append(found, InstalledBrowser{
						ID:            s.id,
						Name:          s.name,
						ExtensionsURL: s.extURL,
						ExePath:       p,
					})
					break
				}
			}
		}
	}
	return found
}

func ActivateBrowser(b InstalledBrowser) error {
	if b.ExePath == "" {
		return nil
	}
	// Launch/bring forward the selected browser cleanly
	return exec.Command(b.ExePath).Start()
}

var windowsRegKeys = []struct {
	Name string
	Key  string
}{
	{"Chrome", `HKCU\Software\Google\Chrome\NativeMessagingHosts\`},
	{"Edge", `HKCU\Software\Microsoft\Edge\NativeMessagingHosts\`},
	{"Brave", `HKCU\Software\BraveSoftware\Brave-Browser\NativeMessagingHosts\`},
	{"Vivaldi", `HKCU\Software\Vivaldi\NativeMessagingHosts\`},
	{"Opera", `HKCU\Software\Opera Software\NativeMessagingHosts\`},
	{"Chromium", `HKCU\Software\Chromium\NativeMessagingHosts\`},
}

func registerAllBrowsers(hostName, extID, helperPath string) ([]string, error) {
	dataDir := SnatchDataDir()
	if err := os.MkdirAll(dataDir, 0o755); err != nil {
		return nil, err
	}
	manifestPath := filepath.Join(dataDir, hostName+".json")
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
	if err := os.WriteFile(manifestPath, data, 0o644); err != nil {
		return nil, err
	}

	var registered []string
	for _, t := range windowsRegKeys {
		cmd := exec.Command("reg", "add", t.Key+hostName, "/ve", "/t", "REG_SZ", "/d", manifestPath, "/f")
		if err := cmd.Run(); err == nil {
			registered = append(registered, t.Name)
		}
	}
	return registered, nil
}

func unregisterAllBrowsers(hostName string) {
	for _, t := range windowsRegKeys {
		_ = exec.Command("reg", "delete", t.Key+hostName, "/f").Run()
	}
}

func CopyToClipboard(text string) error {
	cmd := exec.Command("clip")
	cmd.Stdin = strings.NewReader(text)
	return cmd.Run()
}

func OpenFolder(path string) error {
	return exec.Command("explorer", path).Start()
}

func LaunchAppWindow(url string) error {
	for _, b := range DetectInstalledBrowsers() {
		cmd := exec.Command(b.ExePath, "--app="+url, "--window-size=480,520")
		if err := cmd.Start(); err == nil {
			return nil
		}
	}
	return exec.Command("rundll32", "url.dll,FileProtocolHandler", url).Start()
}

func adHocSignIfMac(_ string) {}
