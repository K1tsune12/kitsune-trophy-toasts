// Shows our card INSIDE Steam's own achievement toast window.
//
// Steam renders every desktop/overlay toast in its own small popup window
// (`notificationtoasts_<id>_desktop` on the desktop, `notificationtoasts_uid<appid>-<id>`
// inside the in-game overlay) and composites it itself. Instead of creating a window
// of our own — which nothing would composite over a game — we take that popup over:
//
//   1. NotificationStore.PopNextToastNotification hands the toast stack the next
//      notification. For an achievement unlock we prepare our card there and set
//      the notification's display time to ours.
//   2. When Steam creates the popup for it, we resize/move the window, hide Steam's
//      markup and add an <iframe> holding our card (the exact document the settings
//      preview uses, so preview == toast).
//   3. Steam shows the window and asks for the notification sound: that is our cue
//      to start the card's animations and play our own sound instead.
//
// If any step fails the popup is handed back untouched, so an unlock is never left
// without a notification.

import { backend } from './backend';
import { ensureFont } from './fonts';
import { ensurePct, iconDataUri, knownPct } from './gamedata';
import { rarityLine, t } from './i18n';
import { buildOpts, resolveLook } from './presets';
import { SIZE_BASE, SIZE_REF_H, SIZE_REF_W, SoundSlot, getSettings } from './settings';
import { playSlot, preloadSound, soundLengthMs } from './sound';
import { ToastData, ToastOptions, keepOutlineFitted, renderToastHtml } from './toast';

const w = window as any;

const ACHIEVEMENT_ETYPE = 5;
const MICA_MARKER = '[mica]';
const PAD = 44;             // transparent room around the card for its glow, px
const MARGIN = 18;          // gap between the card and the screen edge, px
const STACK_GAP = 10;       // gap between stacked toasts, px
const STEAM_FADE_MS = 300;  // Steam's own fade-in and fade-out states around the toast
const EXIT_MS = 360;        // our exit animation (kf_out .34s) + a frame
const READY_DEADLINE_MS = 1600;
const EST_CARD_H = 96;

interface Unlock {
	id: string;
	appid: number;
	name: string;
	description: string;
	image: string;
	achieved: boolean;
	pct: number;
}

interface Prepared {
	key: string;                 // notificationID
	unlock: Unlock;
	iconUri?: string;
	data: ToastData;
	opts: ToastOptions;
	sound?: SoundSlot;
	visibleMs: number;
	createdAt: number;
	assets: Promise<unknown>;    // font + icon, warmed while Steam builds the popup
	win?: any;
	frame?: HTMLIFrameElement;
	slot: number;
	k: number;                   // on-screen scale of the card in this window (CSS)
	cardH: number;
	ready: boolean;
	showAsked: boolean;
	started: boolean;
	startedAt: number;
	exitAt: number;              // when our exit animation starts (0 = not scheduled)
	failed: boolean;
	exitTimer?: ReturnType<typeof setTimeout>;
	place?: () => void;
	applyScale?: () => void;       // push p.k into the window's frame style
	giveBackWindow?: () => void;   // undo our resize/move (Steam's own toast shows again)
	soundFallback?: () => void;    // replay Steam's own sound path if ours fails
	soundFellBack?: boolean;
	burst?: boolean;             // arrived while another toast was up: lasts queueSeconds
	queued?: boolean;            // waiting for its turn (on-screen limit / one at a time)
	extraMs?: number;            // added to Steam's display time while it waits
	pin?: { x: number; y: number };   // its spot, fixed once the card is showing
	left?: boolean;              // our card has played its exit (Steam may end the toast)
	native?: boolean;            // "replace Steam's popup" off: Steam's toast shows under ours
	nativeW?: number;            // Steam's own toast size (window px), from its ResizeTo
	nativeH?: number;
}

/** Room (window px) Steam's own toast takes under our card when it is kept: the gap
 *  plus its height (0 when it is hidden, the default). */
function nativeExtra(p: Prepared, k: number): number {
	return p.native ? STACK_GAP * k + (p.nativeH || 0) : 0;
}

const prepared = new Map<string, Prepared>();
const slots: (Prepared | null)[] = [];
// Height (window px) of the card that last held each freed slot, so the cards still
// on screen keep their spots instead of being re-laid out with an estimate.
const slotH: number[] = [];
// Toasts showing now, and the ones waiting for their turn (on-screen limit).
const showing = new Set<Prepared>();
const waiting: Prepared[] = [];
let groupSize = 0;   // toasts started since the screen was last empty
const queueMode = () => getSettings().multiMode === 'queue';
/** How many toasts may be on screen at once (0 = no limit). */
function screenLimit(): number {
	if (queueMode()) return 1;
	const n = Math.floor(Number(getSettings().maxOnScreen ?? 3));
	return n > 0 ? n : 0;
}
/** Seconds per toast inside a burst (0 = full duration). */
const burstSecs = () => Math.max(0, Number(getSettings().queueSeconds) || 0);
/** With "last until its sound ends" on for its tier, the shortest a toast may show:
 *  until its sound has finished, then its exit (0 when the option is off, it has no
 *  sound of its own, or ours failed and Steam's played). */
