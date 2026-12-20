// Settings model + persistence. The file lives in the plugin folder (settings.json,
// written by the Lua backend); the frontend keeps a synchronous in-memory copy so
// the toast path never waits on IPC.

import { backend } from './backend';
import { defaultFx, sanitizeFx } from './themes';
import type { LookTier, Preset } from './presets';

/** A configurable sound slot (common or rare). */
export interface SoundSlot {
	/** Play a sound for this tier at all. */
	enabled: boolean;
	/** "builtin:<id>" for a bundled sound, or an absolute file path. */
	path: string;
	/** Playback volume, 0..1. */
	volume: number;
}

/** Per-game override: a preset id per tier (undefined = the default). */
export interface GamePreset {
	common?: string;
	rare?: string;
}

export interface AchSettings {
	/** Master switch: replace Steam's achievement toast with ours. */
	enabled: boolean;
	/** Use our toast for common achievements too (false = only rare ones). */
	/** Hide Steam's own small achievement toast and its sound (we replace both). Off =
	 *  Steam's toast shows under our card, in the same window, and both sounds play. */
	suppressNative: boolean;
	showForCommon: boolean;
	/** An achievement is "rare" when its global unlock % is below this (Steam's own cutoff is 10). */
	rareThreshold: number;
	/** How long a common / rare toast stays on screen, milliseconds. */
	durationCommonMs: number;
	durationRareMs: number;
	/** Keep a common / rare toast up until its sound has finished, even past its
	 *  duration or a queue cut (off = the duration in seconds rules). */
	untilSoundEndsCommon: boolean;
	untilSoundEndsRare: boolean;
	/** Card width in logical px (height adapts to content). */
	width: number;
	/** Minimum card height in px (0 = fits the text). */
	minHeight: number;
	/** Overall size of the card, percent (scales text, icon and effects alike). Same
	 *  meaning as the Decky version's size: 100 = a card of `width` shown at 1.356x on
	 *  a 1280x800 screen. */
	scale: number;
	/** Keep the card the same share of the screen at any resolution and display scaling. */
	autoScale: boolean;
	/** Which meaning `scale` and the offsets were saved with (2 = 1280x800, as on Decky;
	 *  missing = the 1920x1080 model of 0.2.3 and older, converted on load). */
	sizeModel?: number;
	/** Show the achievement's description under its name. */
	showDescription: boolean;
	/** When a new unlock arrives, toasts already on screen are cut down to this many
	 *  seconds (0 = always the full duration). */
	queueSeconds: number;
	/** Where on screen the toast appears. */
	position: string;
	/** Custom nudge from that position, px on a 1280x800 screen (+ = right / down). */
	offsetX: number;
	offsetY: number;
	/** Several unlocks at once: 'queue' = one after another in the same spot,
	 *  'stack' = on screen together (as on the Decky version). */
	multiMode: 'queue' | 'stack';
	/** Stacked mode: where each new toast goes ('auto' = below at the top of the
	 *  screen, above at the bottom). */
	stackDir: 'auto' | 'down' | 'up';
	/** Stacked mode: most cards on screen at once (0 = no limit). */
	maxOnScreen: number;
	/** Card layout/arrangement. */
	layout: string;
	// --- look, per tier (ids reference themes.ts) ---
	themeCommon: string;
	themeRare: string;
	animCommon: string;
	animRare: string;
	accentCommon: string;
	accentRare: string;
	ambientCommon: string;
	ambientRare: string;
	fontCommon: string;
	fontRare: string;
	fxColorCommon: string;
	fxColorRare: string;
	fxCommon: string[];
	fxRare: string[];
	soundCommon: SoundSlot;
	soundRare: SoundSlot;
	/** Master volume, 0..100, scales both slots. */
	masterVolume: number;
	/** Card background opacity, 0..100. */
	bgOpacity: number;
	/** Whole-card opacity, 0..100. */
	cardOpacity: number;
	/** Frosted-glass blur on the card background (as on Decky). */
	glass: boolean;
	/** Per-game look: appid -> { common?, rare? } preset ids. */
	gamePresets: Record<string, GamePreset>;
	/** Preset (per tier) for games without their own ('' = the Customize look). */
	defaultPreset: GamePreset;
	/** User-saved presets. Built-in ones live in presets.ts. */
	customPresets: Preset[];
	/** Write takeover details to the Millennium log. */
	debug: boolean;
}

