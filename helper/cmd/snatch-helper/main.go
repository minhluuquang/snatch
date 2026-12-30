package main

import (
	"errors"
	"fmt"
	"io"
	"os"
	"time"

	"github.com/snatch-app/snatch-helper/internal/messaging"
	"github.com/snatch-app/snatch-helper/internal/updater"
	"github.com/snatch-app/snatch-helper/internal/ytdlp"
)

const helperVersion = "0.1.0"

func main() {
	ch := messaging.NewChannel(os.Stdin, os.Stdout)
	runner := ytdlp.NewRunner()
	extDir := os.Getenv("SNATCH_EXTENSION_DIR")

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

		go handleRequest(ch, runner, extDir, req)
	}
}

func handleRequest(ch *messaging.Channel, runner *ytdlp.Runner, extDir string, req *messaging.Request) {
	switch req.Action {
	case "ping":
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
		probe, err := runner.Probe(req.URL, req.Referer, req.UserAgent, req.Cookies)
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
		_ = ch.Write(messaging.Response{
			ID:    req.ID,
			Event: "result",
			OK:    true,
			JobID: jobID,
		})

		runner.Download(req.URL, req.FormatID, req.Referer, req.UserAgent, req.Cookies, func(u ytdlp.ProgressUpdate) {
			_ = ch.Write(messaging.Response{
				ID:         req.ID,
				Event:      "progress",
				OK:         u.Status != "error",
				JobID:      jobID,
				Status:     u.Status,
				Progress:   u.Progress,
				Speed:      u.Speed,
				ETA:        u.ETA,
				OutputPath: u.OutputPath,
				Error:      u.Error,
			})
		})

	case "reveal":
		if err := ytdlp.RevealFile(req.Path); err != nil {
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
