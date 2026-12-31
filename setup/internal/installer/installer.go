package installer

import (
	"archive/zip"
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"os/user"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"time"
)

const (
	HostName = "com.snatch.helper"
	ExtID    = "ceaiggihgebfgkjkjalhkjbdobmilbkp"
)

type InstalledBrowser struct {
	ID            string `json:"id"`
	Name          string `json:"name"`
	ExtensionsURL string `json:"extensionsUrl"`
	ExePath       string `json:"exePath"`
}

type StepStatus struct {
	ID     string `json:"id"`
	Label  string `json:"label"`
	State  string `json:"state"` // "pending" | "active" | "done" | "error"
	Detail string `json:"detail,omitempty"`
}

type InstallState struct {
	Phase             string             `json:"phase"` // "existing" | "installing" | "pickBrowser" | "floatingGuide" | "connected" | "uninstalled" | "error"
	Percent           int                `json:"percent"`
	Steps             []StepStatus       `json:"steps"`
	ExtensionDir      string             `json:"extensionDir"`
	InstalledBrowsers []InstalledBrowser `json:"installedBrowsers"`
	SelectedBrowser   *InstalledBrowser  `json:"selectedBrowser,omitempty"`
	Browsers          []string           `json:"browsers"`
	OS                string             `json:"os"`
	Error             string             `json:"error,omitempty"`
}

type Engine struct {
	mu          sync.RWMutex
	state       InstallState
	startedAt   int64
	extZipBytes []byte
	helperBytes []byte
}

func SnatchDataDir() string {
	home, err := os.UserHomeDir()
	if err != nil || home == "" {
		if u, uerr := user.Current(); uerr == nil {
			home = u.HomeDir
		}
	}
	if runtime.GOOS == "windows" {
		if appData := os.Getenv("LOCALAPPDATA"); appData != "" {
			return filepath.Join(appData, "Snatch")
		}
	}
	return filepath.Join(home, ".snatch")
}

func DefaultExtensionDir() string {
	home, err := os.UserHomeDir()
	if err != nil || home == "" {
		if u, uerr := user.Current(); uerr == nil {
			home = u.HomeDir
		}
	}
	switch runtime.GOOS {
	case "darwin":
		return filepath.Join(home, "Library", "Application Support", "Snatch", "extension")
	case "windows":
		return filepath.Join(SnatchDataDir(), "extension")
	default:
		return filepath.Join(home, ".snatch", "extension")
	}
}

func HelperBinaryPath() string {
	name := "snatch-helper"
	if runtime.GOOS == "windows" {
		name = "snatch-helper.exe"
	}
	return filepath.Join(SnatchDataDir(), "bin", name)
}

func IsAlreadyInstalled() bool {
	if _, err := os.Stat(filepath.Join(DefaultExtensionDir(), "manifest.json")); err != nil {
		return false
	}
	if _, err := os.Stat(HelperBinaryPath()); err != nil {
		return false
	}
	return true
}

func defaultSteps() []StepStatus {
	return []StepStatus{
		{ID: "ext", Label: "Unpack Snatch extension", State: "pending"},
		{ID: "helper", Label: "Install Snatch helper", State: "pending"},
		{ID: "ytdlp", Label: "Set up download engine", State: "pending"},
		{ID: "ffmpeg", Label: "Set up media processor", State: "pending"},
		{ID: "browsers", Label: "Register browsers", State: "pending"},
	}
}

func NewEngine(extZipBytes, helperBytes []byte) *Engine {
	initialPhase := "installing"
	if IsAlreadyInstalled() {
		initialPhase = "existing"
	}
	return &Engine{
		startedAt:   time.Now().Unix(),
		extZipBytes: extZipBytes,
		helperBytes: helperBytes,
		state: InstallState{
			Phase:             initialPhase,
			Percent:           5,
			ExtensionDir:      DefaultExtensionDir(),
			InstalledBrowsers: DetectInstalledBrowsers(),
			OS:                runtime.GOOS,
			Steps:             defaultSteps(),
		},
	}
}

func (e *Engine) Snapshot() InstallState {
	e.mu.RLock()
	defer e.mu.RUnlock()
	cp := e.state
	cp.Steps = append([]StepStatus(nil), e.state.Steps...)
	cp.Browsers = append([]string(nil), e.state.Browsers...)
	cp.InstalledBrowsers = append([]InstalledBrowser(nil), e.state.InstalledBrowsers...)
	if e.state.SelectedBrowser != nil {
		b := *e.state.SelectedBrowser
		cp.SelectedBrowser = &b
	}
	return cp
}

