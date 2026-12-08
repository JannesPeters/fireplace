# fireplace

An ambient fireplace rendered as an animated GitHub contribution graph. It's meant to run fullscreen as a background at GitHub events.

The fixed grid of squares uses GitHub's dark-theme contribution greens, and a Doom-fire–style heat simulation drives the colors. The squares never move; only their color changes.

## Run it

It's a static site with no build step and no dependencies. Serve the folder with any static server, for example:

```sh
python3 -m http.server 4173
```

Then open http://localhost:4173/. It also works on GitHub Pages.

## Controls

The three tiles in the bottom-right corner of the grid are the controls. Their icons fade away when the mouse is idle.

| Key / control | Action |
|---|---|
| `F` or the expand tile | Toggle fullscreen |
| `S` or the gear tile | Open or close the flame settings |
| The video tile next to settings | Switch between the fireplace and fireside video |
| `Esc` or a click outside | Close the settings |

The settings panel can be dragged by its header. Its sliders control the flame (heat, height, width, cooling roughness, wind, turbulence, flicker, sparks), the motion (animation speed and heat smoothing), the glow, and the grid (cell size, gap, corner radius, edge margin). **Edge margin** defaults to 100% (the original spacing), increases up to 400%, and at 0% fills the screen with the outer cells cropped at the edges. At large cell sizes or on small screens, the minimum grid size limits the available margin. There's also an optional "Quantize to GitHub levels" mode, a **Video overlay opacity** slider (0–100%, default 100%) for the cropped right side, and a **Video loop blend** slider (0–1.5 s, default 0.6 s) for the video mode crossfade. Changes apply immediately and are kept in `localStorage`.

**Saved sets:** type a name and press **Save** to store the current settings as a preset. Pick a saved preset from the menu to apply it, or use the trash button to delete it. **Reset to defaults** restores the original look.

**Burn-out timer:** set a duration in minutes (default 30) and press **Start** to let the fire die out. Flame height and width shrink linearly to zero over that time, without changing your saved settings or presets. The countdown follows the wall clock, so it keeps running while the tab is hidden or video mode is on. **Cancel** stops the timer, and **Relight** brings the fire back after it burns out. Both restore the fire over about two seconds. Only the chosen duration is remembered; reloading ends a running timer.

The page asks the browser to keep the screen awake (Wake Lock), pauses when the tab is hidden, and respects `prefers-reduced-motion`.

## Fireside video

The video tile plays the included `assets/fireside.mp4` in an infinite, muted loop with the title **LGTM Fireside chat** layered on top. The whole video fits the screen without cropping. Only the first 4 seconds play (the file has hard edits after that), and the end of each 4-second pass crossfades into the start of the next so the loop has no visible jump. A cropped copy of the right 40% of the frame sits on top and plays along only every third loop, holding its last frame in between and blending the same way at the seam. It is drawn from the playing video, so it stays in sync. It loads only when video mode is first opened; if the browser blocks playback, use the displayed **Play video** button.

Switching back or hiding the tab pauses the video. Returning to video mode resumes playback, and flame settings and saved presets stay unchanged. Reloading starts in fireplace mode. The video's motion is unchanged by `prefers-reduced-motion`; it only starts after selecting video mode.
