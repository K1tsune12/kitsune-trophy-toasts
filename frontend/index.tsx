// Kitsune Trophy Toasts — a Millennium plugin that replaces Steam's small
// achievement popup with a big, animated, themeable card (see takeover.ts for how).

import { definePlugin } from '@steambrew/client';

import { backend } from './backend';
import { ensureFont } from './fonts';
import { ensurePct, initGameData, shutdownGameData } from './gamedata';
import { initLanguage } from './i18n';
import { version as PLUGIN_VERSION } from '../package.json';
import { findPreset, presetPatchTier, resolveLook } from './presets';
import { SettingsPanel, openStudio } from './SettingsPanel';
import { type AchSettings, getSettings, importCustomPresets, initSettings, saveSettings, settingsLoaded } from './settings';
import { cachedSounds, preloadConfigured } from './sound';
import { SettingsIcon, missingControls } from './ui';
import { handlesAchievementSound, installTakeover, ownsPopup, takeoverState, testToast, uninstallTakeover } from './takeover';

void initLanguage();
void initSettings().then((s) => {
	// Warm the fonts and sounds of the looks in use so the first toast never waits.
	for (const rare of [false, true]) void ensureFont(resolveLook(s, rare).font);
	preloadConfigured();
});
installTakeover();
initGameData();

// Small diagnostics / scripting hook (handy for support and automated tests).
// handlesAchievementSound is also read by Kitsune Notifications, which skips its own
// achievement sound while ours plays.
(window as any).__kitsuneTrophyToasts = {
	version: PLUGIN_VERSION,
	handlesAchievementSound: () => handlesAchievementSound(),
	// True for a toast popup (window name like notificationtoasts_<id>_desktop, or the
	// notification id) that shows our card: Kitsune Notifications leaves those alone.
	ownsPopup: (nameOrId: string | number) => ownsPopup(nameOrId),
	test: (rare: boolean, appid?: number) => testToast(!!rare, appid),
	openStudio: () => openStudio(),
	settings: () => getSettings(),
	save: (patch: Partial<AchSettings>) => saveSettings(patch),
	applyPreset: (id: string) => {
		const p = findPreset(id);
		return p ? saveSettings({ ...presetPatchTier(p, false), ...presetPatchTier(p, true) }) : null;
	},
	state: () => ({ settingsLoaded: settingsLoaded(), ...takeoverState(), sounds: cachedSounds(), missingControls: missingControls() }),
	rarity: (appid: number) => ensurePct(appid),
	exportPresets: () => backend.exportPresets(JSON.stringify({ app: 'kitsune-trophy-toasts', version: 1, presets: getSettings().customPresets }, null, 1)),
	importPresets: async (path: string) => {
		const res = await backend.importPresets({ path });
		if (!res.ok || !res.data) return { ok: false, error: res.error };
		const parsed = JSON.parse(res.data);
		return { ok: true, added: importCustomPresets(Array.isArray(parsed) ? parsed : parsed?.presets) };
	},
};

export default definePlugin(() => ({
	title: 'Kitsune Trophy Toasts',
	icon: <SettingsIcon />,
	content: <SettingsPanel />,
	onDismount() {
		uninstallTakeover();
		shutdownGameData();
		delete (window as any).__kitsuneTrophyToasts;
	},
}) as any);
