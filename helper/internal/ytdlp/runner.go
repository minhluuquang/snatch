package ytdlp

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"os/user"
	"path/filepath"
	"runtime"
	"sort"
	"strconv"
	"strings"

	"github.com/snatch-app/snatch-helper/internal/messaging"
)

type VideoFormat struct {
	ID         string `json:"id"`
	Label      string `json:"label"`
	Ext        string `json:"ext"`
	Resolution string `json:"resolution,omitempty"`
	Filesize   int64  `json:"filesize,omitempty"`
	HasVideo   bool   `json:"hasVideo"`
	HasAudio   bool   `json:"hasAudio"`
}

type ProbeResult struct {
	Title         string        `json:"title"`
	WebpageURL    string        `json:"webpageUrl"`
	Thumbnail     string        `json:"thumbnail,omitempty"`
	Duration      float64       `json:"duration,omitempty"`
	MediaID       string        `json:"mediaId,omitempty"`
	PlaylistIndex int           `json:"playlistIndex,omitempty"`
	Formats       []VideoFormat `json:"formats"`
}

type ProgressUpdate struct {
	Status          string
	Title           string
	Progress        float64
	Speed           string
	ETA             string
	DownloadedBytes int64
	OutputPath      string
	Filesize        int64
	Error           string
}

type Runner struct {
	YtDlpPath   string
	FFmpegPath  string
	DownloadDir string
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
	if env := os.Getenv("SNATCH_EXTENSION_DIR"); env != "" {
		return env
	}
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

func ensureManagedPath() {
	binDir := filepath.Join(SnatchDataDir(), "bin")
	cur := os.Getenv("PATH")
	_ = os.Setenv("PATH", binDir+string(os.PathListSeparator)+cur)
}

func NewRunner() *Runner {
	ensureManagedPath()

	home, err := os.UserHomeDir()
	if err != nil || home == "" {
		if u, uerr := user.Current(); uerr == nil {
			home = u.HomeDir
		}
	}
	dlDir := os.Getenv("SNATCH_DOWNLOAD_DIR")
	if dlDir == "" {
		dlDir = filepath.Join(home, "Downloads", "Snatch")
	}

	binDir := filepath.Join(SnatchDataDir(), "bin")
	ytName := "yt-dlp"
	ffName := "ffmpeg"
	if runtime.GOOS == "windows" {
		ytName = "yt-dlp.exe"
		ffName = "ffmpeg.exe"
	}

	// Strictly use Snatch's own managed binaries in ~/.snatch/bin (or %LOCALAPPDATA%\Snatch\bin)
	// so machine-installed Python/Homebrew/broken binaries can never break Snatch.
	ytPath := os.Getenv("SNATCH_YTDLP_PATH")
	if ytPath == "" {
		if runtime.GOOS == "darwin" {
			// Prefer the pre-extracted onedir bundle so Chrome's LSFileQuarantineEnabled
			// never quarantines a runtime-unpacked PyInstaller Python.framework.
			bundleBin := filepath.Join(binDir, "yt-dlp-bundle", "yt-dlp_macos")
			ytPath = verifyManagedBinary(bundleBin, "--version")
		}
		if ytPath == "" {
			ytPath = verifyManagedBinary(filepath.Join(binDir, ytName), "--version")
		}
	}
	ffPath := os.Getenv("SNATCH_FFMPEG_PATH")
	if ffPath == "" {
		ffPath = verifyManagedBinary(filepath.Join(binDir, ffName), "-version")
	}

	return &Runner{
		YtDlpPath:   ytPath,
		FFmpegPath:  ffPath,
		DownloadDir: dlDir,
	}
}

func verifyManagedBinary(path, versionFlag string) string {
	info, err := os.Stat(path)
	if err != nil || info.IsDir() {
		return ""
	}
	if exec.Command(path, versionFlag).Run() != nil {
		return ""
	}
	return path
}

func sanitizeEngineMessage(msg string) string {
	replacer := strings.NewReplacer(
		"yt-dlp", "Snatch",
		"YT-DLP", "Snatch",
		"ffmpeg", "media processor",
		"FFmpeg", "media processor",
	)
	return replacer.Replace(msg)
}

func cleanYtDlpError(stderr []byte) string {
	raw := strings.TrimSpace(string(stderr))
	if raw == "" {
		return "Could not fetch video"
	}
	lines := strings.Split(raw, "\n")
	for i := len(lines) - 1; i >= 0; i-- {
		line := strings.TrimSpace(lines[i])
		if strings.HasPrefix(line, "ERROR:") {
			return sanitizeEngineMessage(strings.TrimSpace(strings.TrimPrefix(line, "ERROR:")))
		}
		if strings.Contains(line, "Error:") {
			return sanitizeEngineMessage(line)
		}
	}
	return sanitizeEngineMessage(lines[len(lines)-1])
}

func writeTempCookieJar(cookies []messaging.CookieEntry) (string, func()) {
	if len(cookies) == 0 {
		return "", func() {}
	}
	f, err := os.CreateTemp("", "snatch-cookies-*.txt")
	if err != nil {
		return "", func() {}
	}
	_ = f.Chmod(0o600)
	path := f.Name()
	cleanup := func() { _ = os.Remove(path) }

	var sb strings.Builder
	sb.WriteString("# Netscape HTTP Cookie File\n")
	for _, c := range cookies {
		if c.Domain == "" || c.Name == "" {
			continue
		}
		includeSub := "FALSE"
		if strings.HasPrefix(c.Domain, ".") {
			includeSub = "TRUE"
		}
		secure := "FALSE"
		if c.Secure {
			secure = "TRUE"
		}
		exp := int64(c.ExpirationDate)
		if exp < 0 {
			exp = 0
		}
		p := c.Path
		if p == "" {
			p = "/"
		}
		fmt.Fprintf(&sb, "%s\t%s\t%s\t%s\t%d\t%s\t%s\n",
			c.Domain, includeSub, p, secure, exp, c.Name, c.Value)
	}
	if _, err := f.WriteString(sb.String()); err != nil {
		f.Close()
		cleanup()
		return "", func() {}
	}
	if err := f.Close(); err != nil {
		cleanup()
		return "", func() {}
	}
	return path, cleanup
}

func (r *Runner) Version() string {
	if r.YtDlpPath == "" {
		return ""
	}
	out, err := exec.Command(r.YtDlpPath, "--version").Output()
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(out))
}