const untilSound = (rare: boolean) => { const s = getSettings(); return rare ? !!s.untilSoundEndsRare : !!s.untilSoundEndsCommon; };
function soundFloorMs(p: Prepared): number {
	if (p.soundFellBack || !untilSound(!!p.opts.rare)) return 0;
	const ms = soundLengthMs(p.sound);
	return ms > 0 ? ms + EXIT_MS : 0;
}
let forced: { rare: boolean; until: number; resolve?: (ok: boolean) => void } | null = null;
let restore: Array<() => void> = [];

const dlog = (msg: string) => { if (getSettings().debug) backend.log(msg); };

/** Read the achievement payload of a notification (a protobuf message). */
function decode(n: any): Unlock | null {
	try {
		const o = typeof n?.data?.toObject === 'function' ? n.data.toObject() : null;
		if (!o) return null;
		return {
			id: String(o.achievement_id ?? ''),
			appid: Number(o.appid) || 0,
			name: String(o.name ?? ''),
			description: String(o.description ?? ''),
			image: String(o.image_url ?? ''),
			achieved: !!o.achieved,
			pct: Number(o.global_achieved_pct) || 0,
		};
	} catch {
		return null;
	}
}

// --- step 1: a notification is handed to the toast stack ---------------------------
/** Decide the tier and build the toast's data/options for a (possibly unknown) rarity. */
function decide(p: Prepared, n: any, pct: number | undefined, test: boolean): boolean {
	const s = getSettings();
	const a = p.unlock;
	let rare = typeof pct === 'number' ? pct < s.rareThreshold : false;
	let name = a.name || t('toast.unlocked');
	let description = a.description.trim();
	if (test) {
		rare = p.opts.rare;
		pct = rare ? 2.3 : 47.5;
		name = rare ? t('toast.sampleRare') : t('toast.sampleCommon');
		description = rare ? t('toast.sampleDescRare') : t('toast.sampleDescCommon');
	} else if (!rare && !s.showForCommon) {
		return false;                              // common unlocks stay with Steam
	}
	const look = resolveLook(s, rare, a.appid);
	p.opts = buildOpts(s, rare, look);
	p.sound = look.sound;
	p.data = {
		name,
		icon: test ? undefined : (p.iconUri || a.image || undefined),
		pct,
		rarityText: typeof pct === 'number' ? rarityLine(pct, rare) : undefined,
		description: description || undefined,
	};
	p.visibleMs = Math.max(2500, p.opts.durationMs, soundFloorMs(p));
	// Steam adds its own fade-in + fade-out states around the display time.
	n.nToastDurationMS = Math.max(500, p.visibleMs - 2 * STEAM_FADE_MS) + (p.extraMs || 0);
	return true;
}

function onPopped(n: any): void {
	if (!n || n.eType !== ACHIEVEMENT_ETYPE) return;
	const s = getSettings();
	if (!s.enabled) return;
	const a = decode(n);
	// Progress updates ("3 / 10") are not unlocks: leave those to Steam.
	if (!a || !a.achieved) return;

	const test = forced && Date.now() < forced.until ? forced : null;
	const steamMs = n.nToastDurationMS;
	const p: Prepared = {
		key: String(n.notificationID), unlock: a, data: { name: a.name }, opts: buildOpts(s, !!test?.rare, resolveLook(s, !!test?.rare, a.appid)),
		visibleMs: 0, createdAt: Date.now(), assets: Promise.resolve(), slot: -1, k: 1, cardH: EST_CARD_H,
		ready: false, showAsked: false, started: false, startedAt: 0, exitAt: 0, failed: false,
		native: s.suppressNative === false,
	};
	const now = Date.now();
	const others = [...prepared.values()].filter((q) => !q.failed && (!q.started || !q.exitAt || q.exitAt + EXIT_MS > now));
	p.burst = others.length > 0;
	const limit = screenLimit();
	if (limit > 0 && others.length >= limit) {
		// It will wait for the groups ahead of it: Steam keeps its window open (hidden)
		// that much longer. A generous guess; the card leaves on our own timer anyway.
		const secs = burstSecs();
		const longest = Math.max(2500, s.durationRareMs, s.durationCommonMs);
		const sounds = Math.max(untilSound(false) ? soundLengthMs(s.soundCommon) : 0, untilSound(true) ? soundLengthMs(s.soundRare) : 0) + EXIT_MS;
		const each = Math.max(secs > 0 ? Math.min(longest, secs * 1000) : longest, sounds) + EXIT_MS + 250;
		let current = 0;
		for (const q of showing) current = Math.max(current, q.exitAt ? q.exitAt + EXIT_MS - now : each);
		const groupsAhead = Math.floor((others.length - showing.size) / limit);
		p.extraMs = Math.max(0, current) + groupsAhead * each + 1500;
	}
	const known = knownPct(a.appid, a.id) ?? (a.pct > 0 ? a.pct : undefined);
	// Rarity unknown yet (first unlock since the game started, or the client had no
	// cached stats): take the toast over now, look the rarity up while Steam builds
	// the popup, and hand it back if it turns out to be a common one we don't show.
	const pending = known === undefined && !test && !!a.appid;
	if (!decide(p, n, known, !!test) && !pending) return;
	if (pending && !s.showForCommon) n.nToastDurationMS = steamMs + (p.extraMs || 0);

	const warm = () => Promise.all([
		ensureFont(p.opts.font),
		!test && a.image ? iconDataUri(a.image).then((uri) => { if (uri) setIcon(p, uri); }) : Promise.resolve(),
		p.sound?.enabled && p.sound.path ? preloadSound(p.sound.path) : Promise.resolve(),
	]);
	p.assets = (async () => {
		if (pending) {
			await Promise.race([ensurePct(a.appid), new Promise((r) => setTimeout(r, 800))]);
			if (!decide(p, n, knownPct(a.appid, a.id), false)) {
				n.nToastDurationMS = steamMs + (p.extraMs || 0);
				if (p.win) handBack(p, 'common unlock, not shown');
				else prepared.delete(p.key);
				p.failed = true;
				return;
			}
		}
		await warm();
		// A sound loaded only now (a per-game preset's): the toast lasts as long as it.
		const floor = soundFloorMs(p);
		if (!p.started && !p.failed && floor > p.visibleMs) {
			p.visibleMs = floor;
			n.nToastDurationMS = Math.max(500, floor - 2 * STEAM_FADE_MS) + (p.extraMs || 0);
		}
	})().catch(() => {});
	linkSteamEnd(p, n);
	shortenOnScreen();
	prepared.set(p.key, p);
	if (test) forced = { ...test, until: 0 };
	dlog(`prepared ${p.key} app=${a.appid} rare=${p.opts.rare} pct=${known}`);
	// Steam may drop a toast before creating its popup; don't keep stale entries.
	setTimeout(() => { if (prepared.get(p.key) === p && !p.win) prepared.delete(p.key); }, 60000);
}

