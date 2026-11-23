// The settings page (Millennium -> Plugins -> Kitsune Trophy Toasts): a pinned live
// preview on top, then one section at a time (Look, Sounds, Presets, General,
// Per game, Advanced). Everything saves as you change it.

import {
	DialogButton,
	DialogControlsSection,
	Dropdown,
	DropdownItem,
	Field,
	type SingleDropdownOption,
	SliderField,
	TextField,
	ToggleField,
} from '@steambrew/client';

import { backend } from './backend';
import { ensureFont } from './fonts';
import { appName, currentGame } from './gamedata';
import {
	LANGUAGE_NAMES, type Lang, type LangSetting, getLangSetting, setLangSetting, steamLanguageNow, t, useLanguage,
} from './i18n';
import { type Preset, allPresets, buildOpts, presetPatchTier, presetsForTier, tierLook } from './presets';
import {
	type AchSettings, deleteCustomPreset, getSettings, importCustomPresets, saveMasterPreset, saveSettings, saveSlot,
	saveTierPreset, setDefaultPreset, setGamePreset, subscribe,
} from './settings';
import { BUILTIN_PREFIX, BUILTIN_SOUNDS, playSlot, preloadSound } from './sound';
import { testToast } from './takeover';
import {
	ACCENTS, AMBIENTS, ANIMATIONS, type EffectGroup, FONTS, LAYOUTS, POSITIONS, THEMES,
	effectsInGroup, getTheme, groupChoice, resolveAccent, setGroupChoice,
} from './themes';
import { type ToastData, renderPreviewHtml } from './toast';
import { UpdateCheckField } from './UpdateCheck';

declare global {
	// JSX is compiled with `jsxFactory: window.SP_REACT.createElement`, so raw host
	// elements (`<div>`, `<>`) need this stub to satisfy the type-checker.
	namespace JSX {
		// eslint-disable-next-line @typescript-eslint/no-empty-interface
		interface IntrinsicElements { [elem: string]: any; }
	}
}

const { useState, useEffect, useMemo } = (window as any).SP_REACT as {
	useState: <T>(initial: T | (() => T)) => [T, (value: T | ((prev: T) => T)) => void];
	useEffect: (cb: () => void | (() => void), deps?: unknown[]) => void;
	useMemo: <T>(fn: () => T, deps: unknown[]) => T;
};

const SECTIONS = ['look', 'sounds', 'presets', 'general', 'games', 'advanced'] as const;
type Section = (typeof SECTIONS)[number];

const hint = { fontSize: '12px', opacity: 0.6, padding: '2px 0 6px' } as const;
const heading = { fontWeight: 'bold', padding: '12px 0 2px' } as const;
const row = { display: 'flex', flexWrap: 'wrap', gap: '8px', padding: '4px 0' } as const;