func (r *Runner) SelfUpdate() (string, error) {
	if r.YtDlpPath == "" {
		return "", errors.New("download engine not ready — run Snatch Setup to repair")
	}
	out, err := exec.Command(r.YtDlpPath, "-U").CombinedOutput()
	if runtime.GOOS == "darwin" {
		// Strip Chrome's inherited quarantine from any updated files in ~/.snatch/bin
		_ = exec.Command("/usr/bin/xattr", "-dr", "com.apple.quarantine", filepath.Join(SnatchDataDir(), "bin")).Run()
	}
	if err != nil {
		return "", fmt.Errorf("engine update failed: %s", sanitizeEngineMessage(strings.TrimSpace(string(out))))
	}
	return r.Version(), nil
}

type rawFormat struct {
	FormatID       string  `json:"format_id"`
	Ext            string  `json:"ext"`
	Height         int     `json:"height"`
	Resolution     string  `json:"resolution"`
	VCodec         string  `json:"vcodec"`
	ACodec         string  `json:"acodec"`
	Protocol       string  `json:"protocol"`
	Filesize       int64   `json:"filesize"`
	FilesizeApprox int64   `json:"filesize_approx"`
	TBR            float64 `json:"tbr"`
	FPS            float64 `json:"fps"`
}

type rawInfo struct {
	ID         string      `json:"id"`
	Title      string      `json:"title"`
	WebpageURL string      `json:"webpage_url"`
	Thumbnail  string      `json:"thumbnail"`
	Duration   float64     `json:"duration"`
	Formats    []rawFormat `json:"formats"`
	Entries    []rawInfo   `json:"entries"`
}

func isXURL(u string) bool {
	lu := strings.ToLower(u)
	return strings.Contains(lu, "://x.com/") ||
		strings.Contains(lu, ".x.com/") ||
		strings.Contains(lu, "://twitter.com/") ||
		strings.Contains(lu, ".twitter.com/")
}

