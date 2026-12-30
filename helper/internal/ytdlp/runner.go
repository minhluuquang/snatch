package ytdlp

import (
	"bufio"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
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
	Title      string        `json:"title"`
	WebpageURL string        `json:"webpageUrl"`
	Thumbnail  string        `json:"thumbnail,omitempty"`
	Duration   float64       `json:"duration,omitempty"`
	Formats    []VideoFormat `json:"formats"`
}

type ProgressUpdate struct {
	Status     string
	Progress   float64
	Speed      string
	ETA        string
	OutputPath string
	Error      string
}

type Runner struct {
	YtDlpPath   string
	FFmpegPath  string
	DownloadDir string
}

func NewRunner() *Runner {
	home, _ := os.UserHomeDir()
	dlDir := os.Getenv("SNATCH_DOWNLOAD_DIR")
	if dlDir == "" {
		dlDir = filepath.Join(home, "Downloads")
	}

	return &Runner{
		YtDlpPath:   findBinary("yt-dlp", []string{filepath.Join(home, ".local/bin/yt-dlp"), "/opt/homebrew/bin/yt-dlp", "/usr/local/bin/yt-dlp"}),
		FFmpegPath:  findBinary("ffmpeg", []string{"/opt/homebrew/bin/ffmpeg", "/usr/local/bin/ffmpeg"}),
		DownloadDir: dlDir,
	}
}

func findBinary(name string, fallbacks []string) string {
	if p, err := exec.LookPath(name); err == nil {
		return p
	}
	for _, candidate := range fallbacks {
		if info, err := os.Stat(candidate); err == nil && !info.IsDir() {
			return candidate
		}
	}
	return ""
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
		return "", errors.New("yt-dlp not found on system")
	}
	out, err := exec.Command(r.YtDlpPath, "-U").CombinedOutput()
	if err != nil {
		return "", fmt.Errorf("yt-dlp -U failed: %s", strings.TrimSpace(string(out)))
	}
	return r.Version(), nil
}

