// Per-game data an achievement toast needs — rarity (global unlock %) and icons —
// kept warm and cached on disk so an unlock shows instantly and complete, even
// offline. Also tracks which game is running (for per-game presets).

import { backend } from './backend';
import { ensureFont } from './fonts';
import { resolveLook } from './presets';
import { getSettings } from './settings';
import { preloadSound } from './sound';

const w = window as any;

// --- running game -------------------------------------------------------------
const running: number[] = [];

/** The game Steam itself says is running (also one started before the plugin loaded). */
function steamRunningApp(): number {
	try {
		const ui = w.SteamUIStore;
		return Number(ui?.MainRunningAppID ?? ui?.MainRunningApp?.appid ?? 0) || 0;
	} catch { return 0; }
}

export function currentGame(): { appid: number; name: string } | null {
	const appid = running[running.length - 1] || steamRunningApp();
	if (!appid) return null;
	return { appid, name: appName(appid) };
}

export function appName(appid: number | string): string {
	try {
		const n = w.appStore?.GetAppOverviewByAppID?.(Number(appid))?.display_name as string;
		if (n) return n;
	} catch { /* ignore */ }
	return `App ${appid}`;
}

// --- network with a deadline ---------------------------------------------------
async function fetchWithTimeout(url: string, ms: number): Promise<Response> {
	const ctl = new AbortController();
	const timer = setTimeout(() => ctl.abort(), ms);
	try {
		return await fetch(url, { signal: ctl.signal });
	} finally {
		clearTimeout(timer);
	}
}

// --- rarity ---------------------------------------------------------------------
// Sources, in order: Steam's public Web API (via the backend; only the appid leaves
// the PC), our disk cache of it, the Steam client's own cached value. The unlock notification also
// carries a percentage, used when none of these has the achievement.
const pctCache = new Map<string, Record<string, number>>();
const pctJobs = new Map<string, Promise<Record<string, number>>>();
let netDownUntil = 0;
const emptyUntil = new Map<string, number>();

function extractAchievements(res: any): any[] {
	if (!res) return [];
	const cands = [res, res.data, res.data?.rgAchievements, res.data?.achievements, res.rgAchievements, res.achievements];
	for (const c of cands) {
		if (Array.isArray(c) && c.length && typeof c[0] === 'object') return c;
		if (c && typeof c === 'object' && !Array.isArray(c)) {
			const vals = Object.values(c).filter((v) => v && typeof v === 'object' && 'strName' in (v as any));
			if (vals.length) return vals as any[];
		}
	}
	return [];
}

const isEmpty = (m?: Record<string, number>) => !m || !Object.keys(m).length;

async function loadPct(k: string): Promise<Record<string, number>> {
	let map: Record<string, number> | undefined;
	if (navigator.onLine !== false && Date.now() >= netDownUntil) {
		try {
			// The request goes through the backend: the client's browser context cannot
			// reach api.steampowered.com (cross-origin).
			const res = await backend.fetchRarity({ appid: Number(k) });
			if (res.ok && res.data) {
				const rows = JSON.parse(res.data)?.achievementpercentages?.achievements || [];
				const pct: Record<string, number> = {};
				for (const x of rows) {
					const p = parseFloat(x?.percent);
					if (x?.name != null && isFinite(p)) pct[String(x.name)] = p;
				}
				map = pct;
				if (!isEmpty(pct)) backend.cachePut({ ns: 'rarity', key: k, data: JSON.stringify(pct) }).catch(() => {});
			} else {
				netDownUntil = Date.now() + 60000;
			}
		} catch {
			netDownUntil = Date.now() + 60000;
		}
	}
	if (isEmpty(map)) {
		try {
			const res = await backend.cacheGet({ ns: 'rarity', key: k });
			if (res.ok && res.data) map = JSON.parse(res.data) as Record<string, number>;
		} catch { /* no cache */ }
	}
	if (isEmpty(map)) {
		const out: Record<string, number> = {};
		try {
			const res = await w.SteamClient?.Apps?.GetMyAchievementsForApp?.(k);
			for (const a of extractAchievements(res)) {
				if (a?.strID && typeof a.flAchieved === 'number' && a.flAchieved > 0) out[String(a.strID)] = a.flAchieved;
			}
		} catch { /* ignore */ }
		map = out;
	}
	if (!isEmpty(map)) pctCache.set(k, map as Record<string, number>);
	else emptyUntil.set(k, Date.now() + 10 * 60000);   // nothing known: don't ask again for a while
	return map ?? {};
}

/** Start (or reuse) loading an app's rarity map. */
export function ensurePct(appid: number | string): Promise<Record<string, number>> {
	const k = String(appid);
	const hit = pctCache.get(k);
	if (hit) return Promise.resolve(hit);
	if ((emptyUntil.get(k) ?? 0) > Date.now()) return Promise.resolve({});
	let job = pctJobs.get(k);
	if (!job) {
		job = loadPct(k).finally(() => { pctJobs.delete(k); });
		pctJobs.set(k, job);
	}
	return job;
}

/** Rarity already in memory for this achievement (the toast path is synchronous). */
export function knownPct(appid: number | string, achievementId: string): number | undefined {
	const v = pctCache.get(String(appid))?.[achievementId];
	return typeof v === 'number' && isFinite(v) ? v : undefined;
}

// --- icons ----------------------------------------------------------------------
const iconMem = new Map<string, string>();