func (r *Runner) Probe(targetURL, referer, userAgent, mediaID string, playlistIndex int, cookies []messaging.CookieEntry) (*ProbeResult, error) {
	if r.YtDlpPath == "" {
		return nil, errors.New("Download engine not ready — run Snatch Setup to repair.")
	}

	cookieFile, cleanup := writeTempCookieJar(cookies)
	defer cleanup()

	args := []string{"--dump-single-json", "--no-warnings", "--no-playlist", "--skip-download"}
	if referer != "" {
		args = append(args, "--referer", referer)
	}
	if userAgent != "" {
		args = append(args, "--user-agent", userAgent)
	}
	if cookieFile != "" {
		args = append(args, "--cookies", cookieFile)
	}
	args = append(args, targetURL)

	out, err := exec.Command(r.YtDlpPath, args...).Output()
	if err != nil {
		var exitErr *exec.ExitError
		if errors.As(err, &exitErr) && len(exitErr.Stderr) > 0 {
			return nil, errors.New(cleanYtDlpError(exitErr.Stderr))
		}
		return nil, err
	}

	var raw rawInfo
	if err := json.Unmarshal(out, &raw); err != nil {
		return nil, err
	}

	selectedIdx := playlistIndex
	selectedMediaID := mediaID

	// Multi-video tweets (e.g. X carousels/slideshows) return entries[]
	if len(raw.Formats) == 0 && len(raw.Entries) > 0 {
		chosen := 0
		matched := false
		if mediaID != "" {
			for i, e := range raw.Entries {
				if e.ID == mediaID {
					chosen = i
					matched = true
					break
				}
			}
		}
		if !matched && playlistIndex >= 1 && playlistIndex <= len(raw.Entries) {
			chosen = playlistIndex - 1
		}
		picked := raw.Entries[chosen]
		selectedIdx = chosen + 1
		if picked.ID != "" {
			selectedMediaID = picked.ID
		}
		if picked.Title == "" {
			picked.Title = raw.Title
		}
		if picked.WebpageURL == "" {
			picked.WebpageURL = raw.WebpageURL
		}
		raw = picked
	}

	type scoredFormat struct {
		vf    VideoFormat
		score float64
	}
	byHeight := make(map[int]scoredFormat)

	for _, f := range raw.Formats {
		if f.Ext == "mhtml" || f.VCodec == "none" || f.Height <= 0 {
			continue
		}
		hasAudio := f.ACodec != "" && f.ACodec != "none"
		size := f.Filesize
		if size == 0 {
			size = f.FilesizeApprox
		}

		formatID := f.FormatID
		if f.ACodec == "none" {
			formatID = f.FormatID + "+bestaudio/best"
		}

		label := fmt.Sprintf("%dp", f.Height)
		if f.FPS >= 50 {
			label = fmt.Sprintf("%dp%.0f", f.Height, f.FPS)
		}

		score := f.TBR
		if f.Ext == "mp4" {
			score += 5000
		}
		if hasAudio && (f.Protocol == "https" || f.Protocol == "http") {
			score += 2500
		}

		candidate := VideoFormat{
			ID:         formatID,
			Label:      label,
			Ext:        "mp4",
			Resolution: f.Resolution,
			Filesize:   size,
			HasVideo:   true,
			HasAudio:   true,
		}
		if existing, ok := byHeight[f.Height]; !ok || score > existing.score {
			byHeight[f.Height] = scoredFormat{vf: candidate, score: score}
		}
	}

	heights := make([]int, 0, len(byHeight))
	for h := range byHeight {
		heights = append(heights, h)
	}
	sort.Sort(sort.Reverse(sort.IntSlice(heights)))

	formats := make([]VideoFormat, 0, len(heights))
	for _, h := range heights {
		formats = append(formats, byHeight[h].vf)
	}

	webpage := raw.WebpageURL
	if webpage == "" {
		webpage = targetURL
	}

	return &ProbeResult{
		Title:         raw.Title,
		WebpageURL:    webpage,
		Thumbnail:     raw.Thumbnail,
		Duration:      raw.Duration,
		MediaID:       selectedMediaID,
		PlaylistIndex: selectedIdx,
		Formats:       formats,
	}, nil
}