func (r *Runner) Probe(targetURL, referer, cookies string) (*ProbeResult, error) {
	if r.YtDlpPath == "" {
		return nil, errors.New("yt-dlp binary not found")
	}

	args := []string{"--dump-single-json", "--no-warnings", "--no-playlist", "--skip-download"}
	if referer != "" {
		args = append(args, "--referer", referer)
	}
	if cookies != "" {
		args = append(args, "--add-header", "Cookie: "+cookies)
	}
	args = append(args, targetURL)

	out, err := exec.Command(r.YtDlpPath, args...).Output()
	if err != nil {
		var exitErr *exec.ExitError
		if errors.As(err, &exitErr) && len(exitErr.Stderr) > 0 {
			return nil, errors.New(strings.TrimSpace(string(exitErr.Stderr)))
		}
		return nil, err
	}

	var raw struct {
		Title      string  `json:"title"`
		WebpageURL string  `json:"webpage_url"`
		Thumbnail  string  `json:"thumbnail"`
		Duration   float64 `json:"duration"`
		Formats    []struct {
			FormatID       string  `json:"format_id"`
			Ext            string  `json:"ext"`
			Height         int     `json:"height"`
			Resolution     string  `json:"resolution"`
			VCodec         string  `json:"vcodec"`
			ACodec         string  `json:"acodec"`
			Filesize       int64   `json:"filesize"`
			FilesizeApprox int64   `json:"filesize_approx"`
			FPS            float64 `json:"fps"`
		} `json:"formats"`
	}
	if err := json.Unmarshal(out, &raw); err != nil {
		return nil, err
	}

	// Pick best distinct video heights (1080p, 720p, 480p, etc.)
	byHeight := make(map[int]VideoFormat)
	for _, f := range raw.Formats {
		hasVideo := f.VCodec != "" && f.VCodec != "none"
		hasAudio := f.ACodec != "" && f.ACodec != "none"
		if !hasVideo || f.Height <= 0 {
			continue
		}
		size := f.Filesize
		if size == 0 {
			size = f.FilesizeApprox
		}
		formatID := f.FormatID
		if !hasAudio {
			formatID = f.FormatID + "+bestaudio/best"
		}
		label := fmt.Sprintf("%dp", f.Height)
		if f.FPS >= 50 {
			label = fmt.Sprintf("%dp%.0f", f.Height, f.FPS)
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
		// Prefer mp4 or larger bitrate candidate per height
		if existing, ok := byHeight[f.Height]; !ok || (f.Ext == "mp4" && existing.Filesize < size) {
			byHeight[f.Height] = candidate
		}
	}

	heights := make([]int, 0, len(byHeight))
	for h := range byHeight {
		heights = append(heights, h)
	}
	sort.Sort(sort.Reverse(sort.IntSlice(heights)))

	formats := make([]VideoFormat, 0, len(heights))
	for _, h := range heights {
		formats = append(formats, byHeight[h])
	}

	return &ProbeResult{
		Title:      raw.Title,
		WebpageURL: raw.WebpageURL,
		Thumbnail:  raw.Thumbnail,
		Duration:   raw.Duration,
		Formats:    formats,
	}, nil
}

func (r *Runner) Download(targetURL, formatID, referer, cookies string, onProgress func(ProgressUpdate)) {
	if r.YtDlpPath == "" {
		onProgress(ProgressUpdate{Status: "error", Error: "yt-dlp binary not found"})
		return
	}
	if err := os.MkdirAll(r.DownloadDir, 0o755); err != nil {
		onProgress(ProgressUpdate{Status: "error", Error: err.Error()})
		return
	}
	if formatID == "" {
		formatID = "bestvideo+bestaudio/best"
	}

	outputTmpl := filepath.Join(r.DownloadDir, "%(title).120s.%(ext)s")
	args := []string{
		"--newline",
		"--no-playlist",
		"--progress-template", "download:SNATCH|%(progress._percent_str)s|%(progress._speed_str)s|%(progress._eta_str)s",
		"-f", formatID,
		"-o", outputTmpl,
		"--print", "after_move:SNATCH_DONE|%(filepath)s",
	}
	if r.FFmpegPath != "" {
		args = append(args, "--ffmpeg-location", filepath.Dir(r.FFmpegPath), "--merge-output-format", "mp4")
	}
	if referer != "" {
		args = append(args, "--referer", referer)
	}
	if cookies != "" {
		args = append(args, "--add-header", "Cookie: "+cookies)
	}
	args = append(args, targetURL)

	cmd := exec.Command(r.YtDlpPath, args...)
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
	var lastErrLine string

	scanner := bufio.NewScanner(stdout)
	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		switch {
		case strings.HasPrefix(line, "SNATCH|"):
			parts := strings.Split(line, "|")
			if len(parts) >= 4 {
				pctStr := strings.TrimSpace(strings.TrimSuffix(parts[1], "%"))
				pct, _ := strconv.ParseFloat(pctStr, 64)
				onProgress(ProgressUpdate{
					Status:   "downloading",
					Progress: pct,
					Speed:    strings.TrimSpace(parts[2]),
					ETA:      strings.TrimSpace(parts[3]),
				})
			}
		case strings.HasPrefix(line, "[Merger]"):
			onProgress(ProgressUpdate{Status: "merging", Progress: 99})
		case strings.HasPrefix(line, "SNATCH_DONE|"):
			outputPath = strings.TrimPrefix(line, "SNATCH_DONE|")
		case strings.HasPrefix(line, "ERROR:"):
			lastErrLine = line
		}
	}

	if err := cmd.Wait(); err != nil {
		msg := lastErrLine
		if msg == "" {
			msg = err.Error()
		}
		onProgress(ProgressUpdate{Status: "error", Error: msg})
		return
	}

	onProgress(ProgressUpdate{
		Status:     "done",
		Progress:   100,
		OutputPath: outputPath,
	})
}
