//go:build windows

package main

import (
	"path/filepath"
	"sync"
	"syscall"
	"unsafe"

	"github.com/jchv/go-webview2"
	"github.com/snatch-app/snatch-setup/internal/installer"
)

var (
	modUser32               = syscall.NewLazyDLL("user32.dll")
	modDwmAPI               = syscall.NewLazyDLL("dwmapi.dll")
	procSetWindowPos        = modUser32.NewProc("SetWindowPos")
	procSystemParametersInf = modUser32.NewProc("SystemParametersInfoW")
	procGetDpiForWindow     = modUser32.NewProc("GetDpiForWindow")
	procDwmSetWindowAttr    = modDwmAPI.NewProc("DwmSetWindowAttribute")
)

const (
	dwmwaUseImmersiveDarkMode = 20
	dwmwaWindowCornerPref     = 33
	dwmwaCaptionColor         = 35
	dwmwaTextColor            = 36
	dwmwcpRound               = 2

	spiGetWorkArea = 0x0030
	swpShowWindow  = 0x0040
	swpNoActivate  = 0x0010

	hwndTopmost   = ^uintptr(0)     // -1
	hwndNoTopmost = ^uintptr(0) - 1 // -2
)

type winRect struct {
	Left, Top, Right, Bottom int32
}

type nativeHost struct {
	mu      sync.Mutex
	wv      webview2.WebView
	quitCh  chan struct{}
	closed  bool
}

func startNativeUI(url string, quitCh chan struct{}) *nativeHost {
	h := &nativeHost{quitCh: quitCh}

	w := webview2.NewWithOptions(webview2.WebViewOptions{
		Debug:     false,
		AutoFocus: true,
		DataPath:  filepath.Join(installer.SnatchDataDir(), "webview2"),
		WindowOptions: webview2.WindowOptions{
			Title:  "Snatch Setup",
			Width:  472,
			Height: 512,
			IconId: 1,
			Center: true,
		},
	})
	if w == nil {
		// Graceful fallback if WebView2 runtime isn't installed on an older Windows 10 PC
		_ = installer.LaunchAppWindow(url)
		return h
	}

	h.wv = w
	applyDarkChrome(uintptr(w.Window()))
	w.Navigate(url)

	go func() {
		<-quitCh
		h.Close()
	}()

	return h
}

func (h *nativeHost) Run() {
	if h.wv != nil {
		h.wv.Run()
		h.wv.Destroy()
		select {
		case h.quitCh <- struct{}{}:
		default:
		}
		return
	}
	<-h.quitCh
}

func (h *nativeHost) Close() {
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.closed {
		return
	}
	h.closed = true
	if h.wv != nil {
		h.wv.Terminate()
	}
}

func (h *nativeHost) SetMode(mode string) {
	if h.wv == nil {
		return
	}
	h.wv.Dispatch(func() {
		hwnd := uintptr(h.wv.Window())
		if hwnd == 0 {
			return
		}
		scale := windowScale(hwnd)
		wa := getWorkArea()

		var wDip, hDip int32
		var floating bool

		switch mode {
		case "floating":
			wDip, hDip, floating = 352, 368, true
		case "connected":
			wDip, hDip, floating = 352, 290, true
		default:
			wDip, hDip, floating = 472, 512, false
		}

		wPx := int32(float64(wDip) * scale)
		hPx := int32(float64(hDip) * scale)
		margin := int32(22.0 * scale)

		var x, y int32
		var zOrder uintptr
		var flags uintptr = swpShowWindow

		if floating {
			x = wa.Right - wPx - margin
			y = wa.Bottom - hPx - margin
			zOrder = hwndTopmost
			flags |= swpNoActivate
		} else {
			x = wa.Left + (wa.Right-wa.Left-wPx)/2
			y = wa.Top + (wa.Bottom-wa.Top-hPx)/2
			zOrder = hwndNoTopmost
		}

		_, _, _ = procSetWindowPos.Call(
			hwnd,
			zOrder,
			uintptr(x),
			uintptr(y),
			uintptr(wPx),
			uintptr(hPx),
			flags,
		)
	})
}

func applyDarkChrome(hwnd uintptr) {
	if hwnd == 0 {
		return
	}
	dark := int32(1)
	_, _, _ = procDwmSetWindowAttr.Call(
		hwnd,
		dwmwaUseImmersiveDarkMode,
		uintptr(unsafe.Pointer(&dark)),
		unsafe.Sizeof(dark),
	)
	// Seamless Warm Charcoal #161514 in Windows COLORREF (0x00BBGGRR)
	captionColor := uint32(0x00141516)
	_, _, _ = procDwmSetWindowAttr.Call(
		hwnd,
		dwmwaCaptionColor,
		uintptr(unsafe.Pointer(&captionColor)),
		unsafe.Sizeof(captionColor),
	)
	textColor := uint32(0x00EFF3F5) // #F5F3EF
	_, _, _ = procDwmSetWindowAttr.Call(
		hwnd,
		dwmwaTextColor,
		uintptr(unsafe.Pointer(&textColor)),
		unsafe.Sizeof(textColor),
	)
	corner := int32(dwmwcpRound)
	_, _, _ = procDwmSetWindowAttr.Call(
		hwnd,
		dwmwaWindowCornerPref,
		uintptr(unsafe.Pointer(&corner)),
		unsafe.Sizeof(corner),
	)
}

func windowScale(hwnd uintptr) float64 {
	if err := procGetDpiForWindow.Find(); err == nil {
		dpi, _, _ := procGetDpiForWindow.Call(hwnd)
		if dpi >= 96 {
			return float64(dpi) / 96.0
		}
	}
	return 1.0
}

func getWorkArea() winRect {
	var r winRect
	_, _, _ = procSystemParametersInf.Call(
		spiGetWorkArea,
		0,
		uintptr(unsafe.Pointer(&r)),
		0,
	)
	if r.Right <= r.Left || r.Bottom <= r.Top {
		return winRect{Left: 0, Top: 0, Right: 1920, Bottom: 1040}
	}
	return r
}
