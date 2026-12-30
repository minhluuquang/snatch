#!/usr/bin/env swift
import AppKit
import CoreGraphics

guard CommandLine.arguments.count >= 2 else {
    fputs("Usage: render-dmg-bg.swift <output.png>\n", stderr)
    exit(1)
}
let outPath = CommandLine.arguments[1]

// 540x340 points at 2x Retina = 1080x680 px
let width: CGFloat = 540
let height: CGFloat = 340
let scale: CGFloat = 2

let rep = NSBitmapImageRep(
    bitmapDataPlanes: nil,
    pixelsWide: Int(width * scale),
    pixelsHigh: Int(height * scale),
    bitsPerSample: 8,
    samplesPerPixel: 4,
    hasAlpha: true,
    isPlanar: false,
    colorSpaceName: .deviceRGB,
    bytesPerRow: 0,
    bitsPerPixel: 0
)!
rep.size = NSSize(width: width, height: height)

NSGraphicsContext.saveGraphicsState()
let ctx = NSGraphicsContext(bitmapImageRep: rep)!
NSGraphicsContext.current = ctx
let cg = ctx.cgContext

// Warm charcoal base gradient
let colorSpace = CGColorSpaceCreateDeviceRGB()
let bgColors = [
    NSColor(red: 28/255, green: 26/255, blue: 24/255, alpha: 1).cgColor,
    NSColor(red: 20/255, green: 19/255, blue: 18/255, alpha: 1).cgColor,
] as CFArray
if let grad = CGGradient(colorsSpace: colorSpace, colors: bgColors, locations: [0, 1]) {
    cg.drawLinearGradient(grad, start: CGPoint(x: 0, y: height), end: CGPoint(x: 0, y: 0), options: [])
}

// Subtle warm amber radial glow behind the centered icon pedestal
let glowColors = [
    NSColor(red: 229/255, green: 154/255, blue: 84/255, alpha: 0.14).cgColor,
    NSColor(red: 229/255, green: 154/255, blue: 84/255, alpha: 0.0).cgColor,
] as CFArray
if let radial = CGGradient(colorsSpace: colorSpace, colors: glowColors, locations: [0, 1]) {
    let center = CGPoint(x: width / 2, y: height - 138)
    cg.drawRadialGradient(radial, startCenter: center, startRadius: 0, endCenter: center, endRadius: 155, options: [])
}

// Subtle rounded pedestal ring around icon position (270, 138 in top-down Finder coords -> y = height - 138)
let boxSize: CGFloat = 132
let boxRect = CGRect(x: (width - boxSize) / 2, y: height - 138 - boxSize / 2, width: boxSize, height: boxSize)
let boxPath = NSBezierPath(roundedRect: boxRect, xRadius: 28, yRadius: 28)
NSColor(red: 245/255, green: 243/255, blue: 239/255, alpha: 0.03).setFill()
boxPath.fill()
NSColor(red: 245/255, green: 243/255, blue: 239/255, alpha: 0.10).setStroke()
boxPath.lineWidth = 1
boxPath.stroke()

// Title + instruction text below icon
let para = NSMutableParagraphStyle()
para.alignment = .center

let title = NSAttributedString(
    string: "Double-click Snatch Setup to install",
    attributes: [
        .font: NSFont.systemFont(ofSize: 15, weight: .medium),
        .foregroundColor: NSColor(red: 245/255, green: 243/255, blue: 239/255, alpha: 0.92),
        .paragraphStyle: para,
    ]
)
title.draw(in: CGRect(x: 30, y: 66, width: width - 60, height: 24))

let sub = NSAttributedString(
    string: "Sets up the Chrome, BrowserOS, Brave, Edge & Arc extension automatically",
    attributes: [
        .font: NSFont.systemFont(ofSize: 11.5, weight: .regular),
        .foregroundColor: NSColor(red: 168/255, green: 162/255, blue: 158/255, alpha: 0.85),
        .paragraphStyle: para,
    ]
)
sub.draw(in: CGRect(x: 30, y: 42, width: width - 60, height: 20))

NSGraphicsContext.restoreGraphicsState()

guard let png = rep.representation(using: .png, properties: [:]) else {
    fputs("Failed to encode PNG\n", stderr)
    exit(1)
}
try png.write(to: URL(fileURLWithPath: outPath))