function slot(path: string): SoundSlot {
	return { enabled: true, path, volume: 0.7 };
}

/** Current meaning of `scale` and the offsets (see migrateSize). */
export const SIZE_MODEL = 2;

export const DEFAULT_SETTINGS: AchSettings = {
	enabled: true,
	suppressNative: true,
	showForCommon: true,
	rareThreshold: 10,
	durationCommonMs: 8000,
	durationRareMs: 10000,
	untilSoundEndsCommon: false,
	untilSoundEndsRare: false,
	width: 480,
	minHeight: 0,
	scale: 55,          // the 0.2.3 default size (100 in the old 1920x1080 model)
	autoScale: true,
	sizeModel: SIZE_MODEL,
	showDescription: false,
	queueSeconds: 4,
	position: 'top-center',
	offsetX: 0,
	offsetY: 0,
	multiMode: 'stack',
	stackDir: 'auto',
	maxOnScreen: 3,
	layout: 'standard',
	themeCommon: 'kitsune-glass',
	themeRare: 'kitsune-gold',
	animCommon: 'slide-up',
	animRare: 'pop',
	accentCommon: '',
	accentRare: '',
	ambientCommon: '',
	ambientRare: '',
	fontCommon: '',
	fontRare: '',
	fxColorCommon: '',
	fxColorRare: '',
	fxCommon: defaultFx('kitsune-glass', false),
	fxRare: defaultFx('kitsune-gold', true),
	soundCommon: slot('builtin:chime'),
	soundRare: slot('builtin:marimba'),
	masterVolume: 100,
	bgOpacity: 92,
	cardOpacity: 100,
	glass: false,
	gamePresets: {},
	defaultPreset: {},
	customPresets: [],
	debug: false,
};

type Listener = (s: AchSettings) => void;
const listeners = new Set<Listener>();
let cache: AchSettings = { ...DEFAULT_SETTINGS };
let saveTimer: ReturnType<typeof setTimeout> | undefined;

function cleanGamePresets(raw: unknown): Record<string, GamePreset> {
	const out: Record<string, GamePreset> = {};
	if (!raw || typeof raw !== 'object') return out;
	for (const [appid, v] of Object.entries(raw as Record<string, unknown>)) {
		if (v && typeof v === 'object') {
			const g = v as GamePreset;
			const entry: GamePreset = {};
			if (g.common) entry.common = String(g.common);
			if (g.rare) entry.rare = String(g.rare);
			if (entry.common || entry.rare) out[appid] = entry;
		}
	}
	return out;
}

/** The card's size on a 1280x800 screen is (card px) * SIZE_BASE * scale%, as on the
 *  Decky version, so the same numbers mean the same thing on both. */
export const SIZE_BASE = 1.356;
export const SIZE_REF_W = 1280;
export const SIZE_REF_H = 800;

/** Settings saved by 0.2.3 or older used the 1920x1080 model: size% applied to the card
 *  as is, offsets in 1920x1080 px scaled with the card. Convert them so the toast looks
 *  and sits exactly where it did (exact on 16:9 screens, the common case). */
function migrateSize(raw: any): Partial<AchSettings> {
	if (!raw || typeof raw !== 'object' || !Object.keys(raw).length || raw.sizeModel === SIZE_MODEL) return {};
	const auto = raw.autoScale !== false;
	const oldPct = Math.max(40, Math.min(250, Number(raw.scale) || 100));
	// Old: k = pct * min(w/1920, h/1080). New: k = pct * 1.356 * min(w/1280, h/800),
	// which is pct * 1.356 * 1080/800 * (h/1080) on a 16:9 screen.
	const factor = auto ? SIZE_BASE * (1080 / SIZE_REF_H) : SIZE_BASE;
	const scale = Math.round(oldPct / factor);
	// Old offsets moved by off * k; new ones by off * min(w/1280, h/800) (or 1 px each
	// with auto off), without the size%.
	const offK = (oldPct / 100) * (auto ? SIZE_REF_H / 1080 : 1);
	const off = (v: unknown) => Math.round((Number(v) || 0) * offK);
	return { scale, offsetX: off(raw.offsetX), offsetY: off(raw.offsetY), sizeModel: SIZE_MODEL };
}

