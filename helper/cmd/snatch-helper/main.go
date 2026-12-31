package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"sync"
	"time"

	"github.com/snatch-app/snatch-helper/internal/messaging"
	"github.com/snatch-app/snatch-helper/internal/updater"
	"github.com/snatch-app/snatch-helper/internal/ytdlp"
)

const helperVersion = "0.5.7"

func writeConnectionBeacon() {
	dir := ytdlp.SnatchDataDir()
	_ = os.MkdirAll(dir, 0o755)
	payload, _ := json.Marshal(map[string]interface{}{
		"connectedAt":   time.Now().Unix(),
		"helperVersion": helperVersion,
	})
	_ = os.WriteFile(filepath.Join(dir, "connected.json"), payload, 0o644)
}

type jobRegistry struct {
	mu      sync.Mutex
	cancels map[string]context.CancelFunc
}

func newJobRegistry() *jobRegistry {
	return &jobRegistry{cancels: make(map[string]context.CancelFunc)}
}

func (j *jobRegistry) register(jobID string, cancel context.CancelFunc) {
	j.mu.Lock()
	j.cancels[jobID] = cancel
	j.mu.Unlock()
}

func (j *jobRegistry) unregister(jobID string) {
	j.mu.Lock()
	delete(j.cancels, jobID)
	j.mu.Unlock()
}

func (j *jobRegistry) cancel(jobID string) bool {
	j.mu.Lock()
	fn, ok := j.cancels[jobID]
	j.mu.Unlock()
	if ok {
		fn()
	}
	return ok
}

func main() {
	ch := messaging.NewChannel(os.Stdin, os.Stdout)
	runner := ytdlp.NewRunner()
	extDir := ytdlp.DefaultExtensionDir()
	jobs := newJobRegistry()
	writeConnectionBeacon()

	for {
		req, err := ch.Read()
		if err != nil {
			if errors.Is(err, io.EOF) {
				return
			}
			_ = ch.Write(messaging.Response{
				Event: "error",
				OK:    false,
				Error: err.Error(),
			})
			return
		}

		go handleRequest(ch, runner, jobs, extDir, req)
	}
}

func handleRequest(ch *messaging.Channel, runner *ytdlp.Runner, jobs *jobRegistry, extDir string, req *messaging.Request) {
	switch req.Action {
	case "ping":
		writeConnectionBeacon()
		_ = ch.Write(messaging.Response{
			ID:            req.ID,
			Event:         "result",
			OK:            true,
			HelperVersion: helperVersion,
			YtDlpVersion:  runner.Version(),
			FFmpegFound:   runner.FFmpegPath != "",
			ExtensionDir:  extDir,
			DownloadDir:   runner.DownloadDir,
		})

	case "probe":
		probe, err := runner.Probe(req.URL, req.Referer, req.UserAgent, req.MediaID, req.PlaylistIndex, req.Cookies)
		if err != nil {
			_ = ch.Write(messaging.Response{ID: req.ID, Event: "error", OK: false, Error: err.Error()})
			return
		}
		_ = ch.Write(messaging.Response{
			ID:    req.ID,
			Event: "result",
			OK:    true,
			Probe: probe,
		})

	case "download":
		jobID := fmt.Sprintf("job-%d", time.Now().UnixNano())
		ctx, cancel := context.WithCancel(context.Background())
		jobs.register(jobID, cancel)

		_ = ch.Write(messaging.Response{
			ID:    req.ID,
			Event: "result",
			OK:    true,
			JobID: jobID,
		})

		defer func() {
			cancel()
			jobs.unregister(jobID)
		}()

		runner.Download(ctx, req.URL, req.FormatID, req.Referer, req.UserAgent, req.MediaID, req.PlaylistIndex, req.Cookies, func(u ytdlp.ProgressUpdate) {
			_ = ch.Write(messaging.Response{
				ID:         req.ID,
				Event:      "progress",
				OK:         u.Status != "error",
				JobID:      jobID,
				Title:      u.Title,
				Status:     u.Status,
				Progress:        u.Progress,
				Speed:           u.Speed,
				ETA:             u.ETA,
				DownloadedBytes: u.DownloadedBytes,
				OutputPath:      u.OutputPath,
				Filesize:        u.Filesize,
				Error:      u.Error,
			})
		})

	case "cancel":
		jobs.cancel(req.JobID)
		_ = ch.Write(messaging.Response{ID: req.ID, Event: "result", OK: true})

	case "reveal":
		target := req.Path
		if target == "" {
			target = runner.DownloadDir
			_ = os.MkdirAll(target, 0o755)
		}
		if err := ytdlp.RevealFile(target); err != nil {
			_ = ch.Write(messaging.Response{ID: req.ID, Event: "error", OK: false, Error: err.Error()})
			return
		}
		_ = ch.Write(messaging.Response{ID: req.ID, Event: "result", OK: true})

	case "update_ytdlp":
		ver, err := runner.SelfUpdate()
		if err != nil {
			_ = ch.Write(messaging.Response{ID: req.ID, Event: "error", OK: false, Error: err.Error()})
			return
		}
		_ = ch.Write(messaging.Response{
			ID:           req.ID,
			Event:        "result",
			OK:           true,
			YtDlpVersion: ver,
		})

	case "update_extension":
		if err := updater.ApplyZipUpdate(req.DownloadURL, req.SHA256, extDir); err != nil {
			_ = ch.Write(messaging.Response{ID: req.ID, Event: "error", OK: false, Error: err.Error()})
			return
		}
		_ = ch.Write(messaging.Response{
			ID:    req.ID,
			Event: "result",
			OK:    true,
		})

	default:
		_ = ch.Write(messaging.Response{
			ID:    req.ID,
			Event: "error",
			OK:    false,
			Error: "unknown action: " + req.Action,
		})
	}
}