func (e *Engine) SetPhase(phase string) {
	e.mu.Lock()
	e.state.Phase = phase
	if phase == "pickBrowser" {
		e.state.InstalledBrowsers = DetectInstalledBrowsers()
	}
	e.mu.Unlock()
}

func (e *Engine) SelectBrowser(browserID string) (*InstalledBrowser, error) {
	browsers := DetectInstalledBrowsers()
	var chosen *InstalledBrowser
	for i := range browsers {
		if browsers[i].ID == browserID {
			b := browsers[i]
			chosen = &b
			break
		}
	}
	if chosen == nil {
		return nil, errors.New("browser not found")
	}

	e.mu.Lock()
	e.startedAt = time.Now().Unix()
	e.state.SelectedBrowser = chosen
	e.state.Phase = "floatingGuide"
	e.mu.Unlock()

	_ = CopyToClipboard(DefaultExtensionDir())
	_ = ActivateBrowser(*chosen)
	return chosen, nil
}

func (e *Engine) Uninstall() {
	unregisterAllBrowsers(HostName)
	_ = os.RemoveAll(DefaultExtensionDir())
	_ = os.RemoveAll(SnatchDataDir())
	e.mu.Lock()
	e.state.Phase = "uninstalled"
	e.mu.Unlock()
}

func (e *Engine) updateStep(id, state, detail string, pct int) {
	e.mu.Lock()
	defer e.mu.Unlock()
	for i := range e.state.Steps {
		if e.state.Steps[i].ID == id {
			e.state.Steps[i].State = state
			e.state.Steps[i].Detail = detail
			break
		}
	}
	if pct > e.state.Percent {
		e.state.Percent = pct
	}
}

func (e *Engine) fail(id string, err error) {
	e.mu.Lock()
	defer e.mu.Unlock()
	for i := range e.state.Steps {
		if e.state.Steps[i].ID == id {
			e.state.Steps[i].State = "error"
			e.state.Steps[i].Detail = err.Error()
			break
		}
	}
	e.state.Phase = "error"
	e.state.Error = err.Error()
}

func (e *Engine) CheckConnected() bool {
	beaconPath := filepath.Join(SnatchDataDir(), "connected.json")
	raw, err := os.ReadFile(beaconPath)
	if err != nil {
		return false
	}
	var b struct {
		ConnectedAt int64 `json:"connectedAt"`
	}
	if err := json.Unmarshal(raw, &b); err != nil {
		return false
	}
	e.mu.Lock()
	defer e.mu.Unlock()
	if b.ConnectedAt >= e.startedAt-1 {
		if e.state.Phase == "floatingGuide" || e.state.Phase == "pickBrowser" {
			e.state.Phase = "connected"
		}
		return true
	}
	return false
}

func (e *Engine) StartInstallAsync() {
	e.mu.Lock()
	e.startedAt = time.Now().Unix()
	e.state.Phase = "installing"
	e.state.Percent = 5
	e.state.Error = ""
	e.state.Steps = defaultSteps()
	e.mu.Unlock()
	go e.Run()
}

func (e *Engine) Run() {
	extDir := DefaultExtensionDir()
	binDir := filepath.Join(SnatchDataDir(), "bin")
	_ = os.MkdirAll(binDir, 0o755)

	// 1. Unpack extension
	e.updateStep("ext", "active", "Extracting…", 14)
	if err := e.installExtension(extDir); err != nil {
		e.fail("ext", err)
		return
	}
	e.updateStep("ext", "done", "Installed", 28)

	// 2. Install local helper binary
	e.updateStep("helper", "active", "Installing…", 38)
	helperPath := HelperBinaryPath()
	if err := e.installHelper(helperPath); err != nil {
		e.fail("helper", err)
		return
	}
	e.updateStep("helper", "done", "Installed", 48)

	// 3. Bootstrap yt-dlp (reuses system/existing if present)
	e.updateStep("ytdlp", "active", "Checking…", 56)
	ytDetail, err := ensureYtDlp(binDir)
	if err != nil {
		e.fail("ytdlp", err)
		return
	}
	e.updateStep("ytdlp", "done", ytDetail, 72)

	// 4. Bootstrap ffmpeg (reuses system/existing if present)
	e.updateStep("ffmpeg", "active", "Checking…", 78)
	ffDetail, err := ensureFFmpeg(binDir)
	if err != nil {
		e.updateStep("ffmpeg", "done", "Skipped", 88)
	} else {
		e.updateStep("ffmpeg", "done", ffDetail, 88)
	}

	// 5. Register all installed Chromium browsers
	e.updateStep("browsers", "active", "Configuring…", 94)
	browsers, err := registerAllBrowsers(HostName, ExtID, helperPath)
	if err != nil {
		e.fail("browsers", err)
		return
	}
	e.updateStep("browsers", "done", fmt.Sprintf("%d configured", len(browsers)), 100)

	_ = CopyToClipboard(extDir)

	e.mu.Lock()
	e.state.Browsers = browsers
	e.state.InstalledBrowsers = DetectInstalledBrowsers()
	e.state.Phase = "pickBrowser"
	e.mu.Unlock()
}