function hydrate(raw: Partial<AchSettings>): AchSettings {
	const dp = raw.defaultPreset && typeof raw.defaultPreset === 'object' ? raw.defaultPreset : {};
	const r = raw as any;
	// 0.2.3 and older kept "one at a time" inside stackDir.
	const multiMode: AchSettings['multiMode'] = r.multiMode === 'queue' || r.multiMode === 'stack' ? r.multiMode : r.stackDir === 'queue' ? 'queue' : 'stack';
	const stackDir: AchSettings['stackDir'] = r.stackDir === 'down' || r.stackDir === 'up' ? r.stackDir : 'auto';
	return {
		...DEFAULT_SETTINGS,
		...raw,
		...migrateSize(raw),
		multiMode,
		stackDir,
		fxCommon: sanitizeFx(Array.isArray(raw.fxCommon) ? raw.fxCommon : DEFAULT_SETTINGS.fxCommon),
		fxRare: sanitizeFx(Array.isArray(raw.fxRare) ? raw.fxRare : DEFAULT_SETTINGS.fxRare),
		soundCommon: { ...DEFAULT_SETTINGS.soundCommon, ...(raw.soundCommon ?? {}) },
		soundRare: { ...DEFAULT_SETTINGS.soundRare, ...(raw.soundRare ?? {}) },
		gamePresets: cleanGamePresets(raw.gamePresets),
		defaultPreset: { ...(dp.common ? { common: dp.common } : {}), ...(dp.rare ? { rare: dp.rare } : {}) },
		customPresets: Array.isArray(raw.customPresets) ? raw.customPresets : [],
	};
}

// True once the saved settings were read. Until then nothing is written, so settings
// changed before the backend answered can never overwrite the saved file with defaults.
let loaded = false;

/** Load the saved settings once at startup (defaults stay in place until then). The
 *  backend may not be up yet when the frontend loads (newer Millennium starts them
 *  apart, and a Millennium update leaves it stopped until Steam restarts): keep asking
 *  until it answers. */
export async function initSettings(): Promise<AchSettings> {
	for (let attempt = 0; ; attempt++) {
		let text: unknown;
		try {
			// A call made before the backend is up may never settle: give each try 3 s.
			text = await Promise.race([backend.loadSettings(), new Promise((r) => setTimeout(() => r(undefined), 3000))]);
		} catch {
			text = undefined;
		}
		// Only a JSON object counts as an answer: an error text from Millennium ("plugin
		// not running") must not be taken for an empty file and then saved over it.
		let raw: unknown;
		try { raw = typeof text === 'string' ? JSON.parse(text) : undefined; } catch { raw = undefined; }
		if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
			cache = hydrate(raw as Partial<AchSettings>);
			loaded = true;
			break;
		}
		await new Promise((r) => setTimeout(r, attempt < 60 ? 1000 : 10000));
	}
	listeners.forEach((l) => l(cache));
	return cache;
}

/** Whether the saved settings have been read (false while the backend is not up). */
export function settingsLoaded(): boolean {
	return loaded;
}

export function getSettings(): AchSettings {
	return cache;
}

function persist(next: AchSettings): AchSettings {
	cache = next;
	if (saveTimer) clearTimeout(saveTimer);
	if (loaded) {
		saveTimer = setTimeout(() => {
			saveTimer = undefined;
			backend.saveSettings(JSON.stringify(cache)).catch(() => {});
		}, 350);
	}
	listeners.forEach((l) => l(next));
	return next;
}

export function saveSettings(patch: Partial<AchSettings>): AchSettings {
	return persist({ ...cache, ...patch });
}

/** Update one sound slot and persist. */
export function saveSlot(which: 'soundCommon' | 'soundRare', patch: Partial<SoundSlot>): AchSettings {
	return persist({ ...cache, [which]: { ...cache[which], ...patch } });
}

/** Assign (or clear, with '') a per-game preset for ONE tier. */
export function setGamePreset(appid: number | string, tier: 'common' | 'rare', presetId: string): AchSettings {
	const next = { ...cache.gamePresets };
	const key = String(appid);
	const entry: GamePreset = { ...(next[key] || {}) };
	if (presetId) entry[tier] = presetId;
	else delete entry[tier];
	if (entry.common || entry.rare) next[key] = entry;
	else delete next[key];
	return saveSettings({ gamePresets: next });
}

/** Set (or clear, with '') the default preset for ONE tier. */
export function setDefaultPreset(tier: 'common' | 'rare', presetId: string): AchSettings {
	const next: GamePreset = { ...cache.defaultPreset };
	if (presetId) next[tier] = presetId;
	else delete next[tier];
	return saveSettings({ defaultPreset: next });
}

