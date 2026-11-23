// The display fonts ship inside the plugin (assets/fonts, SIL OFL). They are read
// through the backend and inlined as @font-face data: URIs, so the toast never
// requests anything from the network and works offline.

import manifest from '../assets/fonts/fonts.json';
import { backend } from './backend';
import { getFont, hasFontCss, setFontCss } from './themes';

interface Face { file: string; weight: string; range: string }
interface FontEntry { family: string; faces: Face[] }

const MANIFEST = manifest as unknown as Record<string, FontEntry>;
const jobs = new Map<string, Promise<void>>();

async function buildCss(id: string): Promise<string> {
	const font = MANIFEST[id];
	if (!font) return '';
	// One rule per file. A variable font is listed once per requested weight: merge
	// those into a weight RANGE. A single static weight is widened to 100..900 so the
	// card's 600/700/800 text still matches it (e.g. "Press Start 2P" is 400 only).
	const byFile = new Map<string, { weights: number[]; range: string }>();
	for (const face of font.faces) {
		const entry = byFile.get(face.file) ?? { weights: [], range: face.range };
		entry.weights.push(...String(face.weight).split(/\s+/).map(Number));
		byFile.set(face.file, entry);
	}
	const all = new Set<number>();
	byFile.forEach((e) => e.weights.forEach((w) => all.add(w)));
	const rules: string[] = [];
	for (const [file, entry] of byFile) {
		const res = await backend.readAsset({ kind: 'font', name: file });
		if (!res.ok || !res.data) continue;
		const lo = Math.min(...entry.weights);
		const hi = Math.max(...entry.weights);
		const weight = all.size === 1 ? '100 900' : lo !== hi ? `${lo} ${hi}` : String(lo);
		rules.push(
			`@font-face{font-family:'${font.family}';font-style:normal;font-weight:${weight};font-display:block;` +
			`src:url(data:font/woff2;base64,${res.data}) format('woff2');unicode-range:${entry.range};}`,
		);
	}
	return rules.join('');
}

/** Make sure a bundled display font's inline CSS is loaded (no-op for system fonts). */
export function ensureFont(id?: string): Promise<void> {
	const key = id || '';
	if (!getFont(key)?.bundled || hasFontCss(key)) return Promise.resolve();
	let job = jobs.get(key);
	if (!job) {
		job = buildCss(key)
			.then((css) => { if (css) setFontCss(key, css); })
			.catch(() => {})
			.finally(() => { jobs.delete(key); });
		jobs.set(key, job);
	}
	return job;
}
