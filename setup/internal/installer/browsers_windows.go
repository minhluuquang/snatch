//go:build windows

package installer

import (
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
)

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

	regTargets := []struct {
		Name string
		Key  string
	}{
		{"Chrome", `HKCU\Software\Google\Chrome\NativeMessagingHosts\` + hostName},
		{"Edge", `HKCU\Software\Microsoft\Edge\NativeMessagingHosts\` + hostName},
		{"Brave", `HKCU\Software\BraveSoftware\Brave-Browser\NativeMessagingHosts\` + hostName},
		{"Vivaldi", `HKCU\Software\Vivaldi\NativeMessagingHosts\` + hostName},
		{"Chromium", `HKCU\Software\Chromium\NativeMessagingHosts\` + hostName},
	}

	var registered []string
	for _, t := range regTargets {
		cmd := exec.Command("reg", "add", t.Key, "/ve", "/t", "REG_SZ", "/d", manifestPath, "/f")
		if err := cmd.Run(); err == nil {
			registered = append(registered, t.Name)
		}
	}
	return registered, nil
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
	localApp := os.Getenv("LOCALAPPDATA")
	progFiles := os.Getenv("PROGRAMFILES")
	progFilesX86 := os.Getenv("PROGRAMFILES(X86)")

	candidates := []string{
		filepath.Join(progFiles, "Google", "Chrome", "Application", "chrome.exe"),
		filepath.Join(progFilesX86, "Google", "Chrome", "Application", "chrome.exe"),
		filepath.Join(localApp, "Google", "Chrome", "Application", "chrome.exe"),
		filepath.Join(progFilesX86, "Microsoft", "Edge", "Application", "msedge.exe"),
		filepath.Join(progFiles, "Microsoft", "Edge", "Application", "msedge.exe"),
		filepath.Join(progFiles, "BraveSoftware", "Brave-Browser", "Application", "brave.exe"),
		filepath.Join(localApp, "BraveSoftware", "Brave-Browser", "Application", "brave.exe"),
	}
	for _, bin := range candidates {
		if _, err := os.Stat(bin); err == nil {
			cmd := exec.Command(bin, "--app="+url, "--window-size=540,680")
			if err := cmd.Start(); err == nil {
				return nil
			}
		}
	}
	return exec.Command("rundll32", "url.dll,FileProtocolHandler", url).Start()
}

func adHocSignIfMac(_ string) {}