let presetSeq = 0;
function newPresetId(prefix: string): string {
	presetSeq += 1;
	return `${prefix}:${Date.now().toString(36)}${presetSeq}`;
}

/** Save the current look of ONE tier as a named preset. */
export function saveTierPreset(name: string, tier: 'common' | 'rare', look: LookTier): AchSettings {
	const preset = { id: newPresetId(tier === 'rare' ? 'r' : 'c'), name: name.trim() || 'Preset', scope: tier, [tier]: look } as Preset;
	return saveSettings({ customPresets: [...cache.customPresets, preset] });
}

/** Save both tiers' current look as a named "master" preset. */
export function saveMasterPreset(name: string, common: LookTier, rare: LookTier): AchSettings {
	const preset: Preset = { id: newPresetId('m'), name: name.trim() || 'Preset', scope: 'both', common, rare };
	return saveSettings({ customPresets: [...cache.customPresets, preset] });
}

/** Overwrite a saved preset in place (same id, so the games and defaults that use it
 *  follow the change): new name, and the current look of the tier(s) it carries. */
export function updateCustomPreset(id: string, name: string, common: LookTier, rare: LookTier): AchSettings {
	const customPresets = cache.customPresets.map((p) => {
		if (p.id !== id) return p;
		const next: Preset = { ...p, name: name.trim() || p.name };
		if (p.scope !== 'rare') next.common = common;
		if (p.scope !== 'common') next.rare = rare;
		return next;
	});
	return saveSettings({ customPresets });
}

/** Delete a saved preset and drop every reference to it. */
export function deleteCustomPreset(id: string): AchSettings {
	const customPresets = cache.customPresets.filter((p) => p.id !== id);
	const gamePresets: Record<string, GamePreset> = {};
	for (const [appid, g] of Object.entries(cache.gamePresets)) {
		const entry: GamePreset = {};
		if (g.common && g.common !== id) entry.common = g.common;
		if (g.rare && g.rare !== id) entry.rare = g.rare;
		if (entry.common || entry.rare) gamePresets[appid] = entry;
	}
	const defaultPreset: GamePreset = {};
	if (cache.defaultPreset.common && cache.defaultPreset.common !== id) defaultPreset.common = cache.defaultPreset.common;
	if (cache.defaultPreset.rare && cache.defaultPreset.rare !== id) defaultPreset.rare = cache.defaultPreset.rare;
	return saveSettings({ customPresets, gamePresets, defaultPreset });
}

/** Merge presets read from an export file; returns how many were added. */
export function importCustomPresets(list: unknown): number {
	if (!Array.isArray(list)) return 0;
	const have = new Set(cache.customPresets.map((p) => JSON.stringify([p.name, p.common, p.rare])));
	const added: Preset[] = [];
	const cleanTier = (t: unknown): LookTier | undefined => {
		if (!t || typeof t !== 'object') return undefined;
		const x = t as LookTier;
		if (typeof x.theme !== 'string') return undefined;
		return { ...x, fx: sanitizeFx(Array.isArray(x.fx) ? x.fx : []) };
	};
	for (const raw of list) {
		if (!raw || typeof raw !== 'object') continue;
		const p = raw as Preset;
		const common = cleanTier(p.common);
		const rare = cleanTier(p.rare);
		if (!common && !rare) continue;
		const name = String(p.name || 'Preset').slice(0, 60);
		const key = JSON.stringify([name, common, rare]);
		if (have.has(key)) continue;
		have.add(key);
		const scope = common && rare ? 'both' : rare ? 'rare' : 'common';
		added.push({ id: newPresetId('i'), name, scope, ...(common ? { common } : {}), ...(rare ? { rare } : {}) });
	}
	if (added.length) saveSettings({ customPresets: [...cache.customPresets, ...added] });
	return added.length;
}

/** Final playback volume (0..1) for a slot volume, after the master volume. */
export function effectiveVolume(slotVolume: number): number {
	const master = cache.masterVolume;
	const scale = typeof master === 'number' && Number.isFinite(master) ? master / 100 : 1;
	return Math.max(0, Math.min(1, slotVolume * scale));
}

export function subscribe(listener: Listener): () => void {
	listeners.add(listener);
	return () => { listeners.delete(listener); };
}