/** The icon arrived as a data: URI — use it, also in a card that is already built. */
function setIcon(p: Prepared, uri: string): void {
	p.iconUri = uri;
	p.data = { ...p.data, icon: uri };
	try {
		const wrap = p.frame?.contentDocument?.querySelector('.icwrap');
		if (!wrap) return;
		const img = wrap.ownerDocument.createElement('img');
		img.className = 'ic';
		img.src = uri;
		const old = wrap.querySelector('.ic');
		if (old) old.replaceWith(img);
	} catch { /* ignore */ }
}

// --- geometry ---------------------------------------------------------------------
function claimSlot(p: Prepared): number {
	let i = slots.findIndex((x) => !x);
	if (i < 0) i = slots.length;
	slots[i] = p;
	return i;
}

function releaseSlot(p: Prepared): void {
	const i = slots.indexOf(p);
	if (i >= 0) { slots[i] = null; slotH[i] = p.cardH * (p.k || 1) + nativeExtra(p, p.k || 1); }
	while (slots.length && !slots[slots.length - 1]) slots.pop();
	slotH.length = slots.length;
}

/** How much bigger than a 1280x800 screen the toast's screen is, in that window's
 *  CSS pixels (1 with auto-scale off).
 *
 *  A toast window's CSS pixel already follows the display scaling of its screen
 *  (devicePixelRatio 1.5 at 150%), and `screen` is that screen in CSS pixels: the
 *  monitor on the desktop, the game's own surface inside the in-game overlay. So
 *  screen size / 1280x800 is "how much bigger than the Steam Deck's screen", whatever
 *  mix of resolution and scaling produced it: the card keeps the same share of the
 *  screen on a 1080p monitor, a 4K one at 100% or 200%, or a game running at 720p.
 *  With auto-scale off the card follows the display scaling alone. */
function screenScale(win: any): number {
	if (getSettings().autoScale === false) return 1;
	const sw = Number(win?.screen?.width) || 0;
	const sh = Number(win?.screen?.height) || 0;
	return sw > 0 && sh > 0 ? Math.min(sw / SIZE_REF_W, sh / SIZE_REF_H) : 1;
}

/** On-screen scale of the card in a toast window, in that window's CSS pixels: the
 *  same model as the Decky version (card px * 1.356 * size% on a 1280x800 screen). */
function cardScale(win: any): number {
	const pct = Math.max(30, Math.min(250, Number(getSettings().scale) || 55)) / 100;
	return Math.max(0.2, Math.min(6, pct * SIZE_BASE * screenScale(win)));
}

