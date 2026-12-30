package updater

import (
	"archive/zip"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
)

// ApplyZipUpdate downloads a release ZIP, verifies its SHA-256 hash (if provided),
// extracts safely to a temp directory, and writes files into targetDir with
// manifest.json updated last so the extension folder is never left half-broken.
func ApplyZipUpdate(downloadURL, expectedSHA256, targetDir string) error {
	if targetDir == "" {
		return errors.New("SNATCH_EXTENSION_DIR is not configured")
	}
	if !strings.HasPrefix(downloadURL, "https://") {
		return errors.New("update downloadUrl must use https://")
	}

	tmpZip, err := os.CreateTemp("", "snatch-update-*.zip")
	if err != nil {
		return err
	}
	tmpZipPath := tmpZip.Name()
	defer os.Remove(tmpZipPath)

	resp, err := http.Get(downloadURL)
	if err != nil {
		tmpZip.Close()
		return fmt.Errorf("download failed: %w", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		tmpZip.Close()
		return fmt.Errorf("download returned HTTP %d", resp.StatusCode)
	}

	hasher := sha256.New()
	if _, err := io.Copy(io.MultiWriter(tmpZip, hasher), resp.Body); err != nil {
		tmpZip.Close()
		return err
	}
	if err := tmpZip.Close(); err != nil {
		return err
	}

	if expectedSHA256 != "" {
		actual := hex.EncodeToString(hasher.Sum(nil))
		if !strings.EqualFold(actual, strings.TrimSpace(expectedSHA256)) {
			return fmt.Errorf("sha256 mismatch: expected %s, got %s", expectedSHA256, actual)
		}
	}

	stageDir, err := os.MkdirTemp("", "snatch-stage-*")
	if err != nil {
		return err
	}
	defer os.RemoveAll(stageDir)

	if err := unzipSafe(tmpZipPath, stageDir); err != nil {
		return err
	}

	// Verify manifest.json exists in staged update before touching targetDir
	if _, err := os.Stat(filepath.Join(stageDir, "manifest.json")); err != nil {
		return errors.New("update zip is missing manifest.json at root")
	}

	return syncDir(stageDir, targetDir)
}

func unzipSafe(zipPath, destDir string) error {
	zr, err := zip.OpenReader(zipPath)
	if err != nil {
		return err
	}
	defer zr.Close()

	cleanDest := filepath.Clean(destDir) + string(os.PathSeparator)
	for _, f := range zr.File {
		targetPath := filepath.Join(destDir, f.Name)
		if !strings.HasPrefix(filepath.Clean(targetPath)+string(os.PathSeparator), cleanDest) &&
			filepath.Clean(targetPath) != filepath.Clean(destDir) {
			return fmt.Errorf("illegal path in zip: %s", f.Name)
		}
		if f.FileInfo().IsDir() {
			if err := os.MkdirAll(targetPath, 0o755); err != nil {
				return err
			}
			continue
		}
		if err := os.MkdirAll(filepath.Dir(targetPath), 0o755); err != nil {
			return err
		}
		rc, err := f.Open()
		if err != nil {
			return err
		}
		out, err := os.OpenFile(targetPath, os.O_CREATE|os.O_TRUNC|os.O_WRONLY, 0o644)
		if err != nil {
			rc.Close()
			return err
		}
		_, copyErr := io.Copy(out, rc)
		closeErr := out.Close()
		rc.Close()
		if copyErr != nil {
			return copyErr
		}
		if closeErr != nil {
			return closeErr
		}
	}
	return nil
}

func syncDir(srcDir, dstDir string) error {
	if err := os.MkdirAll(dstDir, 0o755); err != nil {
		return err
	}

	var manifestSrc, manifestDst string
	err := filepath.Walk(srcDir, func(path string, info os.FileInfo, err error) error {
		if err != nil {
			return err
		}
		rel, err := filepath.Rel(srcDir, path)
		if err != nil || rel == "." {
			return err
		}
		dstPath := filepath.Join(dstDir, rel)
		if info.IsDir() {
			return os.MkdirAll(dstPath, 0o755)
		}
		if rel == "manifest.json" {
			manifestSrc = path
			manifestDst = dstPath
			return nil
		}
		return copyFileAtomic(path, dstPath)
	})
	if err != nil {
		return err
	}
	if manifestSrc != "" {
		return copyFileAtomic(manifestSrc, manifestDst)
	}
	return nil
}

func copyFileAtomic(src, dst string) error {
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()

	tmp := dst + ".tmp"
	out, err := os.OpenFile(tmp, os.O_CREATE|os.O_TRUNC|os.O_WRONLY, 0o644)
	if err != nil {
		return err
	}
	if _, err := io.Copy(out, in); err != nil {
		out.Close()
		os.Remove(tmp)
		return err
	}
	if err := out.Close(); err != nil {
		os.Remove(tmp)
		return err
	}
	return os.Rename(tmp, dst)
}
