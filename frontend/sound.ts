// Achievement sounds (bundled or a file the user picked). The backend returns the
// file as base64; we keep the decoded data: URI in memory and play it directly.
// Steam's own achievement sound is skipped for the toasts we take over.

import { backend } from './backend';
import { SoundSlot, effectiveVolume, getSettings } from './settings';

export const BUILTIN_PREFIX = 'builtin:';
/** Sounds shipped in assets/sounds. */
export const BUILTIN_SOUNDS = ['alert', 'chime', 'knock', 'marimba', 'ping', 'pop'];

const MIME: Record<string, string> = {
	mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', m4a: 'audio/mp4', flac: 'audio/flac', opus: 'audio/ogg',
};

const cache = new Map<string, string>(); // source -> data: URI
const lengths = new Map<string, number>(); // source -> length in ms
// One element per sound that is playing: a new sound never cuts the tail of the
// previous one (unlocks close together each get theirs).
const playing = new Set<HTMLAudioElement>();
let lastPlayedAt = 0;

/** Load (and remember) a sound source as a data: URI. */
export async function preloadSound(source: string): Promise<string | undefined> {
	if (!source) return undefined;
	const hit = cache.get(source);
	if (hit) return hit;
	try {
		let uri: string | undefined;
		if (source.startsWith(BUILTIN_PREFIX)) {
			const res = await backend.readAsset({ kind: 'sound', name: source.slice(BUILTIN_PREFIX.length) });
			if (res.ok && res.data) uri = `data:audio/wav;base64,${res.data}`;
		} else {
			const res = await backend.readSoundFile({ path: source });
			if (res.ok && res.data) uri = `data:${MIME[res.ext || ''] || 'audio/mpeg'};base64,${res.data}`;
		}
		if (uri) {
			cache.set(source, uri);
			await measure(source, uri);
		}
		return uri;
	} catch {
		return undefined;
	}
}

/** Read a sound's length from its metadata (no playback). */
function measure(source: string, uri: string): Promise<void> {
	return new Promise<void>((resolve) => {
		let done = false;
		const finish = (ms?: number) => {
			if (done) return;
			done = true;
			if (ms && isFinite(ms) && ms > 0) lengths.set(source, Math.round(ms));
			resolve();
		};
		try {
			const a = new Audio();
			a.preload = 'metadata';
			a.addEventListener('loadedmetadata', () => finish(a.duration * 1000));
			a.addEventListener('error', () => finish());
			setTimeout(() => finish(), 2000);
			a.src = uri;
		} catch {
			finish();
		}
	});
}

/** How long a slot's sound plays, in ms (0 = off, silent, or not loaded yet). A toast
 *  never leaves before its sound has finished (see takeover.ts). */
export function soundLengthMs(slot?: SoundSlot): number {
	if (!slot || !slot.enabled || !slot.path || !(effectiveVolume(slot.volume) > 0)) return 0;
	return lengths.get(slot.path) || 0;
}

function playUri(uri: string, volume: number, report?: (ok: boolean) => void): void {
	try {
		const audio = new Audio(uri);
		audio.volume = Math.max(0, Math.min(1, volume));
		const done = () => { playing.delete(audio); };
		audio.addEventListener('ended', done);
		audio.addEventListener('error', done);
		playing.add(audio);
		audio.play().then(() => { lastPlayedAt = Date.now(); report?.(true); })
			.catch(() => { done(); report?.(false); });
	} catch {
		report?.(false);
	}
}

/** Play a slot value (the resolved per-game / preset sound). Returns true if it will
 *  try to play; `report` then says whether it actually started (false = file missing,
 *  unreadable or the audio refused to play). */
export function playSlot(slot?: SoundSlot, report?: (ok: boolean) => void): boolean {
	if (!slot || !slot.enabled || !slot.path) return false;
	const hit = cache.get(slot.path);
	if (hit) playUri(hit, effectiveVolume(slot.volume), report);
	else void preloadSound(slot.path).then((uri) => {
		if (uri) playUri(uri, effectiveVolume(slot.volume), report);
		else report?.(false);
	});
	return true;
}

/** Warm the sounds of the looks currently in use so the first toast plays instantly. */
export function preloadConfigured(): void {
	const s = getSettings();
	for (const sl of [s.soundCommon, s.soundRare]) if (sl.enabled && sl.path) void preloadSound(sl.path);
}

/** Which sources are loaded and when a sound last played (diagnostics). */
export function cachedSounds(): { loaded: string[]; lastPlayedAt: number } {
	return { loaded: Array.from(cache.keys()), lastPlayedAt };
}