function targetRect(p: Prepared): { x: number; y: number; width: number; height: number; cardW: number } {
	const win = p.win;
	// On the desktop this is the monitor's work area; inside the in-game overlay it is
	// the game's own surface (both verified live), so one formula covers both.
	const scr = win.screen || {};
	const area = {
		l: scr.availLeft || 0, t: scr.availTop || 0,
		w: scr.availWidth || scr.width || 1920, h: scr.availHeight || scr.height || 1080,
	};
	// The card document is laid out at its own size and the frame is scaled by k, so
	// everything below is (document px) * k = window px.
	// Steam creates the popup on one screen and then moves it to its own (another
	// monitor, or the game's surface), so the scale is re-read every time.
	const fresh = cardScale(win);
	if (Math.abs(fresh - p.k) > 0.0005) { p.k = fresh; p.applyScale?.(); }
	const k = p.k || 1;
	const cardW = Math.min(p.opts.width, area.w / k - 2 * MARGIN);
	// Steam's own toast, when kept, sits under the card in the same window.
	const extra = nativeExtra(p, k);
	const width = Math.max(Math.round((cardW + 2 * PAD) * k), p.native ? Math.round(PAD * k + (p.nativeW || 0)) : 0);
	const height = Math.round((p.cardH + 2 * PAD) * k + Math.max(0, extra - PAD * k));
	const pos = p.opts.position || 'top-center';
	const s = getSettings();
	// The offsets only apply to the Custom position, which starts from the center of
	// the screen; the fixed positions ignore them.
	const custom = pos === 'custom';
	// Offsets are 1280x800 px and follow the screen, not the card's size (as on Decky).
	const dk = screenScale(win);
	const offX = custom ? Number(s.offsetX) || 0 : 0;
	const offY = custom ? Number(s.offsetY) || 0 : 0;
	const bottom = custom ? offY > 0 : pos.startsWith('bottom');
	const dir = s.stackDir === 'up' || s.stackDir === 'down' ? s.stackDir : bottom ? 'up' : 'down';
	const hOf = (i: number) => {
		const q = queueMode() || i === p.slot ? p : slots[i];
		return q ? q.cardH * (q.k || k) + nativeExtra(q, q.k || k) : slotH[i] || EST_CARD_H * k;
	};
	const gap = STACK_GAP * k;
	// The first slot's card sits at the position plus the user's nudge (1280x800 px,
	// scaled with the screen); each next slot goes below or above the previous one.
	let top = custom ? area.t + (area.h - hOf(0)) / 2 + offY * dk
		: bottom ? area.t + area.h - MARGIN * k - hOf(0) : area.t + MARGIN * k;
	top = Math.max(area.t, Math.min(area.t + area.h - hOf(0), top));
	// The cards on screen form one band (minTop..maxBot). Each next one goes on the
	// chosen side of it; when that side has no room left it goes on the other side,
	// so cards never sit on top of each other (only a full screen can force that).
	const lo = area.t, hi = area.t + area.h;
	const fits = (y: number, h: number) => y >= lo - 0.5 && y + h <= hi + 0.5;
	let minTop = top, maxBot = top + hOf(0);
	for (let i = 1; i <= (queueMode() ? 0 : p.slot); i++) {
		const h = hOf(i);
		const above = minTop - gap - h, below = maxBot + gap;
		const [first, other] = dir === 'up' ? [above, below] : [below, above];
		top = fits(first, h) ? first : fits(other, h) ? other : first;
		minTop = Math.min(minTop, top);
		maxBot = Math.max(maxBot, top + h);
	}
	top = Math.max(area.t, Math.min(area.t + area.h - p.cardH * k - extra, top));   // never off screen
	let left = pos.endsWith('left') ? area.l + MARGIN * k
		: pos.endsWith('right') ? area.l + area.w - (MARGIN + cardW) * k
		: area.l + (area.w - cardW * k) / 2;
	left = Math.max(area.l, Math.min(area.l + area.w - cardW * k, left + offX * dk));
	let nx = Math.round(left - PAD * k);
	let ny = Math.round(top - PAD * k);
	// Once the card is showing it stays put while the others come and go.
	if (p.pin) ({ x: nx, y: ny } = p.pin);
	return { x: nx, y: ny, width, height, cardW };
}

// --- step 2: Steam created the popup for it -----------------------------------------
const TOAST_NAME = /^notificationtoasts_(?:uid\d+-)?(\d+)/;

function frameDocument(p: Prepared): string {
	const cardW = p.opts.width;
	const extra = `<style id="ktt-zoom">html{zoom:${p.k};}</style>` + '<style>' +
		`html,body{height:100%;}.wrap{padding:${PAD}px!important;min-height:100%!important;` +
		'justify-content:flex-start!important;align-items:flex-start!important;}' +
		`.cardwrap{width:${cardW}px!important;max-width:none!important;flex:0 0 auto!important;}` +
		'html.ktt-wait *,html.ktt-wait *::before,html.ktt-wait *::after{animation-play-state:paused!important;}' +
		'</style>';
	return renderToastHtml(p.data, p.opts)
		.replace('<html>', '<html class="ktt-wait">')
		.replace('</head>', `${extra}</head>`);
}

/** The card's height in its own (unzoomed) CSS pixels. Engines differ on whether
 *  layout queries inside a zoomed document are reported zoomed, so the wrapper's known
 *  width gives the ratio. */
function cardHeight(p: Prepared, fdoc: Document): number {
	const card = fdoc.getElementById('card');
	const wrap = fdoc.querySelector('.cardwrap') as HTMLElement | null;
	if (!card) return 0;
	// Layout sizes, not the bounding box: the entrance animation's first frame may
	// scale the card, and a box measured then would be too big.
	const h = card.offsetHeight;
	const declared = parseFloat(wrap?.style.width || '') || p.opts.width;
	const seen = wrap ? wrap.offsetWidth : 0;
	return seen > 0 && declared > 0 ? Math.round((h * declared) / seen) : Math.round(h);
}

function handBack(p: Prepared, why: string): void {
	if (p.failed) return;
	p.failed = true;
	lastToast = { key: p.key, rare: p.opts.rare, name: p.data.name, started: p.started, failed: true, cardH: p.cardH, at: Date.now() };
	backend.log(`hand back ${p.key}: ${why}`);
	try { p.frame?.remove(); } catch { /* ignore */ }
	try { p.win?.document?.getElementById('ktt-style')?.remove(); } catch { /* ignore */ }
	try { p.giveBackWindow?.(); } catch { /* ignore */ }
	if (p.exitTimer) clearTimeout(p.exitTimer);
	releaseSlot(p);
	prepared.delete(p.key);
	leftScreen(p);
	// Steam already asked for the sound and we swallowed it: give it back.
	if (p.showAsked && !p.started) soundFailed(p);
}