func (r *Runner) Download(ctx context.Context, targetURL, formatID, referer, userAgent, mediaID string, playlistIndex int, cookies []messaging.CookieEntry, onProgress func(ProgressUpdate)) {
	if r.YtDlpPath == "" {
		onProgress(ProgressUpdate{Status: "error", Error: "Download engine not ready — run Snatch Setup to repair."})
		return
	}
	if err := os.MkdirAll(r.DownloadDir, 0o755); err != nil {
		onProgress(ProgressUpdate{Status: "error", Error: err.Error()})
		return
	}
	if formatID == "" {
		formatID = "bestvideo+bestaudio/best"
	}

	cookieFile, cleanup := writeTempCookieJar(cookies)
	defer cleanup()

	outputTmpl := filepath.Join(r.DownloadDir, "%(title).100B [%(id)s].%(ext)s")
	args := []string{
		"--newline",
		"--progress",
		"--no-playlist",
		"--print", "before_dl:SNATCH_META|%(title)s|%(format_id)s",
		"--progress-template", "download:SNATCH|%(progress._percent_str)s|%(progress._speed_str)s|%(progress._eta_str)s|%(progress.downloaded_bytes)s|%(progress.total_bytes)s|%(progress.total_bytes_estimate)s",
		"-f", formatID,
		"-o", outputTmpl,
		"--print", "after_move:SNATCH_DONE|%(filepath)s",
	}
	// Never download an entire X multi-video slideshow when the user clicked a single video
	if mediaID != "" {
		args = append(args, "--match-filter", "id="+mediaID)
	} else if playlistIndex > 0 {
		args = append(args, "--playlist-items", strconv.Itoa(playlistIndex))
	} else if isXURL(targetURL) {
		args = append(args, "--playlist-items", "1")
	}
	if r.FFmpegPath != "" {
		args = append(args, "--ffmpeg-location", filepath.Dir(r.FFmpegPath))
		if !strings.Contains(formatID, "bestaudio") || strings.Contains(formatID, "bestvideo") || strings.Contains(formatID, "+") {
			args = append(args, "--merge-output-format", "mp4")
		}
	}
	if referer != "" {
		args = append(args, "--referer", referer)
	}
	if userAgent != "" {
		args = append(args, "--user-agent", userAgent)
	}
	if cookieFile != "" {
		args = append(args, "--cookies", cookieFile)
	}
	args = append(args, targetURL)

	cmd := exec.CommandContext(ctx, r.YtDlpPath, args...)
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		onProgress(ProgressUpdate{Status: "error", Error: err.Error()})
		return
	}
	cmd.Stderr = cmd.Stdout

	if err := cmd.Start(); err != nil {
		onProgress(ProgressUpdate{Status: "error", Error: err.Error()})
		return
	}

	var outputPath string
	var resolvedTitle string
	var lastErrLine string

	// Normalize multi-stream (video + audio + merge) into a single monotonic 0..100% curve
	isMultiStream := strings.Contains(formatID, "+")
	streamIndex := 1
	sawDestination := false
	lastStreamPct := -1.0
	maxUnifiedPct := 0.0

	clampMonotonic := func(p float64) float64 {
		if p < maxUnifiedPct {
			return maxUnifiedPct
		}
		if p > 99.0 {
			p = 99.0
		}
		maxUnifiedPct = p
		return p
	}

	scanner := bufio.NewScanner(stdout)
	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		switch {
		case strings.HasPrefix(line, "SNATCH_META|"):
			parts := strings.SplitN(line, "|", 3)
			if len(parts) >= 2 {
				t := strings.TrimSpace(parts[1])
				if t != "" && t != "NA" {
					resolvedTitle = t
				}
			}
			if len(parts) >= 3 {
				resolvedFmt := strings.TrimSpace(parts[2])
				isMultiStream = strings.Contains(resolvedFmt, "+")
			}
			onProgress(ProgressUpdate{Status: "downloading", Title: resolvedTitle, Progress: clampMonotonic(1)})

		case strings.HasPrefix(line, "[download] Destination:"):
			if sawDestination {
				streamIndex++
			}
			sawDestination = true
			lastStreamPct = -1.0

		case strings.HasPrefix(line, "SNATCH|"):
			parts := strings.Split(line, "|")
			if len(parts) >= 4 {
				pctStr := strings.TrimSpace(strings.TrimSuffix(parts[1], "%"))
				rawPct, err := strconv.ParseFloat(pctStr, 64)
				if err != nil {
					continue
				}
				// Detect transition from video stream (100%) to audio stream (0%)
				if lastStreamPct >= 80 && rawPct < 20 {
					streamIndex++
					isMultiStream = true
				}
				lastStreamPct = rawPct

				var unified float64
				if !isMultiStream {
					unified = rawPct * 0.98
				} else if streamIndex <= 1 {
					// Stream 1 (video): 0% -> 85%
					unified = rawPct * 0.85
				} else {
					// Stream 2 (audio): 85% -> 96%
					unified = 85.0 + rawPct*0.11
				}

				spd := strings.TrimSpace(parts[2])
				if spd == "Unknown B/s" || spd == "NA" || spd == "N/A" {
					spd = ""
				}
				eta := strings.TrimSpace(parts[3])
				if eta == "Unknown" || eta == "NA" || eta == "N/A" {
					eta = ""
				}
				var dlBytes, totalBytes int64
				if len(parts) >= 5 {
					if v, perr := strconv.ParseFloat(strings.TrimSpace(parts[4]), 64); perr == nil && v > 0 {
						dlBytes = int64(v)
					}
				}
				if len(parts) >= 6 {
					if v, perr := strconv.ParseFloat(strings.TrimSpace(parts[5]), 64); perr == nil && v > 0 {
						totalBytes = int64(v)
					}
				}
				if totalBytes == 0 && len(parts) >= 7 {
					if v, perr := strconv.ParseFloat(strings.TrimSpace(parts[6]), 64); perr == nil && v > 0 {
						totalBytes = int64(v)
					}
				}
				onProgress(ProgressUpdate{
					Status:          "downloading",
					Title:           resolvedTitle,
					Progress:        clampMonotonic(unified),
					Speed:           spd,
					ETA:             eta,
					DownloadedBytes: dlBytes,
					Filesize:        totalBytes,
				})
			}

		case strings.HasPrefix(line, "[Merger]") || strings.HasPrefix(line, "[Fixup"):
			onProgress(ProgressUpdate{
				Status:   "merging",
				Title:    resolvedTitle,
				Progress: clampMonotonic(97.5),
			})

		case strings.HasPrefix(line, "SNATCH_DONE|"):
			outputPath = strings.TrimPrefix(line, "SNATCH_DONE|")

		case strings.HasPrefix(line, "ERROR:"):
			lastErrLine = sanitizeEngineMessage(strings.TrimSpace(strings.TrimPrefix(line, "ERROR:")))
		}
	}

	if err := cmd.Wait(); err != nil {
		if ctx.Err() != nil {
			onProgress(ProgressUpdate{Status: "cancelled", Title: resolvedTitle, Error: "Cancelled"})
			return
		}
		msg := lastErrLine
		if msg == "" {
			msg = err.Error()
		}
		onProgress(ProgressUpdate{Status: "error", Title: resolvedTitle, Error: msg})
		return
	}

	var fsize int64
	if outputPath != "" {
		if info, err := os.Stat(outputPath); err == nil {
			fsize = info.Size()
		}
	}

	onProgress(ProgressUpdate{
		Status:     "done",
		Title:      resolvedTitle,
		Progress:   100,
		OutputPath: outputPath,
		Filesize:   fsize,
	})
}

func RevealFile(path string) error {
	if path == "" {
		return errors.New("empty path")
	}
	info, err := os.Stat(path)
	if err != nil {
		return err
	}
	switch runtime.GOOS {
	case "darwin":
		if info.IsDir() {
			return exec.Command("open", path).Start()
		}
		return exec.Command("open", "-R", path).Start()
	case "windows":
		if info.IsDir() {
			return exec.Command("explorer", path).Start()
		}
		return exec.Command("explorer", "/select,"+path).Start()
	default:
		if info.IsDir() {
			return exec.Command("xdg-open", path).Start()
		}
		return exec.Command("xdg-open", filepath.Dir(path)).Start()
	}
}
