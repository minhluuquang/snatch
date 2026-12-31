.PHONY: all build-extension build-helper build-macos build-dmg release-macos install-host test clean pack-release

UNAME_S := $(shell uname -s)

all: build-extension build-helper

build-extension:
	cd extension && npm run build

build-helper:
	mkdir -p bin
	rm -f bin/snatch-helper
ifeq ($(UNAME_S),Darwin)
	cd helper && go build -trimpath -ldflags="-linkmode=external" -o ../bin/snatch-helper ./cmd/snatch-helper
	codesign -s - --force bin/snatch-helper
else
	cd helper && go build -trimpath -ldflags="-s -w" -o ../bin/snatch-helper ./cmd/snatch-helper
endif

build-macos: build-extension
	chmod +x scripts/build-macos-zip.sh
	./scripts/build-macos-zip.sh

build-dmg: build-extension
	chmod +x scripts/build-macos-dmg.sh scripts/render-dmg-bg.swift
	./scripts/build-macos-dmg.sh

# Fast local macOS bundle build & direct upload (skip GitHub macOS runner queue)
release-macos:
	@test -n "$(TAG)" || (echo "Usage: TAG=v0.5.6 make release-macos" && exit 1)
	SNATCH_VERSION="$(TAG:v%=%)" $(MAKE) build-macos
	gh release upload "$(TAG)" release/Snatch-Setup-macOS.zip --clobber

install-host: build-helper
	chmod +x scripts/install-native-host.sh
	./scripts/install-native-host.sh

test:
	cd extension && npm run typecheck
	cd helper && go test ./...
	cd setup && go test ./...
ifeq ($(UNAME_S),Darwin)
	cd macos-setup && swift build
endif

pack-release: build-extension
	mkdir -p release
	cd extension/dist && zip -r ../../release/snatch-extension.zip .
	shasum -a 256 release/snatch-extension.zip

clean:
	rm -rf extension/dist bin release macos-setup/.build
	rm -f setup/cmd/snatch-setup/payload/extension.zip setup/cmd/snatch-setup/payload/snatch-helper setup/cmd/snatch-setup/payload/snatch-helper.exe
