// TypeScript filter classes for Chords
// Made with <3 at Upside Down labs
// Author: Aman Maheshwari
//
// Reference:
// https://docs.scipy.org/doc/scipy/reference/generated/scipy.signal.butter.html
// https://courses.ideate.cmu.edu/16-223/f2020/Arduino/FilterDemos/filter_gen.py
//
// Only full bands strictly below Nyquist can be used. Mode 0 is bypass.
const exgCutoffs = [0, 30, 10, 45, 70]; // ECG, EOG, EEG, EMG
const notchCenters = [0, 50, 60];
type FilterKind = 'highpass' | 'exg' | 'notch';

export function isFilterAvailable(kind: FilterKind, type: number, rate: number): boolean {
    if (type === 0) return true;
    if (!Number.isFinite(rate) || !Number.isInteger(type)) return false;
    switch (kind) {
        case 'highpass': return type === 1 && rate > 0.2;
        case 'exg': return rate > 2 * exgCutoffs[type];
        case 'notch': return rate > 2 * (notchCenters[type] + 2);
        default: return false;
    }
}

// Match the original generated sections (eight decimal places) only at the
// original rates. At other rates retain full precision, especially near DC.
function legacy(rate: number) {
    return rate === 250 || rate === 500 || rate === 1000;
}

class Biquad {
    private z1 = 0;
    private z2 = 0;

    constructor(private a1: number, private a2: number, private b0: number, private b1: number, rate: number) {
        if (legacy(rate)) {
            this.a1 = +a1.toFixed(8);
            this.a2 = +a2.toFixed(8);
            this.b0 = +b0.toFixed(8);
            this.b1 = +b1.toFixed(8);
        }
    }

    process(input: number): number {
        const x = input - this.a1 * this.z1 - this.a2 * this.z2;
        const output = this.b0 * x + this.b1 * this.z1 + this.b0 * this.z2;
        if (!Number.isFinite(output)) {
            this.z1 = this.z2 = 0;
            return input;
        }
        this.z2 = this.z1;
        this.z1 = x;
        return output;
    }
}

export class HighPassFilter {
    private z1 = 0;
    private z2 = 0;
    private a1 = 0;
    private a2 = 0;
    private gain = 0;
    private currentSamplingRate = 0;

    setSamplingRate(rate: number): void {
        if (this.currentSamplingRate === rate) return;
        this.currentSamplingRate = rate;
        this.z1 = this.z2 = 0;
        if (!isFilterAvailable('highpass', 1, rate)) return;
        // Prewarp the 0.1 Hz Butterworth cutoff. Rounded coefficients leaked
        // DC at 250 Hz; keep the exact numerator ratio 1 : -2 : 1.
        const k = Math.tan(Math.PI * 0.1 / rate);
        this.gain = 1 / (1 + Math.SQRT2 * k + k * k);
        this.a1 = 2 * (k * k - 1) * this.gain;
        this.a2 = (1 - Math.SQRT2 * k + k * k) * this.gain;
    }

    process(input: number, type: number): number {
        if (!Number.isFinite(input)) return 0;
        if (!isFilterAvailable('highpass', 1, this.currentSamplingRate)) return input;
        // Keep tracking the baseline during bypass.
        const x = input - this.a1 * this.z1 - this.a2 * this.z2;
        const output = this.gain * (x - 2 * this.z1 + this.z2);
        if (!Number.isFinite(output)) {
            this.z1 = this.z2 = 0;
            return input;
        }
        this.z2 = this.z1;
        this.z1 = x;
        return type === 1 ? output : input;
    }
}

export class EXGFilter {
    private mode = 0;
    private rate = 0;
    private yScale = 1;
    private section?: Biquad;

    setbits(bits: string, currentSamplingRate: number): void {
        if (currentSamplingRate !== this.rate) {
            this.rate = currentSamplingRate;
            this.mode = 0;
            this.section = undefined;
        }
        const resolution = parseInt(bits, 10);
        this.yScale = resolution > 0 ? 2 / 2 ** resolution : 1;
    }

    process(input: number, type: number): number {
        if (!Number.isFinite(input)) return 0;
        if (type !== this.mode) {
            this.mode = type;
            this.section = undefined;
            if (type && isFilterAvailable('exg', type, this.rate)) {
                const k = Math.tan(Math.PI * exgCutoffs[type] / this.rate);
                const gain = 1 / (1 + Math.SQRT2 * k + k * k);
                const highPass = type === 4;
                const b0 = highPass ? gain : k * k * gain;
                this.section = new Biquad(2 * (k * k - 1) * gain,
                    (1 - Math.SQRT2 * k + k * k) * gain, b0, highPass ? -2 * b0 : 2 * b0, this.rate);
            }
        }
        return (this.section?.process(input) ?? input) * this.yScale;
    }
}

// Second-order Butterworth prototype transformed to a 4 Hz bandstop.
function notchSections(rate: number, center: number): Biquad[] {
    const warp = (hz: number) => Math.tan(Math.PI * hz / rate);
    const low = warp(center - 2);
    const high = warp(center + 2);
    const mains = warp(center);
    // Prewarp both edges unless that would miss 60 dB rejection at mains
    // (e.g. 60 Hz at 125 SPS). Then pin the zero, retaining 4 Hz bandwidth.
    const detuning = (mains * mains - low * high) / (mains * (high - low));
    const k2 = detuning * detuning > 0.001 ? mains * mains : low * high;
    const bandwidth = warp(4);
    const width = (1 + k2) * bandwidth;
    const gain = 1 / (1 + Math.SQRT2 * bandwidth + bandwidth * bandwidth);
    const zero = 2 * (k2 - 1) / (1 + k2);

    // Solve s² + (1-i) width/sqrt(2) s + k² = 0, then map each pole
    // via z = (1+s)/(1-s) and pair it with its conjugate.
    const b = width / (2 * Math.SQRT2);
    const im = Math.sqrt((Math.hypot(k2, 2 * b * b) + k2) / 2);
    const re = b * b / im;
    return [-1, 1].map(sign => {
        const real = -b + sign * re;
        const imaginary = b - sign * im;
        const norm = real * real + imaginary * imaginary;
        const denom = 1 - 2 * real + norm;
        const b0 = sign === -1 ? gain : 1;
        return new Biquad(2 * (norm - 1) / denom, (1 + 2 * real + norm) / denom, b0, b0 * zero, rate);
    });
}

export class Notch {
    private mode = 0;
    private rate = 0;
    private sections: Biquad[] = [];

    setbits(currentSamplingRate: number): void {
        if (currentSamplingRate !== this.rate) {
            this.rate = currentSamplingRate;
            this.mode = 0;
            this.sections = [];
        }
    }

    process(input: number, type: number): number {
        if (!Number.isFinite(input)) return 0;
        if (type !== this.mode) {
            this.mode = type;
            this.sections = type && isFilterAvailable('notch', type, this.rate)
                ? notchSections(this.rate, notchCenters[type]) : [];
        }
        for (const section of this.sections) input = section.process(input);
        return input;
    }
}
