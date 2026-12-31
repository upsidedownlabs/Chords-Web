// The built-in filters: the 0.1 Hz high-pass, the EXG presets (ECG, EOG, EEG,
// EMG) and the 50/60 Hz notch. They're designed by the same Butterworth code
// as the custom filters (butterSOS, matching scipy.signal.butter) and run on
// the same SosFilter. Mode 0 is bypass; a filter is only used when its whole
// band sits strictly below Nyquist.
//
// Reference: https://docs.scipy.org/doc/scipy/reference/generated/scipy.signal.butter.html
import { SosFilter, butterSOS, type Section } from "@/lib/butterworth";

const exgCutoffs = [0, 30, 10, 45, 70]; // ECG, EOG, EEG low-pass; EMG high-pass
const notchCenters = [0, 50, 60];
const NOTCH_WIDTH = 4; // Hz
const HIGH_PASS_HZ = 0.1;
type FilterKind = "highpass" | "exg" | "notch";

export function isFilterAvailable(kind: FilterKind, type: number, rate: number): boolean {
    if (type === 0) return true;
    if (!Number.isFinite(rate) || !Number.isInteger(type)) return false;
    switch (kind) {
        case "highpass": return type === 1 && rate > 2 * HIGH_PASS_HZ;
        case "exg": return rate > 2 * exgCutoffs[type];
        case "notch": return rate > 2 * (notchCenters[type] + NOTCH_WIDTH / 2);
        default: return false;
    }
}

// At the original rates, use the coefficients as filter_gen.py printed them
// (8 decimal places), so the output matches what Chords always produced. At
// other rates keep full precision, which matters near DC.
function legacyRounding(sos: Section[], rate: number): Section[] {
    if (rate !== 250 && rate !== 500 && rate !== 1000) return sos;
    return sos.map((row) => row.map((c) => +c.toFixed(8)) as Section);
}

/** 0.1 Hz order-2 Butterworth high-pass that keeps tracking the baseline while bypassed. */
export class HighPassFilter {
    private filter: SosFilter | null = null;
    private currentSamplingRate = 0;

    setSamplingRate(rate: number): void {
        if (this.currentSamplingRate === rate) return;
        this.currentSamplingRate = rate;
        // Never rounded: rounding these near-DC coefficients leaked DC at 250 Hz.
        this.filter = isFilterAvailable("highpass", 1, rate)
            ? new SosFilter(butterSOS(2, HIGH_PASS_HZ, "highpass", rate))
            : null;
    }

    process(input: number, type: number): number {
        if (!Number.isFinite(input)) return 0;
        if (!this.filter) return input;
        // Runs during bypass too, so switching it on doesn't start with a DC step.
        const output = this.filter.process(input);
        return type === 1 ? output : input;
    }
}

/** EXG presets: order-2 Butterworth, scaled from ADC counts to ±1. */
export class EXGFilter {
    private mode = 0;
    private rate = 0;
    private yScale = 1;
    private filter: SosFilter | null = null;

    setbits(bits: string, currentSamplingRate: number): void {
        if (currentSamplingRate !== this.rate) {
            this.rate = currentSamplingRate;
            this.mode = 0;
            this.filter = null;
        }
        const resolution = parseInt(bits, 10);
        this.yScale = resolution > 0 ? 2 / 2 ** resolution : 1;
    }

    process(input: number, type: number): number {
        if (!Number.isFinite(input)) return 0;
        if (type !== this.mode) {
            // A new mode starts from rest: no delay state from another design.
            this.mode = type;
            this.filter = type && isFilterAvailable("exg", type, this.rate)
                ? new SosFilter(legacyRounding(butterSOS(2, exgCutoffs[type], type === 4 ? "highpass" : "lowpass", this.rate), this.rate))
                : null;
        }
        return (this.filter ? this.filter.process(input) : input) * this.yScale;
    }
}

// The notch is an order-2 Butterworth band-stop, NOTCH_WIDTH wide. Its band
// edges normally sit at centre ± 2 Hz. Near Nyquist (e.g. 60 Hz at 125 SPS)
// warping moves the zero off the mains frequency and rejection there falls
// short of 60 dB; then the zero is pinned on mains instead, keeping the same
// prewarped bandwidth. Either way, pick the digital edges whose prewarped
// geometric centre and width give that analog band-stop, for butterSOS.
function notchEdges(rate: number, center: number): [number, number] {
    const warp = (hz: number) => Math.tan(Math.PI * hz / rate);
    const unwarp = (w: number) => (Math.atan(w) * rate) / Math.PI;
    const low = warp(center - NOTCH_WIDTH / 2);
    const high = warp(center + NOTCH_WIDTH / 2);
    const mains = warp(center);
    const detuning = (mains * mains - low * high) / (mains * (high - low));
    if (detuning * detuning <= 0.001) return [center - NOTCH_WIDTH / 2, center + NOTCH_WIDTH / 2];
    // Pinned: centre² = mains², width = (1 + mains²)·warp(4). (Unpinned, the same
    // formula with low·high for mains² equals high - low, i.e. edges at ± 2 Hz.)
    const width = (1 + mains * mains) * warp(NOTCH_WIDTH);
    const root = Math.sqrt(width * width + 4 * mains * mains);
    return [unwarp((root - width) / 2), unwarp((root + width) / 2)];
}

/** 50/60 Hz mains notch. */
export class Notch {
    private mode = 0;
    private rate = 0;
    private filter: SosFilter | null = null;

    setbits(currentSamplingRate: number): void {
        if (currentSamplingRate !== this.rate) {
            this.rate = currentSamplingRate;
            this.mode = 0;
            this.filter = null;
        }
    }

    process(input: number, type: number): number {
        if (!Number.isFinite(input)) return 0;
        if (type !== this.mode) {
            this.mode = type;
            this.filter = type && isFilterAvailable("notch", type, this.rate)
                ? new SosFilter(legacyRounding(butterSOS(2, notchEdges(this.rate, notchCenters[type]), "bandstop", this.rate), this.rate))
                : null;
        }
        return this.filter ? this.filter.process(input) : input;
    }
}