/** Our sound could not play: let Steam's own sound path run instead, so another
 *  plugin's custom achievement sound (or Steam's default) still plays. */
function soundFailed(p: Prepared): void {
	if (p.soundFellBack) return;
	p.soundFellBack = true;
	const fb = p.soundFallback;
	p.soundFallback = undefined;
	if (fb) {
		backend.log(`sound fallback ${p.key}`);
		try { fb(); } catch { /* ignore */ }
	}
}

/** True when the toast popup window `name` (or the notification id) is showing one
 *  of our cards. Kitsune Notifications reads this through window.__kitsuneTrophyToasts
 *  to leave those windows alone. */
export function ownsPopup(nameOrId: string | number): boolean {
	const str = String(nameOrId ?? '');
	const m = TOAST_NAME.exec(str);
	const p = prepared.get(m ? m[1] : str);
	return !!p && !p.failed && !!p.win;
}

/** True while one of our toasts owns the achievement sound. Other plugins (Kitsune
 *  Notifications) read this through window.__kitsuneTrophyToasts so they skip their
 *  own achievement sound instead of playing on top of ours. */
export function handlesAchievementSound(): boolean {
	const now = Date.now();
	for (const p of prepared.values()) {
		if (!p.failed && !p.native && !p.soundFellBack && p.sound?.enabled && p.sound.path && now - p.createdAt < 15000) return true;
	}
	return false;
}

function start(p: Prepared): void {
	if (p.started || p.failed) return;
	const limit = screenLimit();
	// Over the limit, or a group is already waiting: wait (hidden) until every toast
	// on screen is gone, then the next group shows together.
	if (showing.size === 0) groupSize = 0;
	if (limit > 0 && showing.size > 0 && groupSize >= limit) {
		if (!p.queued) {
			p.queued = true;
			waiting.push(p);
			try { if (p.frame) p.frame.style.visibility = 'hidden'; } catch { /* ignore */ }
			dlog(`waiting ${p.key} (${showing.size} on screen)`);
		}
		return;
	}
	const wi = waiting.indexOf(p);
	if (wi >= 0) waiting.splice(wi, 1);
	p.queued = false;
	showing.add(p);
	groupSize++;
	p.started = true;
	try {
		if (p.slot < 0) p.slot = claimSlot(p);
		const r = targetRect(p);
		p.pin = { x: r.x, y: r.y };
		p.place?.();
		if (p.frame) p.frame.style.visibility = '';
	} catch { /* ignore */ }
	try {
		p.frame?.contentDocument?.documentElement.classList.remove('ktt-wait');
	} catch { /* ignore */ }
	playSlot(p.sound, (ok) => { if (!ok) soundFailed(p); });
	p.startedAt = Date.now();
	const secs = burstSecs();
	const cut = (p.burst || waiting.length) && secs > 0 ? Math.min(p.visibleMs, secs * 1000) : p.visibleMs;
	// Never before its sound has finished (when the option is on), even when cut for a queue.
	const showMs = Math.max(cut, soundFloorMs(p));
	if (showMs > p.visibleMs) p.visibleMs = showMs;
	scheduleExit(p, p.startedAt + Math.max(400, showMs - EXIT_MS));
	if (forced?.resolve) { forced.resolve(true); forced = null; }
	lastToast = { key: p.key, rare: p.opts.rare, name: p.data.name, started: true, failed: false, cardH: p.cardH, at: Date.now() };
	dlog(`started ${p.key}`);
}

/** Start our exit animation at `at` (ms epoch). An exit that ends well before Steam
 *  closes the window also frees the card's spot, so the next toast can take it. */
function scheduleExit(p: Prepared, at: number): void {
	if (p.exitTimer) clearTimeout(p.exitTimer);
	p.exitAt = at;
	p.exitTimer = setTimeout(() => {
		try {
			const doc = p.frame?.contentDocument;
			doc?.getElementById('card')?.classList.add('out');
			doc?.querySelectorAll('.edgefx').forEach((el) => el.classList.add('out'));
		} catch { /* ignore */ }
		// Once the exit has played the spot is free again (and a waiting group may go).
		p.exitTimer = setTimeout(() => { p.left = true; releaseSlot(p); leftScreen(p); }, EXIT_MS);
	}, Math.max(0, at - Date.now()));
}

/** Steam keeps only a few toast windows at once, so a window left open (empty) after
 *  a shortened card would hold the next unlock back until Steam's own timer ran out.
 *  Steam ends a toast as soon as its notification's fnNotificationResolved() says so
 *  (polled every frame while it shows): we answer "done" once our card has left, and
 *  fall back to Steam's own duration otherwise (a card handed back, for one). */