function titleCase(id: string): string {
	return id.replace(/[-_]/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

function baseName(path: string): string {
	return path.split(/[\\/]/).pop() || path;
}

function previewData(rare: boolean): ToastData {
	const pct = rare ? 2.3 : 47.5;
	return {
		name: rare ? t('toast.sampleRare') : t('toast.sampleCommon'),
		pct,
		rarityText: t('toast.rarity', { pct: pct.toFixed(1) }),
	};
}

function presetSwatch(p: Preset): string {
	const look = p.rare || p.common;
	if (!look) return '#888';
	const [a, b] = resolveAccent(getTheme(look.theme), look.accent);
	return `linear-gradient(135deg,${a},${b})`;
}

function presetScopeTag(p: Preset): string {
	if (p.scope === 'both') return t('presets.tagMaster');
	if (p.scope === 'rare') return t('presets.tagRare');
	return t('presets.tagCommon');
}

function presetSoundTag(p: Preset): string {
	const name = (sl?: { enabled: boolean; path: string }) => {
		if (!sl) return '';
		if (!sl.enabled || !sl.path) return '—';
		const v = sl.path.startsWith(BUILTIN_PREFIX) ? sl.path.slice(BUILTIN_PREFIX.length) : baseName(sl.path);
		return v.replace(/\.[a-z0-9]+$/i, '');
	};
	const parts = [name(p.common?.sound), name(p.rare?.sound)].filter(Boolean);
	return parts.length ? ` · ♪ ${parts.join(' / ')}` : '';
}

const opt = (data: string, label: string) => ({ data, label });

export const SettingsPanel = () => {
	const lang = useLanguage();
	const [s, setS] = useState<AchSettings>(() => getSettings());
	const [section, setSection] = useState<Section>('look');
	const [rare, setRare] = useState(false);
	const [nonce, setNonce] = useState(0);
	const [frameH, setFrameH] = useState(150);
	const [presetName, setPresetName] = useState('');
	const [ioMsg, setIoMsg] = useState('');
	const [testMsg, setTestMsg] = useState('');
	const [game, setGame] = useState<{ appid: number; name: string } | null>(null);
	const [langSetting, setLang] = useState<LangSetting>(getLangSetting);
	const [steamLang, setSteamLang] = useState<Lang>(lang);

	// Settings load asynchronously at startup and can change from elsewhere.
	useEffect(() => subscribe((next) => setS(next)), []);
	useEffect(() => { void steamLanguageNow().then(setSteamLang); }, []);
	useEffect(() => {
		const read = () => setGame(currentGame());
		read();
		const iv = setInterval(read, 2000);
		return () => clearInterval(iv);
	}, []);

	const bump = () => setNonce((n) => n + 1);
	const update = (patch: Partial<AchSettings>) => setS(saveSettings(patch));
	const off = !s.enabled;
	const tierName = rare ? t('studio.tierRare') : t('studio.tierCommon');
	const key = (base: string) => `${base}${rare ? 'Rare' : 'Common'}` as keyof AchSettings;

	// --- live preview: only VISUAL settings rebuild it (so volume etc. never reload it)
	const look = tierLook(s, rare);
	const fontId = look.font || '';
	useEffect(() => {
		let on = true;
		void ensureFont(fontId).then(() => { if (on) setNonce((n) => n + 1); });
		return () => { on = false; };
	}, [fontId]);
	const previewKey = JSON.stringify([look.theme, look.anim, look.accent, look.ambient, look.font, look.fxColor, look.fx,
		s.width, s.layout, s.bgOpacity, s.cardOpacity, rare, nonce, lang]);
	const html = useMemo(
		() => renderPreviewHtml(previewData(rare), buildOpts(s, rare, look)) + `<!--p${nonce}-->`,
		[previewKey],
	);
	const fitPreview = (e: any) => {
		const el = e?.currentTarget as HTMLIFrameElement | undefined;
		if (!el) return;
		const measure = () => {
			try {
				const card = el.contentDocument?.getElementById('card');
				if (card && card.offsetHeight > 0) setFrameH(card.offsetHeight + 56);
			} catch { /* ignore */ }
		};
		measure();
		setTimeout(measure, 400);
	};
	const replay = () => { bump(); playSlot(look.sound); };
	const fireTest = async (isRare: boolean) => {
		setTestMsg('');
		const ok = await testToast(isRare, game?.appid);
		if (!ok) setTestMsg(t('preview.testFailed'));
	};

	const tierButton = (isRare: boolean, label: string) => (
		<DialogButton
			style={{ flex: '1 1 0', minWidth: 0, height: 34, opacity: rare === isRare ? 1 : 0.55, boxShadow: rare === isRare ? 'inset 0 -2px 0 #fff' : 'none' }}
			onClick={() => { setRare(isRare); }}
		>
			{label}
		</DialogButton>
	);

	const preview = (
		<div style={{ paddingBottom: 10 }}>
			<iframe
				title="preview"
				srcDoc={html}
				onLoad={fitPreview}
				style={{ display: 'block', width: '100%', maxWidth: Math.max(360, s.width + 60), height: frameH, margin: '0 auto', border: 0, borderRadius: 6, background: '#0c0d10' }}
			/>
			<div style={{ ...row, paddingTop: 8, alignItems: 'center' }}>
				<span style={{ fontSize: 12, opacity: 0.7, paddingRight: 4 }}>{t('preview.editing')}:</span>
				{tierButton(false, t('studio.tierCommon'))}
				{tierButton(true, t('studio.tierRare'))}
				<DialogButton style={{ flex: '1 1 0', minWidth: 0, height: 34 }} onClick={replay}>{t('studio.replay')}</DialogButton>
			</div>
			<div style={row}>
				<DialogButton style={{ flex: '1 1 0', minWidth: 0, height: 34 }} disabled={off} onClick={() => { void fireTest(false); }}>{t('preview.common')}</DialogButton>
				<DialogButton style={{ flex: '1 1 0', minWidth: 0, height: 34 }} disabled={off} onClick={() => { void fireTest(true); }}>{t('preview.rare')}</DialogButton>
			</div>
			<div style={hint}>{testMsg || t('preview.testNote')}</div>
		</div>
	);

	// --- Look -----------------------------------------------------------------------
	const fx = s[key('fx')] as string[];
	const setFx = (next: string[]) => update({ [key('fx')]: next } as Partial<AchSettings>);
	const setGroup = (group: EffectGroup, id: string) => setFx(setGroupChoice(fx, group, id));
	const toggleFlair = (id: string, on: boolean) => {
		const next = fx.filter((x) => x !== id);
		if (on) next.push(id);
		setFx(next);
	};
	const lookDropdown = (label: string, field: string, options: { data: string; label: string }[]) => (
		<DropdownItem
			label={label} disabled={off} rgOptions={options} selectedOption={s[key(field)] as string}
			onChange={(o: SingleDropdownOption) => update({ [key(field)]: o.data } as Partial<AchSettings>)}
		/>
	);
	const applyPreset = (p: Preset) => { update(presetPatchTier(p, rare)); bump(); };

	const lookSection = (
		<DialogControlsSection>
			<div style={heading}>{t('studio.presets')}</div>
			<div style={hint}>{t('studio.presetsDesc')} <b>{tierName}</b></div>
			<div style={row}>
				{presetsForTier(rare).map((p) => (
					<DialogButton
						key={p.id}
						style={{ flex: '1 1 30%', minWidth: 150, height: 38, display: 'flex', alignItems: 'center', gap: 8, padding: '0 10px', textAlign: 'left' }}
						disabled={off}
						onClick={() => applyPreset(p)}
					>
						<span style={{ width: 14, height: 14, borderRadius: 4, flex: '0 0 auto', background: presetSwatch(p) }} />
						<span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{p.name}</span>
					</DialogButton>
				))}
			</div>

			<div style={heading}>{t('studio.edit')} — {tierName}</div>
			{lookDropdown(t('look.theme'), 'theme', THEMES.map((th) => opt(th.id, th.name)))}
			{lookDropdown(t('look.font'), 'font', FONTS.map((f) => opt(f.id, f.id === '' ? t('accent.default') : f.name)))}
			{lookDropdown(t('look.effect'), 'anim', ANIMATIONS.map((a) => opt(a.id, t(`anim.${a.id}` as any))))}
			{lookDropdown(t('look.accent'), 'accent', ACCENTS.map((a) => opt(a.id, a.id === '' ? t('accent.default') : a.name)))}
			{lookDropdown(t('look.ambient'), 'ambient', [opt('', t('accent.default')), ...AMBIENTS.map((a) => opt(a.id, t(`amb.${a.id}` as any)))])}
			<DropdownItem
				label={t('look.outline')} disabled={off} selectedOption={groupChoice(fx, 'outline')}
				rgOptions={[opt('', t('fx.none')), ...effectsInGroup('outline').map((e) => opt(e.id, t(`fx.${e.id}` as any)))]}
				onChange={(o: SingleDropdownOption) => setGroup('outline', o.data as string)}
			/>
			<DropdownItem
				label={t('look.particles')} disabled={off} selectedOption={groupChoice(fx, 'particles')}
				rgOptions={[opt('', t('fx.none')), ...effectsInGroup('particles').map((e) => opt(e.id, t(`fx.${e.id}` as any)))]}
				onChange={(o: SingleDropdownOption) => setGroup('particles', o.data as string)}
			/>
			{lookDropdown(t('look.fxColor'), 'fxColor', ACCENTS.map((a) => opt(a.id, a.id === '' ? t('accent.default') : a.name)))}
			<div style={heading}>{t('look.flair')}</div>
			{effectsInGroup('flair').map((e) => (
				<ToggleField
					key={e.id} label={t(`fx.${e.id}` as any)} disabled={off} checked={fx.includes(e.id)}
					onChange={(v: boolean) => toggleFlair(e.id, v)}
				/>
			))}
			<SliderField
				label={rare ? t('behavior.durationRare') : t('behavior.durationCommon')} disabled={off}
				value={Math.round((rare ? s.durationRareMs : s.durationCommonMs) / 1000)} min={3} max={15} step={1} showValue={true}
				onChange={(v: number) => update(rare ? { durationRareMs: v * 1000 } : { durationCommonMs: v * 1000 })}
			/>
		</DialogControlsSection>
	);

	// --- Sounds ----------------------------------------------------------------------
	const which = rare ? 'soundRare' : 'soundCommon';
	const slot = s[which];
	const customChosen = !!slot.path && !slot.path.startsWith(BUILTIN_PREFIX);
	const CUSTOM = '__custom__';
	const pickSound = async () => {
		try {
			const path = await (window as any).SteamClient?.System?.OpenFileDialog?.({
				strTitle: t('sounds.pickTitle'),
				rgFilters: [{ strFileTypeName: 'Audio', rFilePatterns: ['*.mp3', '*.wav', '*.ogg', '*.m4a', '*.flac', '*.opus'] }],
			});
			if (!path || typeof path !== 'string') return;
			if (!(await preloadSound(path))) return;   // unreadable / unsupported: keep the old one
			setS(saveSlot(which, { path }));
		} catch { /* cancelled */ }
	};
	const soundsSection = (
		<DialogControlsSection>
			<div style={heading}>{rare ? t('sounds.rare') : t('sounds.common')}</div>
			<ToggleField
				label={t('sounds.enable')} checked={slot.enabled} disabled={off}
				onChange={(v: boolean) => setS(saveSlot(which, { enabled: v }))}
			/>
			<DropdownItem
				label={t('sounds.sound')} disabled={off || !slot.enabled}
				selectedOption={customChosen ? CUSTOM : slot.path}
				rgOptions={[
					...BUILTIN_SOUNDS.map((id) => opt(`${BUILTIN_PREFIX}${id}`, titleCase(id))),
					opt(CUSTOM, t('sounds.custom')),
				]}
				onChange={(o: SingleDropdownOption) => {
					if (o.data === CUSTOM) { void pickSound(); return; }
					void preloadSound(o.data as string);
					setS(saveSlot(which, { path: o.data as string }));
				}}
			/>
			<Field label={t('sounds.custom')} description={customChosen ? baseName(slot.path) : t('sounds.noFile')}>
				<DialogButton style={{ minWidth: 200 }} disabled={off || !slot.enabled} onClick={() => { void pickSound(); }}>{t('sounds.pick')}</DialogButton>
			</Field>
			<SliderField
				label={t('sounds.volume')} disabled={off || !slot.enabled}
				value={Math.round(slot.volume * 100)} min={0} max={100} step={5} showValue={true} valueSuffix=" %"
				onChange={(v: number) => setS(saveSlot(which, { volume: v / 100 }))}
			/>
			<Field label={t('sounds.test')}>
				<DialogButton style={{ minWidth: 200 }} disabled={off || !slot.enabled || !slot.path} onClick={() => { playSlot(getSettings()[which]); }}>
					{t('sounds.test')}
				</DialogButton>
			</Field>
			<SliderField
				label={t('sounds.master')} disabled={off}
				value={s.masterVolume} min={0} max={100} step={5} showValue={true} valueSuffix=" %"
				onChange={(v: number) => update({ masterVolume: v })}
			/>
		</DialogControlsSection>
	);

	// --- Presets ----------------------------------------------------------------------
	const saved = [...s.customPresets].reverse();
	const doSave = (scope: 'common' | 'rare' | 'both') => {
		const nm = presetName.trim();
		if (!nm) return;
		if (scope === 'both') setS(saveMasterPreset(nm, tierLook(s, false), tierLook(s, true)));
		else setS(saveTierPreset(nm, scope, tierLook(s, scope === 'rare')));
		setPresetName('');
	};
	const applySaved = (p: Preset) => { update({ ...presetPatchTier(p, false), ...presetPatchTier(p, true) }); bump(); };
	const doExport = async () => {
		try {
			const res = await backend.exportPresets(JSON.stringify({ app: 'kitsune-trophy-toasts', version: 1, presets: s.customPresets }, null, 1));
			setIoMsg(res.ok ? t('presets.exported', { file: res.path || '' }) : t('presets.ioError', { e: res.error || '' }));
		} catch (e) { setIoMsg(t('presets.ioError', { e: String(e) })); }
	};
	const doImport = async () => {
		try {
			const path = await (window as any).SteamClient?.System?.OpenFileDialog?.({
				strTitle: t('presets.importTitle'),
				rgFilters: [{ strFileTypeName: 'JSON', rFilePatterns: ['*.json'] }],
			});
			if (!path || typeof path !== 'string') return;
			const res = await backend.importPresets({ path });
			if (!res.ok || !res.data) { setIoMsg(t('presets.ioError', { e: res.error || '' })); return; }
			const parsed = JSON.parse(res.data);
			const n = importCustomPresets(Array.isArray(parsed) ? parsed : parsed?.presets);
			setS(getSettings());
			setIoMsg(t('presets.imported', { n }));
		} catch (e) { setIoMsg(t('presets.ioError', { e: String(e) })); }
	};
	const presetsSection = (
		<DialogControlsSection>
			<div style={heading}>{t('presets.saveTitle')}</div>
			<div style={hint}>{t('presets.saveDesc')}</div>
			<TextField label={t('presets.name')} value={presetName} onChange={(e: any) => setPresetName(e?.target?.value ?? '')} />
			<div style={row}>
				<DialogButton style={{ flex: '1 1 30%', minWidth: 120, height: 36 }} disabled={!presetName.trim()} onClick={() => doSave('common')}>{t('presets.saveCommon')}</DialogButton>
				<DialogButton style={{ flex: '1 1 30%', minWidth: 120, height: 36 }} disabled={!presetName.trim()} onClick={() => doSave('rare')}>{t('presets.saveRare')}</DialogButton>
				<DialogButton style={{ flex: '1 1 30%', minWidth: 120, height: 36 }} disabled={!presetName.trim()} onClick={() => doSave('both')}>{t('presets.saveMaster')}</DialogButton>
			</div>

			<div style={heading}>{t('presets.savedTitle')}</div>
			{saved.length === 0 ? <div style={hint}>{t('presets.none')}</div> : saved.map((p) => (
				<div key={p.id} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, padding: '6px 0' }}>
					<div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
						<span style={{ width: 14, height: 14, borderRadius: 4, flex: '0 0 auto', background: presetSwatch(p) }} />
						<div style={{ minWidth: 0 }}>
							<div style={{ fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{p.name}</div>
							<div style={{ fontSize: 11, opacity: 0.6 }}>{presetScopeTag(p)}{presetSoundTag(p)}</div>
						</div>
					</div>
					<div style={{ display: 'flex', gap: 6, flex: '0 0 auto' }}>
						<DialogButton style={{ width: 96, minWidth: 96, height: 32 }} onClick={() => applySaved(p)}>{t('presets.apply')}</DialogButton>
						<DialogButton style={{ width: 96, minWidth: 96, height: 32 }} onClick={() => setS(deleteCustomPreset(p.id))}>{t('presets.delete')}</DialogButton>
					</div>
				</div>
			))}

			<div style={heading}>{t('presets.ioTitle')}</div>
			<div style={hint}>{ioMsg || t('presets.ioDesc')}</div>
			<div style={row}>
				<DialogButton style={{ flex: '1 1 40%', minWidth: 160, height: 36 }} disabled={!s.customPresets.length} onClick={() => { void doExport(); }}>{t('presets.export')}</DialogButton>
				<DialogButton style={{ flex: '1 1 40%', minWidth: 160, height: 36 }} onClick={() => { void doImport(); }}>{t('presets.import')}</DialogButton>
			</div>
		</DialogControlsSection>
	);

	// --- General ----------------------------------------------------------------------
	const generalSection = (
		<DialogControlsSection>
			<ToggleField label={t('app.enable')} description={t('app.enableDesc')} checked={s.enabled} onChange={(v: boolean) => update({ enabled: v })} />
			<ToggleField
				label={t('behavior.showCommon')} description={t('behavior.showCommonDesc')} disabled={off}
				checked={s.showForCommon} onChange={(v: boolean) => update({ showForCommon: v })}
			/>
			<SliderField
				label={t('behavior.rareThreshold')} description={t('behavior.rareThresholdDesc')} disabled={off}
				value={s.rareThreshold} min={1} max={50} step={1} showValue={true} valueSuffix=" %"
				onChange={(v: number) => update({ rareThreshold: v })}
			/>
			<DropdownItem
				label={t('appearance.position')} disabled={off} selectedOption={s.position}
				rgOptions={POSITIONS.map((p) => opt(p.id, t(`pos.${p.id}` as any)))}
				onChange={(o: SingleDropdownOption) => update({ position: o.data as string })}
			/>
			<DropdownItem
				label={t('appearance.layout')} disabled={off} selectedOption={s.layout}
				rgOptions={LAYOUTS.map((l) => opt(l.id, t(`layout.${l.id}` as any)))}
				onChange={(o: SingleDropdownOption) => { update({ layout: o.data as string }); bump(); }}
			/>
			<SliderField
				label={t('behavior.width')} disabled={off} value={s.width} min={300} max={720} step={20} showValue={true} valueSuffix=" px"
				onChange={(v: number) => update({ width: v })}
			/>
			<div style={heading}>{t('transp.title')}</div>
			<SliderField
				label={t('transp.bg')} description={t('transp.bgDesc')} disabled={off}
				value={s.bgOpacity} min={0} max={100} step={5} showValue={true} valueSuffix=" %"
				onChange={(v: number) => update({ bgOpacity: v })}
			/>
			<SliderField
				label={t('transp.card')} description={t('transp.cardDesc')} disabled={off}
				value={s.cardOpacity} min={20} max={100} step={5} showValue={true} valueSuffix=" %"
				onChange={(v: number) => update({ cardOpacity: v })}
			/>
			<div style={heading}>{t('lang.title')}</div>
			<DropdownItem
				label={t('lang.title')} selectedOption={langSetting}
				rgOptions={[
					opt('auto', t('lang.auto', { lang: LANGUAGE_NAMES[steamLang] })),
					opt('en', LANGUAGE_NAMES.en),
					opt('pt-BR', LANGUAGE_NAMES['pt-BR']),
				]}
				onChange={(o: SingleDropdownOption) => { setLang(o.data as LangSetting); void setLangSetting(o.data as LangSetting); }}
			/>
		</DialogControlsSection>
	);

	// --- Per game ----------------------------------------------------------------------
	const presetLabel = (p: Preset) => (p.scope && p.scope !== 'both' ? `${p.name} [${presetScopeTag(p)}]` : p.name);
	const tierOptions = (isRare: boolean, emptyLabel: string) => [
		opt('', emptyLabel),
		...presetsForTier(isRare).map((p) => opt(p.id, presetLabel(p))),
	];
	const presetNameById = (id?: string) => (id ? (allPresets().find((x) => x.id === id)?.name ?? id) : '—');
	const overrides = Object.entries(s.gamePresets || {});
	const gamesSection = (
		<DialogControlsSection>
			<div style={hint}>{t('studio.perGameDesc')}</div>
			<div style={heading}>{t('studio.defaultPreset')}</div>
			<div style={hint}>{t('studio.defaultPresetDesc')}</div>
			<DropdownItem
				label={t('studio.tierCommon')} selectedOption={s.defaultPreset?.common ?? ''}
				rgOptions={tierOptions(false, t('studio.useCustom'))}
				onChange={(o: SingleDropdownOption) => setS(setDefaultPreset('common', o.data as string))}
			/>
			<DropdownItem
				label={t('studio.tierRare')} selectedOption={s.defaultPreset?.rare ?? ''}
				rgOptions={tierOptions(true, t('studio.useCustom'))}
				onChange={(o: SingleDropdownOption) => setS(setDefaultPreset('rare', o.data as string))}
			/>
			<div style={heading}>{t('studio.thisGame')}</div>
			{game ? (
				<>
					<DropdownItem
						label={`${t('studio.tierCommon')} — ${game.name}`} selectedOption={s.gamePresets?.[String(game.appid)]?.common ?? ''}
						rgOptions={tierOptions(false, t('studio.useDefault'))}
						onChange={(o: SingleDropdownOption) => setS(setGamePreset(game.appid, 'common', o.data as string))}
					/>
					<DropdownItem
						label={`${t('studio.tierRare')} — ${game.name}`} selectedOption={s.gamePresets?.[String(game.appid)]?.rare ?? ''}
						rgOptions={tierOptions(true, t('studio.useDefault'))}
						onChange={(o: SingleDropdownOption) => setS(setGamePreset(game.appid, 'rare', o.data as string))}
					/>
				</>
			) : <div style={hint}>{t('studio.noGame')}</div>}
			{overrides.length > 0 ? <div style={heading}>{t('studio.overrides')}</div> : null}
			{overrides.map(([appid, g]) => (
				<div key={appid} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, padding: '6px 0' }}>
					<div style={{ minWidth: 0 }}>
						<div style={{ fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{appName(appid)}</div>
						<div style={{ fontSize: 12, opacity: 0.6 }}>
							{t('studio.tierCommon')}: {presetNameById(g.common)} · {t('studio.tierRare')}: {presetNameById(g.rare)}
						</div>
					</div>
					<DialogButton
						style={{ width: 110, minWidth: 110, height: 32 }}
						onClick={() => { setGamePreset(appid, 'common', ''); setS(setGamePreset(appid, 'rare', '')); }}
					>
						{t('studio.remove')}
					</DialogButton>
				</div>
			))}
		</DialogControlsSection>
	);

	// --- Advanced -----------------------------------------------------------------------
	const advancedSection = (
		<DialogControlsSection>
			<ToggleField label={t('advanced.debug')} description={t('advanced.debugDesc')} checked={s.debug} onChange={(v: boolean) => update({ debug: v })} />
			<UpdateCheckField lang={lang} />
		</DialogControlsSection>
	);

	const content =
		section === 'sounds' ? soundsSection :
		section === 'presets' ? presetsSection :
		section === 'general' ? generalSection :
		section === 'games' ? gamesSection :
		section === 'advanced' ? advancedSection :
		lookSection;

	return (
		<>
			{preview}
			<div style={{ padding: '0 0 8px 0' }}>
				<Dropdown
					rgOptions={SECTIONS.map((id) => opt(id, id === 'look' || id === 'sounds' ? `${t(`section.${id}` as any)} — ${tierName}` : t(`section.${id}` as any)))}
					selectedOption={section}
					onChange={(o: SingleDropdownOption) => setSection(o.data as Section)}
				/>
			</div>
			{content}
		</>
	);
};
