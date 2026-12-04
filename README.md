# Kitsune Trophy Toasts

A [Millennium](https://steambrew.app) plugin that replaces Steam's small achievement popup with a big, animated, themeable card — on the desktop and inside the in-game overlay. Common and rare unlocks can look *and* sound completely different.

It is the desktop port of [Decky Trophy Toasts](https://github.com/K1tsune12/decky-trophy-toasts) (the Steam Deck version).

## Features
- **Takes over Steam's own achievement toast.** The card is drawn inside the notification window Steam already creates, so Steam does the compositing: it shows on the desktop and in the in-game overlay, with real transparency around the card.
- **Rarity aware.** Uses the global unlock % (Steam's public Web API, cached on disk). An achievement is *rare* below a threshold you set (default 10%, Steam's own cutoff). Rare toasts get their own look, a **RARE** badge and a passing shine.
- **Live preview.** The settings page shows the toast as you tweak it. The preview and the real toast are the same document, so what you see is what you get.
- **Presets.** Ready-made looks (Kitsune, Clean & Subtle, Big Party, Neon Arcade, Vampyr, Halloween, Ghost, Toxic, Frostbite, Royal Splash, plus one per theme), your own saved presets (one tier or both) that you can edit in place, export/import to a file.
- **Per-game presets** and a **default preset** for every other game. A saved preset carries its sound too, so a game can have its own look *and* sound.
- **Deeply customizable**, separately for common and rare: 15 themes, 4 layouts, 9 entrance effects, 6 screen positions plus a custom one (moved freely from the center of the screen), accent color, accent-bar animation, one outline effect, one particle effect (it keeps going for the whole toast), extra flair toggles, effect color, fonts, width, height, background and whole-card opacity, on-screen duration. A toast never leaves before its sound has finished.
- **Sounds.** Six bundled sounds or your own audio file (MP3, WAV, OGG, M4A, FLAC, Opus), per tier, with per-sound and master volume. Steam's own achievement sound is skipped when ours plays, and so is the custom achievement sound of [Kitsune Notifications](https://github.com/K1tsune12/kitsune-notifications). If our sound cannot play (file missing or unreadable), the usual sound plays instead.
- **Works offline.** The display fonts ship inside the plugin (SIL OFL, see `assets/fonts/OFL.txt`) — nothing is requested from Google Fonts. Achievement icons and rarity are cached on disk the first time a game runs online.
- **Optional description** under the achievement's name (up to 3 lines).
- **Several unlocks at once** stack without ever covering each other (below or above the previous one, or automatic by position), or show one at a time in the same spot. At most 3 are on screen at once by default; the rest wait and show as the next group once the screen is clear. Each toast of a burst lasts the seconds you pick (0 = full duration), but never ends before its sound.
- **Never leaves you without a notification.** If anything goes wrong while taking a toast over, it is handed back to Steam untouched.
- **English and Brazilian Portuguese**, following Steam's language by default.

## Install
You need [Millennium](https://steambrew.app) installed first.

### Option A - from a release (no build)
1. Download `kitsune-trophy-toasts-v*.zip` from the [releases page](https://github.com/K1tsune12/kitsune-trophy-toasts/releases).
2. Extract it into Steam's Millennium plugins folder, so you end up with a `kitsune-trophy-toasts` folder inside it:
   - Windows: `C:\Program Files (x86)\Steam\millennium\plugins\`
   - Use your own Steam install path if it differs.
3. Restart Steam.
4. In Steam, open the Millennium settings, go to Plugins, and turn on Kitsune Trophy Toasts.

### Option B - build from source
1. Clone this repository and build the plugin:
   ```bash
   pnpm install
   pnpm build
   ```
2. Copy the `kitsune-trophy-toasts` folder (it needs `plugin.json`, `backend/`, `assets/` and the generated `.millennium/` folder) into the plugins folder above.
3. Restart Steam and enable it in Millennium > Plugins.

## Configure
Open Millennium, go to Plugins, find Kitsune Trophy Toasts and click Configure, then **Open the Studio**: the full editor in a large window of its own, with the live preview on the left and the tabs on the right (the same editor can also be opened inline on the page). Pick **Common** or **Rare** to choose which tier you are editing:

- **Look** - presets and every visual option for the selected tier.
- **Sounds** - the sound of the selected tier and the master volume.
- **Presets** - save the current style under a name, apply/delete saved ones, export/import.
- **General** - on/off, show for common achievements, rare threshold, position (top center by default), layout, width, height (0 = fits the text; taller centers the text and grows the icon), size, adapt-to-screen scaling (the card keeps the same share of the screen at any resolution and display scaling), transparency, language.
- **Per game** - the default preset, and a preset for any game in your library (pick it from the list or search for it).
- **Advanced** - debug logging and a check for updates button.

The **Test common toast** / **Test rare toast** buttons fire a real Steam achievement notification with sample data, so you see exactly what an unlock will look like. Changes save automatically.

## Requirements and limitations
- Steam's own achievement notifications must be **on** (Steam > Settings > Notifications). The plugin restyles that toast; if Steam does not show one, there is nothing to take over.
- Desktop mode only. Big Picture / Gamepad UI builds its toasts differently and keeps Steam's native popup.
- Tested on the desktop and in the in-game overlay of a fullscreen game (2560x1440 at 150% display scaling) and of a windowed one. Exclusive fullscreen has not been tested separately; it should behave the same, since the overlay draws the toast inside the game's own frame.
- When a game has no Steam overlay and covers the whole screen, Steam itself drops desktop notifications — that is Steam's behaviour, not something this plugin changes.
- Progress notifications ("3 / 10") are left to Steam; only actual unlocks get the card.
- A toast window has nothing behind it to blur, so there is no frosted-glass option here (the Deck version has one for the Steam UI).
- Rarity needs the game's global stats: for a game Steam has none for, the toast is treated as common and shows no percentage.
- Works alongside Kitsune Notifications: for achievement toasts this plugin decides the position; every other notification keeps that plugin's position.

## How it works
Steam renders each toast in its own small popup window and composites it itself. The plugin hooks three points of that pipeline (see `frontend/takeover.ts`):

1. when Steam hands the next notification to the toast stack, an achievement unlock is prepared (rarity, look, sound) and its display time is set to yours;
2. when Steam creates the popup for it, the window is resized and moved, Steam's markup is hidden, and the card is added in an `<iframe>`;
3. when Steam shows the window and asks for the notification sound, the card's animations start and the plugin's sound plays instead.

The Lua backend (`backend/main.lua`) only does what the browser context cannot: settings on disk, reading the bundled fonts/sounds and your audio file, the rarity request, and the on-disk cache.

For scripting or support there is a small hook on the Steam UI context: `window.__kitsuneTrophyToasts` (`test(rare)`, `settings()`, `state()`, `rarity(appid)`).

## License
BSD-3-Clause. The bundled display fonts are licensed under the SIL Open Font License 1.1 (`assets/fonts/OFL.txt`).