function linkSteamEnd(p: Prepared, n: any): void {
	if (typeof n?.fnNotificationResolved === 'function') return;   // Steam's own, keep it
	let shownAt = 0;
	n.fnNotificationResolved = () => {
		if (p.left) return true;
		const now = Date.now();
		if (!shownAt) shownAt = now;
		if (p.queued && !p.failed) return now - shownAt > 120000;            // waiting its turn
		if (p.started && !p.failed) return now - p.startedAt >= p.visibleMs + 1500;   // safety net
		return now - shownAt >= (Number(n.nToastDurationMS) || 0) + 2 * STEAM_FADE_MS;
	};
}

/** `p` is gone (exit played, window closed or handed back). When the screen is
 *  empty, the next group of waiting toasts shows. */
function leftScreen(p: Prepared): void {
	showing.delete(p);
	const wi = waiting.indexOf(p);
	if (wi >= 0) waiting.splice(wi, 1);
	if (showing.size > 0) return;
	const limit = screenLimit() || Infinity;
	const group: Prepared[] = [];
	while (waiting.length && group.length < limit) {
		const next = waiting.shift()!;
		if (next.failed || !next.win || !prepared.has(next.key) || !next.ready) continue;
		next.queued = false;
		group.push(next);
	}
	for (const q of group) start(q);
}

/** A new unlock arrived: cut the toasts already on screen down to the user's
 *  "seconds per toast when more arrive" (never below what each has already shown,
 *  and never before its sound has finished). */
function shortenOnScreen(): void {
	const secs = Number(getSettings().queueSeconds) || 0;
	if (!(secs > 0)) return;
	const now = Date.now();
	for (const q of prepared.values()) {
		if (!q.started || q.failed || !q.exitAt) continue;
		const at = Math.max(q.startedAt + secs * 1000 - EXIT_MS, now + 150, q.startedAt + soundFloorMs(q) - EXIT_MS);
		if (at < q.exitAt - 50) scheduleExit(q, at);
	}
}

