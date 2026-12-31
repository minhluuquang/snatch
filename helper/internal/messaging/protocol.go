package messaging

import (
	"encoding/binary"
	"encoding/json"
	"fmt"
	"io"
	"sync"
)

const maxMessageSize = 4 * 1024 * 1024 // 4 MiB safety cap

type CookieEntry struct {
	Domain         string  `json:"domain"`
	Path           string  `json:"path"`
	Secure         bool    `json:"secure"`
	ExpirationDate float64 `json:"expirationDate,omitempty"`
	Name           string  `json:"name"`
	Value          string  `json:"value"`
}

// Request is an incoming message from the Chrome extension.
type Request struct {
	ID            string        `json:"id"`
	Action        string        `json:"action"`
	URL           string        `json:"url,omitempty"`
	FormatID      string        `json:"formatId,omitempty"`
	MediaID       string        `json:"mediaId,omitempty"`
	PlaylistIndex int           `json:"playlistIndex,omitempty"`
	JobID         string        `json:"jobId,omitempty"`
	Cookies       []CookieEntry `json:"cookies,omitempty"`
	Referer       string        `json:"referer,omitempty"`
	UserAgent     string        `json:"userAgent,omitempty"`
	Path          string        `json:"path,omitempty"`
	DownloadURL   string        `json:"downloadUrl,omitempty"`
	SHA256        string        `json:"sha256,omitempty"`
}

// Response is an outgoing message to the Chrome extension.
type Response struct {
	ID            string      `json:"id"`
	Event         string      `json:"event,omitempty"` // "result" | "progress" | "error"
	OK            bool        `json:"ok"`
	Error         string      `json:"error,omitempty"`
	HelperVersion string      `json:"helperVersion,omitempty"`
	YtDlpVersion  string      `json:"ytdlpVersion,omitempty"`
	FFmpegFound   bool        `json:"ffmpegFound,omitempty"`
	ExtensionDir  string      `json:"extensionDir,omitempty"`
	DownloadDir   string      `json:"downloadDir,omitempty"`
	Probe         interface{} `json:"probe,omitempty"`
	JobID         string      `json:"jobId,omitempty"`
	Title         string      `json:"title,omitempty"`
	Status        string      `json:"status,omitempty"`
	Progress        float64     `json:"progress,omitempty"`
	Speed           string      `json:"speed,omitempty"`
	ETA             string      `json:"eta,omitempty"`
	DownloadedBytes int64       `json:"downloadedBytes,omitempty"`
	OutputPath      string      `json:"outputPath,omitempty"`
	Filesize        int64       `json:"filesize,omitempty"`
}

// Channel wraps stdin/stdout with Chrome's 4-byte LE length-prefixed JSON framing.
type Channel struct {
	r  io.Reader
	w  io.Writer
	mu sync.Mutex
}

func NewChannel(r io.Reader, w io.Writer) *Channel {
	return &Channel{r: r, w: w}
}

func (c *Channel) Read() (*Request, error) {
	var length uint32
	if err := binary.Read(c.r, binary.LittleEndian, &length); err != nil {
		return nil, err
	}
	if length == 0 || length > maxMessageSize {
		return nil, fmt.Errorf("invalid message length: %d", length)
	}
	buf := make([]byte, length)
	if _, err := io.ReadFull(c.r, buf); err != nil {
		return nil, err
	}
	var req Request
	if err := json.Unmarshal(buf, &req); err != nil {
		return nil, err
	}
	return &req, nil
}

func (c *Channel) Write(resp Response) error {
	payload, err := json.Marshal(resp)
	if err != nil {
		return err
	}
	c.mu.Lock()
	defer c.mu.Unlock()

	if err := binary.Write(c.w, binary.LittleEndian, uint32(len(payload))); err != nil {
		return err
	}
	_, err = c.w.Write(payload)
	return err
}
