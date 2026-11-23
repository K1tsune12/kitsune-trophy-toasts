// Kitsune Trophy Toasts — a Millennium plugin that replaces Steam's small
// achievement popup with a big, animated, themeable card (see takeover.ts for how).

import { definePlugin, IconsModule } from '@steambrew/client';

import { ensureFont } from './fonts';
import { initGameData, shutdownGameData } from './gamedata';
import { initLanguage } from './i18n';
import { resolveLook } from './presets';
import { SettingsPanel } from './SettingsPanel';
import { initSettings } from './settings';
import { preloadConfigured } from './sound';
import { installTakeover, uninstallTakeover } from './takeover';

void initLanguage();
void initSettings().then((s) => {
	// Warm the fonts and sounds of the looks in use so the first toast never waits.
	for (const rare of [false, true]) void ensureFont(resolveLook(s, rare).font);
	preloadConfigured();
});
installTakeover();
initGameData();

export default definePlugin(() => ({
	title: 'Kitsune Trophy Toasts',
	icon: <IconsModule.Settings />,
	content: <SettingsPanel />,
	onDismount() {
		uninstallTakeover();
		shutdownGameData();
	},
}) as any);
