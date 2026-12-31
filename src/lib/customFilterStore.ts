// The filter generator page's last design and sampling rate, kept between
// visits (same browser). The visualizer's custom filters are separate.
import { DEFAULT_SPEC, parseSpec, type FilterSpec } from './butterworth';

const SPEC_KEY = 'chords:customFilter';
const RATE_KEY = 'chords:filterGeneratorRate';
export const DEFAULT_GENERATOR_RATE = 500;

function read(key: string): string | null {
    try {
        return typeof window === 'undefined' ? null : window.localStorage.getItem(key);
    } catch {
        return null; // storage blocked
    }
}

function write(key: string, value: string) {
    try {
        window.localStorage.setItem(key, value);
    } catch {
        // storage blocked or full: the design still applies until reload
    }
}

export function loadCustomSpec(): FilterSpec {
    try {
        return parseSpec(JSON.parse(read(SPEC_KEY) ?? 'null')) ?? DEFAULT_SPEC;
    } catch {
        return DEFAULT_SPEC;
    }
}

export function saveCustomSpec(spec: FilterSpec) {
    write(SPEC_KEY, JSON.stringify(spec));
}

/** Calls back when another tab saves a new design. */
export function onCustomSpecChange(callback: (spec: FilterSpec) => void): () => void {
    const listener = (event: StorageEvent) => {
        if (event.key === SPEC_KEY) callback(loadCustomSpec());
    };
    window.addEventListener('storage', listener);
    return () => window.removeEventListener('storage', listener);
}

export function loadGeneratorRate(): number {
    const rate = Number(read(RATE_KEY));
    return rate > 0 ? rate : DEFAULT_GENERATOR_RATE;
}

export function saveGeneratorRate(rate: number) {
    if (rate > 0) write(RATE_KEY, String(rate));
}
