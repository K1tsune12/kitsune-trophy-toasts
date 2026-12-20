// The settings UI uses Steam's own controls, which Millennium finds inside the Steam
// client at runtime. A Steam update can move them out of reach (the ES module client
// of late 2026 changed how its modules load); an undefined component would make React
// throw and take the whole settings page down. Each control below uses Millennium's
// when it resolved and a plain HTML stand-in otherwise, so the page always renders.

// Named imports only: a namespace import (import * as) of @steambrew/client changes how
// the Millennium build wires `callable`, and every backend call then fails.
import {
	DialogButton as MDialogButton,
	DialogControlsSection as MDialogControlsSection,
	DropdownItem as MDropdownItem,
	Field as MField,
	IconsModule as MIconsModule,
	ModalRoot as MModalRoot,
	showModal as mShowModal,
	SliderField as MSliderField,
	TextField as MTextField,
	ToggleField as MToggleField,
} from '@steambrew/client';
import type { SingleDropdownOption } from '@steambrew/client';

export type { SingleDropdownOption };

const pick = (name: string): any => {
	try {
		switch (name) {
			case 'DialogButton': return MDialogButton;
			case 'DialogControlsSection': return MDialogControlsSection;
			case 'DropdownItem': return MDropdownItem;
			case 'Field': return MField;
			case 'IconsModule': return MIconsModule;
			case 'ModalRoot': return MModalRoot;
			case 'showModal': return mShowModal;
			case 'SliderField': return MSliderField;
			case 'TextField': return MTextField;
			case 'ToggleField': return MToggleField;
			default: return undefined;
		}
	} catch { return undefined; }
};

/** Names of the Millennium controls that did not resolve (diagnostics). */
export function missingControls(): string[] {
	return ['DialogButton', 'DialogControlsSection', 'DropdownItem', 'Field', 'ModalRoot', 'showModal', 'SliderField', 'TextField', 'ToggleField']
		.filter((n) => !pick(n));
}

const rowStyle = { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, padding: '8px 0', borderBottom: '1px solid rgba(255,255,255,0.08)' };
const labelStyle = { display: 'flex', flexDirection: 'column' as const, gap: 2, minWidth: 0 };
const descStyle = { fontSize: 12, opacity: 0.65 };
const inputStyle = { background: 'rgba(255,255,255,0.08)', color: 'inherit', border: '1px solid rgba(255,255,255,0.15)', borderRadius: 3, padding: '4px 6px' };

function Row(props: { label?: any; description?: any; children?: any; disabled?: boolean }) {
	return (
		<div style={{ ...rowStyle, opacity: props.disabled ? 0.5 : 1 }}>
			<div style={labelStyle}>
				{props.label ? <div>{props.label}</div> : null}
				{props.description ? <div style={descStyle}>{props.description}</div> : null}
			</div>
			<div style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>{props.children}</div>
		</div>
	);
}

export function DialogButton(props: any) {
	const Real = pick('DialogButton');
	if (Real) return <Real {...props} />;
	const { children, onClick, disabled, style } = props;
	return <button type="button" className="DialogButton" style={{ ...inputStyle, padding: '6px 12px', cursor: 'pointer', ...style }} disabled={disabled} onClick={onClick}>{children}</button>;
}

export function DialogControlsSection(props: any) {
	const Real = pick('DialogControlsSection');
	if (Real) return <Real {...props} />;
	return <div style={props.style}>{props.children}</div>;
}

export function Field(props: any) {
	const Real = pick('Field');
	if (Real) return <Real {...props} />;
	return <Row label={props.label} description={props.description} disabled={props.disabled}>{props.children}</Row>;
}

export function ToggleField(props: any) {
	const Real = pick('ToggleField');
	if (Real) return <Real {...props} />;
	return (
		<Row label={props.label} description={props.description} disabled={props.disabled}>
			<input type="checkbox" checked={!!props.checked} disabled={props.disabled} onChange={(e: any) => props.onChange?.(!!e.target.checked)} />
		</Row>
	);
}

export function SliderField(props: any) {
	const Real = pick('SliderField');
	if (Real) return <Real {...props} />;
	const { label, description, value, min, max, step, disabled, showValue, valueSuffix, onChange } = props;
	return (
		<Row label={label} description={description} disabled={disabled}>
			<input type="range" min={min} max={max} step={step || 1} value={value} disabled={disabled} style={{ width: 180 }}
				onChange={(e: any) => onChange?.(Number(e.target.value))} />
			{showValue ? <span style={{ minWidth: 48, textAlign: 'right' }}>{value}{valueSuffix || ''}</span> : null}
		</Row>
	);
}