function onPopupCreated(popup: any): void {
	const win = popup?.window;
	const m = TOAST_NAME.exec(String(win?.name || ''));
	if (!m) return;
	const p = prepared.get(m[1]);
	if (!p || p.win) return;
	try {
		const doc: Document = win.document;
		const sc = win.SteamClient;
		if (!doc?.body || typeof sc?.Window?.MoveTo !== 'function' || typeof sc.Window.ResizeTo !== 'function') {
			prepared.delete(p.key);
			return;
		}
		p.win = win;
		p.k = cardScale(win);
		// The slot (its spot in the stack) is taken when the card actually shows.

		// Every move Steam (or another plugin) makes lands on our spot instead.
		const rawMove = sc.Window.MoveTo.bind(sc.Window);
		const rawResize = sc.Window.ResizeTo.bind(sc.Window);
		// Steam passes the screen's scale as the third argument of MoveTo/ResizeTo (newer
		// clients pass a number, 1.5 at 150%); our sizes use the same units as its
		// coordinates, so every resize and move of ours passes the value Steam last used.
		let dpiArg: unknown = false;
		let steamSize: [number, number] = [win.outerWidth, win.outerHeight];
		const noteNative = () => {
			p.nativeW = steamSize[0];
			p.nativeH = steamSize[1];
			try {
				const st = doc.documentElement.style;
				st.setProperty('--ktt-nl', `${Math.round(PAD * (p.k || 1))}px`);
				st.setProperty('--ktt-nw', `${steamSize[0]}px`);
				st.setProperty('--ktt-nh', `${steamSize[1]}px`);
			} catch { /* ignore */ }
		};
		if (p.native) noteNative();
		let steamXY: [number, number] | null = null;
		p.giveBackWindow = () => {
			try { if (doc.title.includes(MICA_MARKER)) doc.title = doc.title.replace(` ${MICA_MARKER}`, ''); } catch { /* ignore */ }
			if (steamSize[0] > 0 && steamSize[1] > 0) rawResize(steamSize[0], steamSize[1], dpiArg);
			if (steamXY) rawMove(steamXY[0], steamXY[1], dpiArg);
		};
		// Frosted glass: Kitsune Mica blurs a toast window only when its title carries
		// "[mica]" and we ask it to (after every resize; it throttles at 250 ms).
		let micaTimer: ReturnType<typeof setTimeout> | undefined;
		const askMica = () => {
			if (!p.opts.glass || p.failed) return;
			try {
				const base = String(doc.title || '').startsWith('notificationtoasts') ? doc.title : String(win.name || 'notificationtoasts');
				if (!base.includes(MICA_MARKER)) doc.title = `${base} ${MICA_MARKER}`;
			} catch { /* ignore */ }
			if (micaTimer) clearTimeout(micaTimer);
			micaTimer = setTimeout(() => {
				try { void (w.Millennium?.callServerMethod?.('kitsune-mica', 'PatchMarkedWindows') as Promise<unknown> | undefined)?.catch?.(() => {}); } catch { /* Mica not installed */ }
			}, 300);
		};
		let narrowed = false;
		const placeNow = () => {
			if (p.failed) return;
			const r = targetRect(p);
			// A screen narrower than the card: the card shrinks to fit it.
			if (narrowed || r.cardW < p.opts.width - 0.5) {
				narrowed = true;
				try {
					const wrap = p.frame?.contentDocument?.querySelector('.cardwrap') as HTMLElement | null;
					wrap?.style.setProperty('width', `${Math.floor(r.cardW)}px`, 'important');
				} catch { /* ignore */ }
			}
			if (p.native) noteNative();
			try { rawResize(r.width, r.height, dpiArg); } catch { /* ignore */ }
			try { rawMove(r.x, r.y, dpiArg); } catch { /* ignore */ }
			askMica();
		};
		p.place = () => {
			placeNow();
			// `screen` only describes the final screen once the window has landed on
			// it; settle with a few follow-up passes (no-ops when nothing changed).
			for (const ms of [80, 250, 600]) setTimeout(placeNow, ms);
		};
		sc.Window.MoveTo = (x: number, y: number, ...rest: unknown[]) => {
			if (rest.length) dpiArg = rest[0];
			steamXY = [x, y];
			if (p.failed) return rawMove(x, y, ...rest);
			const r = targetRect(p);
			return rawMove(r.x, r.y, dpiArg);
		};
		// Newer clients also resize the toast window on every frame of its slide in and
		// out (to its own 283 px width): keep our size instead.
		sc.Window.ResizeTo = (width: number, height: number, ...rest: unknown[]) => {
			if (rest.length) dpiArg = rest[0];
			steamSize = [width, height];
			if (p.failed) return rawResize(width, height, ...rest);
			if (p.native) noteNative();
			const r = targetRect(p);
			return rawResize(r.width, r.height, dpiArg);
		};
		if (typeof sc.Window.MoveToLocation === 'function') {
			const rawLoc = sc.Window.MoveToLocation.bind(sc.Window);
			sc.Window.MoveToLocation = (...args: unknown[]) => {
				if (p.failed) return rawLoc(...args);
				const r = targetRect(p);
				return rawMove(r.x, r.y, dpiArg);
			};
		}

		// Hide Steam's markup (it keeps rendering, untouched) and neutralise page-level
		// animations other plugins may add to toast windows.
		const style = doc.createElement('style');
		style.id = 'ktt-style';
		style.textContent =
			'html,body{background:transparent!important;overflow:hidden!important;margin:0!important;}' +
			'html{animation:none!important;transform:none!important;opacity:1!important;}' +
			(p.native
				// Steam's own toast stays, in its own size, under our card.
				? 'body>*:not(#ktt-frame):not(style):not(script){position:fixed!important;left:var(--ktt-nl,0px)!important;' +
					'right:auto!important;top:auto!important;bottom:0!important;width:var(--ktt-nw,283px)!important;' +
					'height:var(--ktt-nh,80px)!important;z-index:2!important;margin:0!important;}'
				: '#popup_target,body>*:not(#ktt-frame){display:none!important;}') +
			'#ktt-frame{position:fixed;inset:0;width:100%;height:100%;border:0;background:transparent;display:block!important;}';
		(doc.head || doc.documentElement).appendChild(style);
		// The card document is zoomed (a layout zoom, like the browser's own): text and
		// effects are laid out and drawn at the final size, so they stay sharp.
		p.applyScale = () => {
			try {
				const fdoc = p.frame?.contentDocument;
				const z = fdoc?.getElementById('ktt-zoom');
				if (z) z.textContent = `html{zoom:${p.k};}`;
			} catch { /* ignore */ }
		};
		p.place();

		const frame = doc.createElement('iframe');
		frame.id = 'ktt-frame';
		frame.setAttribute('allowtransparency', 'true');
		p.frame = frame;
		frame.addEventListener('load', () => {
			void (async () => {
				try {
					const fdoc = frame.contentDocument;
					if (!fdoc) throw new Error('no frame document');
					try { await Promise.race([(fdoc as any).fonts?.ready, new Promise((r) => setTimeout(r, 300))]); } catch { /* ignore */ }
					// The icon may have arrived while this document was still loading.
					if (p.iconUri) setIcon(p, p.iconUri);
					keepOutlineFitted(fdoc);
					const card = fdoc.getElementById('card');
					const h = cardHeight(p, fdoc);
					if (!h) throw new Error('card not measurable');
					p.cardH = h;
					p.place?.();
					// A late font, a longer text or a narrowed card changes the height:
					// follow it, so the window always fits the card exactly.
					try {
						const RO = (frame.contentWindow as any)?.ResizeObserver;
						if (RO && card) {
							new RO(() => {
								const now = cardHeight(p, fdoc);
								if (now && Math.abs(now - p.cardH) > 1 && !p.failed) { p.cardH = now; p.place?.(); }
							}).observe(card);
						}
					} catch { /* keep the measured height */ }
					p.ready = true;
					if (p.showAsked) start(p);
				} catch (e) {
					handBack(p, String(e));
				}
			})();
		});
		// The font/icon were warmed since the notification was prepared; give them a
		// brief moment, then build the card with whatever is ready.
		void Promise.race([p.assets, new Promise((r) => setTimeout(r, 1000))]).then(() => {
			if (p.failed) return;
			try {
				frame.srcdoc = frameDocument(p);
				doc.body.appendChild(frame);
			} catch (e) {
				handBack(p, String(e));
			}
		});
		dlog(`took over ${win.name} slot=${p.slot}`);
	} catch (e) {
		handBack(p, String(e));
	}
}

