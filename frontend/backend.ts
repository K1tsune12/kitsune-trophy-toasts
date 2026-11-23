// Typed wrappers around the Lua backend (backend/main.lua). Every call takes one
// JSON string and returns one JSON string — that is the shape Millennium's IPC
// handles most reliably.

import { callable } from '@steambrew/client';

type Raw = (args: { payload: string }) => Promise<string>;

function rpc<T>(name: string): (payload?: unknown) => Promise<T> {
	const fn = callable<[{ payload: string }], string>(name) as unknown as Raw;
	return async (payload: unknown = {}) => JSON.parse(await fn({ payload: JSON.stringify(payload) })) as T;
}

interface Ok { ok: boolean; error?: string }

const loadSettingsRaw = callable<[], string>('LoadSettings');
const saveSettingsRaw = callable<[{ payload: string }], string>('SaveSettings') as unknown as Raw;
const exportPresetsRaw = callable<[{ payload: string }], string>('ExportPresets') as unknown as Raw;
const debugLogRaw = callable<[{ payload: string }], string>('DebugLog') as unknown as Raw;

export const backend = {
	/** The settings JSON text exactly as saved ("{}" when nothing is saved yet). */
	loadSettings: (): Promise<string> => loadSettingsRaw(),
	saveSettings: async (text: string): Promise<Ok> => JSON.parse(await saveSettingsRaw({ payload: text })) as Ok,
	readAsset: rpc<Ok & { data?: string }>('ReadAsset') as (p: { kind: 'sound' | 'font'; name: string }) => Promise<Ok & { data?: string }>,
	readSoundFile: rpc<Ok & { ext?: string; data?: string }>('ReadSoundFile') as (p: { path: string }) => Promise<Ok & { ext?: string; data?: string }>,
	cacheGet: rpc<Ok & { data?: string }>('CacheGet') as (p: { ns: 'rarity' | 'icons'; key: string }) => Promise<Ok & { data?: string }>,
	cachePut: rpc<Ok>('CachePut') as (p: { ns: 'rarity' | 'icons'; key: string; data: string }) => Promise<Ok>,
	cacheMissing: rpc<{ missing: string[] }>('CacheMissing') as (p: { ns: 'rarity' | 'icons'; keys: string[] }) => Promise<{ missing: string[] }>,
	fetchRarity: rpc<Ok & { data?: string }>('FetchRarity') as (p: { appid: number }) => Promise<Ok & { data?: string }>,
	exportPresets: async (text: string): Promise<Ok & { path?: string }> => JSON.parse(await exportPresetsRaw({ payload: text })) as Ok & { path?: string },
	importPresets: rpc<Ok & { data?: string }>('ImportPresets') as (p: { path: string }) => Promise<Ok & { data?: string }>,
	log: (msg: string): void => { debugLogRaw({ payload: msg }).catch(() => {}); },
};