export function DropdownItem(props: any) {
	const Real = pick('DropdownItem');
	if (Real) return <Real {...props} />;
	const opts: SingleDropdownOption[] = props.rgOptions || [];
	const idx = opts.findIndex((o) => o.data === props.selectedOption);
	return (
		<Row label={props.label} description={props.description} disabled={props.disabled}>
			<select value={idx < 0 ? '' : String(idx)} disabled={props.disabled} style={inputStyle}
				onChange={(e: any) => { const o = opts[Number(e.target.value)]; if (o) props.onChange?.(o); }}>
				{idx < 0 ? <option value="" /> : null}
				{opts.map((o, i) => <option key={i} value={String(i)}>{typeof o.label === 'string' ? o.label : String(o.data)}</option>)}
			</select>
		</Row>
	);
}

export function TextField(props: any) {
	const Real = pick('TextField');
	if (Real) return <Real {...props} />;
	return (
		<Row label={props.label} description={props.description} disabled={props.disabled}>
			<input type="text" value={props.value ?? ''} disabled={props.disabled} style={{ ...inputStyle, width: 220 }} onChange={props.onChange} />
		</Row>
	);
}

export function ModalRoot(props: any) {
	const Real = pick('ModalRoot');
	if (Real) return <Real {...props} />;
	return <div style={{ padding: 16, height: '100%', overflow: 'auto', boxSizing: 'border-box' }}>{props.children}</div>;
}

/** Millennium's showModal when it resolved; otherwise the editor opens over the page
 *  in a plain overlay (closed with Esc or the x), with the same Close() handle. */
export function showModal(node: any, win: Window, opts?: any): { Close: () => void } {
	const Real = pick('showModal');
	if (Real) return Real(node, win, opts);
	const doc = win.document;
	const host = doc.createElement('div');
	host.style.cssText = 'position:fixed;inset:24px;z-index:100000;background:#16181d;color:#fff;border-radius:6px;box-shadow:0 10px 40px rgba(0,0,0,.6);overflow:hidden;';
	const close = doc.createElement('button');
	close.textContent = '\u00d7';
	close.style.cssText = 'position:absolute;top:6px;right:10px;z-index:1;background:none;border:0;color:#fff;font-size:22px;cursor:pointer;';
	const mount = doc.createElement('div');
	mount.style.cssText = 'height:100%;';
	host.append(close, mount);
	doc.body.appendChild(host);
	const DOM = (window as any).SP_REACTDOM;
	let root: any = null;
	try {
		if (DOM?.createRoot) { root = DOM.createRoot(mount); root.render(node); }
		else DOM?.render?.(node, mount);
	} catch { /* leave the empty overlay closable */ }
	let done = false;
	const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') handle.Close(); };
	const handle = {
		Close: () => {
			if (done) return;
			done = true;
			doc.removeEventListener('keydown', onKey);
			try { if (root) root.unmount(); else DOM?.unmountComponentAtNode?.(mount); } catch { /* ignore */ }
			host.remove();
			try { opts?.fnOnClose?.(); } catch { /* ignore */ }
		},
	};
	close.onclick = () => handle.Close();
	doc.addEventListener('keydown', onKey);
	return handle;
}

/** The plugin's sidebar icon: Steam's settings gear, or a small gear of our own. */
export function SettingsIcon() {
	const Icons = pick('IconsModule');
	const Real = Icons?.Settings;
	if (Real) return <Real />;
	return (
		<svg viewBox="0 0 24 24" width="1em" height="1em" fill="currentColor" aria-hidden="true">
			<path d="M19.4 13a7.5 7.5 0 0 0 0-2l2.1-1.6-2-3.5-2.5 1a7.4 7.4 0 0 0-1.7-1L15 3h-4l-.4 2.9a7.4 7.4 0 0 0-1.7 1l-2.5-1-2 3.5L6.6 11a7.5 7.5 0 0 0 0 2l-2.2 1.6 2 3.5 2.5-1a7.4 7.4 0 0 0 1.7 1L11 21h4l.4-2.9a7.4 7.4 0 0 0 1.7-1l2.5 1 2-3.5zM13 15.5a3.5 3.5 0 1 1 0-7 3.5 3.5 0 0 1 0 7z" />
		</svg>
	);
}