func (e *Engine) installExtension(extDir string) error {
	if len(e.extZipBytes) == 0 {
		return errors.New("embedded extension bundle missing")
	}
	zr, err := zip.NewReader(bytes.NewReader(e.extZipBytes), int64(len(e.extZipBytes)))
	if err != nil {
		return err
	}
	if err := os.MkdirAll(extDir, 0o755); err != nil {
		return err
	}
	cleanDest := filepath.Clean(extDir) + string(os.PathSeparator)
	for _, f := range zr.File {
		target := filepath.Join(extDir, f.Name)
		if !strings.HasPrefix(filepath.Clean(target)+string(os.PathSeparator), cleanDest) &&
			filepath.Clean(target) != filepath.Clean(extDir) {
			return fmt.Errorf("unsafe zip path: %s", f.Name)
		}
		if f.FileInfo().IsDir() {
			if err := os.MkdirAll(target, 0o755); err != nil {
				return err
			}
			continue
		}
		if err := os.MkdirAll(filepath.Dir(target), 0o755); err != nil {
			return err
		}
		rc, err := f.Open()
		if err != nil {
			return err
		}
		out, err := os.OpenFile(target, os.O_CREATE|os.O_TRUNC|os.O_WRONLY, 0o644)
		if err != nil {
			rc.Close()
			return err
		}
		_, cerr := io.Copy(out, rc)
		out.Close()
		rc.Close()
		if cerr != nil {
			return cerr
		}
	}
	return nil
}

func (e *Engine) installHelper(dstPath string) error {
	if len(e.helperBytes) == 0 {
		return errors.New("embedded snatch-helper binary missing")
	}
	_ = os.Remove(dstPath)
	if err := os.WriteFile(dstPath, e.helperBytes, 0o755); err != nil {
		return err
	}
	adHocSignIfMac(dstPath)
	return nil
}

func findExisting(name string, extras []string) string {
	if p, err := exec.LookPath(name); err == nil {
		return p
	}
	for _, c := range extras {
		if info, err := os.Stat(c); err == nil && !info.IsDir() {
			return c
		}
	}
	return ""
}

func downloadToFile(url, dst string, mode os.FileMode) error {
	client := &http.Client{Timeout: 3 * time.Minute}
	resp, err := client.Get(url)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("download failed: HTTP %d", resp.StatusCode)
	}
	tmp := dst + ".tmp"
	f, err := os.OpenFile(tmp, os.O_CREATE|os.O_TRUNC|os.O_WRONLY, mode)
	if err != nil {
		return err
	}
	if _, err := io.Copy(f, resp.Body); err != nil {
		f.Close()
		_ = os.Remove(tmp)
		return err
	}
	if err := f.Close(); err != nil {
		_ = os.Remove(tmp)
		return err
	}
	return os.Rename(tmp, dst)
}

