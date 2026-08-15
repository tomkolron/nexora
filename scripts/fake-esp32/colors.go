package main

import (
	"fmt"
	"math"

	"github.com/charmbracelet/lipgloss"
)

// goldenAngle spaces hues so consecutive devices land far apart on the color
// wheel regardless of how many are added, instead of a fixed palette that
// clusters or repeats after a handful of devices.
const goldenAngle = 137.508

func hueForIndex(i int) float64 {
	h := math.Mod(float64(i)*goldenAngle, 360)
	if h < 0 {
		h += 360
	}
	return h
}

// hslToHex converts h in [0,360) and s, l in [0,1] to a "#rrggbb" hex string.
func hslToHex(h, s, l float64) string {
	c := (1 - math.Abs(2*l-1)) * s
	x := c * (1 - math.Abs(math.Mod(h/60, 2)-1))
	m := l - c/2

	var r, g, b float64
	switch {
	case h < 60:
		r, g, b = c, x, 0
	case h < 120:
		r, g, b = x, c, 0
	case h < 180:
		r, g, b = 0, c, x
	case h < 240:
		r, g, b = 0, x, c
	case h < 300:
		r, g, b = x, 0, c
	default:
		r, g, b = c, 0, x
	}

	toByte := func(v float64) int { return int(math.Round((v + m) * 255)) }
	return fmt.Sprintf("#%02x%02x%02x", toByte(r), toByte(g), toByte(b))
}

// deviceColorStyle gives each device index a distinct, evenly-spaced hue at
// fixed saturation/lightness tuned to stay readable on a dark terminal.
func deviceColorStyle(index int) lipgloss.Style {
	hex := hslToHex(hueForIndex(index), 0.65, 0.62)
	return lipgloss.NewStyle().Bold(true).Foreground(lipgloss.Color(hex))
}