/** Short stable key for a URL (FNV-1a, two passes) — file-name safe. */
function urlKey(url: string): string {
	let a = 0x811c9dc5;
	let b = 0x01000193;
	for (let i = 0; i < url.length; i++) {
		const c = url.charCodeAt(i);
		a = Math.imul(a ^ c, 0x01000193) >>> 0;
		b = Math.imul(b ^ c, 0x811c9dc5) >>> 0;
	}
	return a.toString(16).padStart(8, '0') + b.toString(16).padStart(8, '0');
}

function blobToDataUri(blob: Blob): Promise<string> {
	return new Promise<string>((resolve, reject) => {
		const fr = new FileReader();
		fr.onload = () => resolve(fr.result as string);
		fr.onerror = reject;
		fr.readAsDataURL(blob);
	});
}

async function downloadIcon(url: string, ms: number): Promise<string | undefined> {
	try {
		const res = await fetchWithTimeout(url, ms);
		if (!res.ok) return undefined;
		const blob = await res.blob();
		if (!blob.size || blob.size > 600 * 1024) return undefined;
		const uri = await blobToDataUri(blob);
		if (!uri.startsWith('data:image/')) return undefined;
		backend.cachePut({ ns: 'icons', key: urlKey(url), data: uri }).catch(() => {});
		return uri;
	} catch {
		return undefined;
	}
}

/** An achievement icon as a data: URI: memory -> disk cache -> network (then cached). */
export async function iconDataUri(url: string): Promise<string | undefined> {
	if (!url) return undefined;
	if (/^data:/.test(url)) return url;
	const mem = iconMem.get(url);
	if (mem) return mem;
	let uri: string | undefined;
	try {
		const res = await backend.cacheGet({ ns: 'icons', key: urlKey(url) });
		if (res.ok && res.data) uri = res.data;
	} catch { /* not cached */ }
	if (!uri) uri = await downloadIcon(url, 2500);
	if (uri) {
		if (iconMem.size > 64) iconMem.clear();
		iconMem.set(url, uri);
	}
	return uri;
}

/** Cache the icons of a game's achievements on disk (still-locked ones first). */
async function prewarmIcons(appid: number): Promise<void> {
	try {
		const res = await w.SteamClient?.Apps?.GetMyAchievementsForApp?.(String(appid));
		const list = extractAchievements(res);
		list.sort((a, b) => Number(!!a?.bAchieved) - Number(!!b?.bAchieved));
		const urls = Array.from(new Set(list.map((a) => String(a?.strImage || '')).filter((u) => /^https?:/.test(u)))).slice(0, 400);
		if (!urls.length) return;
		const byKey = new Map(urls.map((u) => [urlKey(u), u]));
		const { missing } = await backend.cacheMissing({ ns: 'icons', keys: Array.from(byKey.keys()) });
		const todo = (missing || []).map((k) => byKey.get(k)).filter(Boolean) as string[];
		let next = 0;
		const worker = async () => {
			while (next < todo.length) {
				if (!(await downloadIcon(todo[next++], 6000)) && navigator.onLine === false) return;
			}
		};
		await Promise.all([worker(), worker(), worker(), worker()]);
	} catch { /* best effort */ }
}

// --- lifecycle --------------------------------------------------------------------
/** Warm everything an unlock in this game will need. */
function onGameStart(appid: number): void {
	void ensurePct(appid);
	try {
		const s = getSettings();
		for (const rare of [false, true]) {
			const look = resolveLook(s, rare, appid);
			void ensureFont(look.font);
			if (look.sound?.enabled && look.sound.path) void preloadSound(look.sound.path);
		}
	} catch { /* optional */ }
	void prewarmIcons(appid);
}

let lifetimeReg: { unregister?: () => void } | undefined;

export function initGameData(attempt = 0): void {
	const reg = w.SteamClient?.GameSessions?.RegisterForAppLifetimeNotifications;
	if (typeof reg !== 'function') {
		if (attempt < 60) setTimeout(() => initGameData(attempt + 1), 500);
		return;
	}
	try {
		lifetimeReg = reg.call(w.SteamClient.GameSessions, (u: { unAppID: number; bRunning: boolean }) => {
			if (!u?.unAppID) return;
			const i = running.indexOf(u.unAppID);
			if (u.bRunning) {
				if (i < 0) running.push(u.unAppID);
				onGameStart(u.unAppID);
			} else if (i >= 0) {
				running.splice(i, 1);
			}
		});
	} catch { /* optional */ }
	// A game already running when the plugin loaded sent its start before we listened.
	const seed = (tries: number) => {
		const ids: number[] = [];
		try { for (const app of w.SteamUIStore?.RunningApps ?? []) { const id = Number(app?.appid) || 0; if (id) ids.push(id); } } catch { /* ignore */ }
		const main = steamRunningApp();
		if (main && !ids.includes(main)) ids.push(main);
		for (const id of ids) {
			if (running.includes(id)) continue;
			running.push(id);   // the main game ends up last, as the current one
			onGameStart(id);
		}
		if (!ids.length && tries > 0 && !w.SteamUIStore) setTimeout(() => seed(tries - 1), 1000);
	};
	seed(20);
}

export function shutdownGameData(): void {
	try { lifetimeReg?.unregister?.(); } catch { /* ignore */ }
	lifetimeReg = undefined;
}