func ensureYtDlp(binDir string) (string, error) {
	if runtime.GOOS == "darwin" {
		bundleDir := filepath.Join(binDir, "yt-dlp-bundle")
		bundleBin := filepath.Join(bundleDir, "yt-dlp_macos")
		symlinkDst := filepath.Join(binDir, "yt-dlp")

		if info, err := os.Stat(bundleBin); err == nil && !info.IsDir() {
			_ = exec.Command("/usr/bin/xattr", "-dr", "com.apple.quarantine", bundleDir).Run()
			if exec.Command(bundleBin, "--version").Run() == nil {
				_ = os.Remove(symlinkDst)
				_ = os.Symlink(bundleBin, symlinkDst)
				return "Ready", nil
			}
		}

		tmpZip := filepath.Join(binDir, "yt-dlp_macos.zip")
		stageDir := filepath.Join(binDir, "yt-dlp_stage")
		defer os.Remove(tmpZip)
		defer os.RemoveAll(stageDir)

		dlURL := "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp_macos.zip"
		if err := downloadToFile(dlURL, tmpZip, 0o644); err != nil {
			return "", err
		}
		_ = os.RemoveAll(stageDir)
		if err := os.MkdirAll(stageDir, 0o755); err != nil {
			return "", err
		}
		if err := exec.Command("/usr/bin/ditto", "-xk", tmpZip, stageDir).Run(); err != nil {
			return "", fmt.Errorf("failed to unpack download engine: %w", err)
		}
		_ = os.Chmod(filepath.Join(stageDir, "yt-dlp_macos"), 0o755)
		_ = exec.Command("/usr/bin/xattr", "-dr", "com.apple.quarantine", stageDir).Run()
		_ = os.RemoveAll(bundleDir)
		if err := os.Rename(stageDir, bundleDir); err != nil {
			return "", err
		}
		_ = exec.Command("/usr/bin/xattr", "-dr", "com.apple.quarantine", bundleDir).Run()
		_ = os.Remove(symlinkDst)
		_ = os.Symlink(bundleBin, symlinkDst)
		return "Downloaded", nil
	}

	name := "yt-dlp"
	dlURL := "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp"
	if runtime.GOOS == "windows" {
		name = "yt-dlp.exe"
		dlURL = "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe"
	}

	dst := filepath.Join(binDir, name)
	if info, err := os.Stat(dst); err == nil && !info.IsDir() {
		if exec.Command(dst, "--version").Run() == nil {
			return "Ready", nil
		}
	}

	if err := downloadToFile(dlURL, dst, 0o755); err != nil {
		return "", err
	}
	return "Downloaded", nil
}

func ensureFFmpeg(binDir string) (string, error) {
	name := "ffmpeg"
	if runtime.GOOS == "windows" {
		name = "ffmpeg.exe"
	}

	// Strictly use Snatch's own managed static ffmpeg (never rely on machine ffmpeg)
	dst := filepath.Join(binDir, name)
	if info, err := os.Stat(dst); err == nil && !info.IsDir() {
		if exec.Command(dst, "-version").Run() == nil {
			return "Ready", nil
		}
	}

	var zipURL string
	switch runtime.GOOS {
	case "darwin":
		if runtime.GOARCH == "arm64" {
			zipURL = "https://ffmpeg.martin-riedl.de/redirect/latest/macos/arm64/release/ffmpeg.zip"
		} else {
			zipURL = "https://ffmpeg.martin-riedl.de/redirect/latest/macos/amd64/release/ffmpeg.zip"
		}
	case "windows":
		zipURL = "https://github.com/yt-dlp/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-win64-gpl.zip"
	default:
		return "", errors.New("unsupported platform for media processor")
	}

	tmpZip := filepath.Join(binDir, "ffmpeg.zip")
	if err := downloadToFile(zipURL, tmpZip, 0o644); err != nil {
		return "", err
	}
	defer os.Remove(tmpZip)

	zr, err := zip.OpenReader(tmpZip)
	if err != nil {
		return "", err
	}
	defer zr.Close()

	for _, f := range zr.File {
		base := filepath.Base(f.Name)
		if strings.EqualFold(base, name) && !f.FileInfo().IsDir() {
			rc, err := f.Open()
			if err != nil {
				return "", err
			}
			tmpBin := dst + ".tmp"
			out, err := os.OpenFile(tmpBin, os.O_CREATE|os.O_TRUNC|os.O_WRONLY, 0o755)
			if err != nil {
				rc.Close()
				return "", err
			}
			_, cerr := io.Copy(out, rc)
			out.Close()
			rc.Close()
			if cerr != nil {
				_ = os.Remove(tmpBin)
				return "", cerr
			}
			if err := os.Rename(tmpBin, dst); err != nil {
				_ = os.Remove(tmpBin)
				return "", err
			}
			return "Downloaded", nil
		}
	}
	return "", errors.New("media processor missing inside archive")
}