function onPopupDestroyed(popup: any): void {
	const m = TOAST_NAME.exec(String(popup?.window?.name || popup?.m_strName || ''));
	if (!m) return;
	const p = prepared.get(m[1]);
	if (!p) return;
	if (p.exitTimer) clearTimeout(p.exitTimer);
	releaseSlot(p);
	prepared.delete(p.key);
	leftScreen(p);
}

// --- install -----------------------------------------------------------------------
/** Run our popup callback before other plugins' (so our MoveTo hook is the innermost
 *  one and decides the final position). Best effort: the list's internals are private. */
function moveCallbackFirst(list: any, fn: unknown): void {
	try {
		for (const key of Object.keys(list || {})) {
			const arr = list[key];
			if (!Array.isArray(arr)) continue;
			const i = arr.findIndex((x: any) => x === fn || x?.m_fnCallback === fn || x?.callback === fn);
			if (i > 0) arr.unshift(arr.splice(i, 1)[0]);
		}
	} catch { /* keep registration order */ }
}

function patch(owner: any, name: string, make: (orig: (...a: any[]) => any, live: () => boolean) => (...a: any[]) => any): void {
	const orig = owner?.[name];
	if (typeof orig !== 'function') throw new Error(`missing ${name}`);
	let live = true;
	const patched = make(orig, () => live);
	owner[name] = patched;
	// If another plugin patched over us, leave the chain alone and just go inert.
	restore.push(() => { live = false; if (owner[name] === patched) owner[name] = orig; });
}

export function installTakeover(attempt = 0): void {
	const store = w.NotificationStore;
	const mgr = w.g_PopupManager;
	if (!store || !mgr?.AddPopupCreatedCallback) {
		if (attempt < 60) setTimeout(() => installTakeover(attempt + 1), 500);
		else backend.log('NotificationStore / g_PopupManager never appeared; toasts stay native');
		return;
	}
	try {
		const proto = Object.getPrototypeOf(store);
		patch(proto, 'PopNextToastNotification', (orig, live) => function (this: any, ...args: any[]) {
			const n = orig.apply(this, args);
			if (live()) { try { onPopped(n); } catch (e) { dlog(`onPopped failed: ${e}`); } }
			return n;
		});
		// Hold the toast back (briefly) until our card is measured and placed.
		patch(proto, 'BReadyToShowToast', (orig, live) => function (this: any, ...args: any[]) {
			if (live()) {
				const p = prepared.get(String(args[0]?.notificationID));
				if (p && p.win && !p.ready && !p.failed && Date.now() - p.createdAt < READY_DEADLINE_MS) return false;
			}
			return orig.apply(this, args);
		});
		// Steam calls this the moment it shows the toast window: start our card and
		// play our sound instead of Steam's.
		patch(proto, 'PlayNotificationSound', (orig, live) => function (this: any, ...args: any[]) {
			if (live()) {
				const p = prepared.get(String(args[0]?.notificationID));
				if (p && p.win && !p.failed) {
					p.showAsked = true;
					if (p.ready) start(p);
					else setTimeout(() => { if (!p.started && !p.failed && !p.queued) { if (p.ready) start(p); else handBack(p, 'card not ready in time'); } }, 1500);
					if (p.sound?.enabled && p.sound.path && !p.native) {  // ours replaces it
						const self = this;
						p.soundFallback = () => orig.apply(self, args);
						return undefined;
					}
				}
			}
			return orig.apply(this, args);
		});
		const created = mgr.AddPopupCreatedCallback(onPopupCreated);
		const destroyed = mgr.AddPopupDestroyedCallback(onPopupDestroyed);
		moveCallbackFirst(mgr.m_rgPopupCreatedCallbacks, onPopupCreated);
		restore.push(() => { try { created?.Unregister?.(); } catch { /* ignore */ } });
		restore.push(() => { try { destroyed?.Unregister?.(); } catch { /* ignore */ } });
		backend.log('toast takeover installed');
	} catch (e) {
		uninstallTakeover();
		backend.log(`toast takeover NOT installed (${e}); toasts stay native`);
	}
}

let lastToast: { key: string; rare: boolean; name: string; started: boolean; failed: boolean; cardH: number; at: number } | null = null;

/** Installed? + the last toast we handled (diagnostics). */
export function takeoverState(): { installed: boolean; active: number; last: typeof lastToast } {
	return { installed: restore.length > 0, active: prepared.size, last: lastToast };
}

export function uninstallTakeover(): void {
	for (const fn of restore.splice(0)) { try { fn(); } catch { /* ignore */ } }
	prepared.clear();
	slots.length = 0;
	slotH.length = 0;
	showing.clear();
	waiting.length = 0;
	groupSize = 0;
}

/** Fire a real Steam achievement notification and style it as common/rare. Resolves
 *  false when Steam never showed a toast for it (e.g. notifications are off). */
export function testToast(rare: boolean, appid?: number): Promise<boolean> {
	return new Promise<boolean>((resolve) => {
		const store = w.NotificationStore;
		if (typeof store?.TestAchievement !== 'function') { resolve(false); return; }
		const mine = { rare, until: Date.now() + 4000, resolve };
		forced = mine;
		setTimeout(() => { if (forced === mine || (forced && forced.resolve === resolve)) { forced = null; resolve(false); } }, 4500);
		try {
			void store.TestAchievement(appid || 480);
		} catch {
			forced = null;
			resolve(false);
		}
	});
}
