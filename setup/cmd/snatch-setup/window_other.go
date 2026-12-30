//go:build !windows

package main

import (
	"fmt"
	"os"

	"github.com/snatch-app/snatch-setup/internal/installer"
)

type nativeHost struct {
	quitCh chan struct{}
}

func startNativeUI(url string, quitCh chan struct{}) *nativeHost {
	if os.Getenv("SNATCH_SETUP_NO_BROWSER") == "" {
		_ = installer.LaunchAppWindow(url)
	} else {
		fmt.Println("SNATCH_SETUP_URL=" + url)
	}
	return &nativeHost{quitCh: quitCh}
}

func (h *nativeHost) Run() {
	<-h.quitCh
}

func (h *nativeHost) SetMode(_ string) {}

func (h *nativeHost) Close() {
	select {
	case h.quitCh <- struct{}{}:
	default:
	}
}
