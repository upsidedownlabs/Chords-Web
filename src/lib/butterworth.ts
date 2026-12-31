// Butterworth IIR design in second-order sections, for the filter generator
// page and the live "Custom" filter.
//
// A port of scipy.signal.butter(N, Wn, btype, analog=False, output='sos', fs=fs),
// the call filter_gen.py makes, step for step: analog prototype, frequency
// transform, bilinear transform, then zpk2sos with "nearest" pairing. Keep the
// order of operations and the pairing rules identical, or coefficients drift
// away from scipy's.
//
// Reference:
// https://docs.scipy.org/doc/scipy/reference/generated/scipy.signal.butter.html
// https://courses.ideate.cmu.edu/16-223/f2020/Arduino/FilterDemos/filter_gen.py

export type FilterType = 'lowpass' | 'highpass' | 'bandpass' | 'bandstop';
/** One section: [b0, b1, b2, a0, a1, a2], with a0 = 1. */
export type Section = [number, number, number, number, number, number];

/** A filter as the user describes it. Band types use freq as the centre and width as the bandwidth. */
export interface FilterSpec {
    type: FilterType;
    order: number;
    freq: number;
    width: number;
}

export const FILTER_TYPES: FilterType[] = ['lowpass', 'highpass', 'bandpass', 'bandstop'];
export const FILTER_TYPE_LABEL: Record<FilterType, string> = {
    lowpass: 'Low-pass',
    highpass: 'High-pass',
    bandpass: 'Band-pass',
    bandstop: 'Band-stop',
};
export const MAX_ORDER = 20;
export const DEFAULT_SPEC: FilterSpec = { type: 'lowpass', order: 4, freq: 30, width: 10 };

export const isBand = (type: FilterType) => type === 'bandpass' || type === 'bandstop';

// ---------------------------------------------------------------- complex math

interface Complex { re: number; im: number }
const C = (re: number, im = 0): Complex => ({ re, im });
const add = (a: Complex, b: Complex) => C(a.re + b.re, a.im + b.im);
const sub = (a: Complex, b: Complex) => C(a.re - b.re, a.im - b.im);
const mul = (a: Complex, b: Complex) => C(a.re * b.re - a.im * b.im, a.re * b.im + a.im * b.re);
const div = (a: Complex, b: Complex) => {
    const d = b.re * b.re + b.im * b.im;
    return C((a.re * b.re + a.im * b.im) / d, (a.im * b.re - a.re * b.im) / d);
};
const scale = (a: Complex, s: number) => C(a.re * s, a.im * s);
const neg = (a: Complex) => C(-a.re, -a.im);
const conj = (a: Complex) => C(a.re, -a.im);
const abs = (a: Complex) => Math.hypot(a.re, a.im);
// numpy's isreal: exactly zero imaginary part.
const isReal = (a: Complex) => a.im === 0;
function sqrt(a: Complex): Complex {
    const r = abs(a);
    const re = Math.sqrt((r + a.re) / 2);
    const im = Math.sqrt((r - a.re) / 2);
    return C(re, a.im < 0 ? -im : im);
}
const prod = (values: Complex[]) => values.reduce(mul, C(1));

// ------------------------------------------------------------ analog designs

interface Zpk { z: Complex[]; p: Complex[]; k: number }

function buttap(order: number): Zpk {
    const p: Complex[] = [];
    for (let i = 0; i < order; i++) {
        const theta = Math.PI * (-order + 1 + 2 * i) / (2 * order);
        p.push(C(-Math.cos(theta), -Math.sin(theta)));
    }
    return { z: [], p, k: 1 };
}

function relativeDegree({ z, p }: Zpk) {
    const degree = p.length - z.length;
    if (degree < 0) throw new Error('Improper transfer function.');
    return degree;
}

// Map each root r to r ± sqrt(r² - wo²): all "+" roots first, then all "-".
function splitRoots(roots: Complex[], wo: number) {
    const wo2 = C(wo * wo);
    const offsets = roots.map(r => sqrt(sub(mul(r, r), wo2)));
    return [...roots.map((r, i) => add(r, offsets[i])), ...roots.map((r, i) => sub(r, offsets[i]))];
}

function lp2lp(f: Zpk, wo: number): Zpk {
    const degree = relativeDegree(f);
    return { z: f.z.map(v => scale(v, wo)), p: f.p.map(v => scale(v, wo)), k: f.k * wo ** degree };
}

function lp2hp(f: Zpk, wo: number): Zpk {
    const degree = relativeDegree(f);
    const z = f.z.map(v => div(C(wo), v));
    const p = f.p.map(v => div(C(wo), v));
    for (let i = 0; i < degree; i++) z.push(C(0));
    return { z, p, k: f.k * div(prod(f.z.map(neg)), prod(f.p.map(neg))).re };
}

function lp2bp(f: Zpk, wo: number, bw: number): Zpk {
    const degree = relativeDegree(f);
    const z = splitRoots(f.z.map(v => scale(v, bw / 2)), wo);
    const p = splitRoots(f.p.map(v => scale(v, bw / 2)), wo);
    for (let i = 0; i < degree; i++) z.push(C(0));
    return { z, p, k: f.k * bw ** degree };
}

function lp2bs(f: Zpk, wo: number, bw: number): Zpk {
    const degree = relativeDegree(f);
    const z = splitRoots(f.z.map(v => div(C(bw / 2), v)), wo);
    const p = splitRoots(f.p.map(v => div(C(bw / 2), v)), wo);
    for (let i = 0; i < degree; i++) z.push(C(0, wo));
    for (let i = 0; i < degree; i++) z.push(C(0, -wo));
    return { z, p, k: f.k * div(prod(f.z.map(neg)), prod(f.p.map(neg))).re };
}

function bilinear(f: Zpk, fs: number): Zpk {
    const degree = relativeDegree(f);
    const fs2 = C(2 * fs);
    const map = (v: Complex) => div(add(fs2, v), sub(fs2, v));
    const z = f.z.map(map);
    for (let i = 0; i < degree; i++) z.push(C(-1));
    const k = f.k * div(prod(f.z.map(v => sub(fs2, v))), prod(f.p.map(v => sub(fs2, v)))).re;
    return { z, p: f.p.map(map), k };
}

// ------------------------------------------------------------- zpk2sos

// scipy's _cplxreal: split into conjugate pairs (positive imaginary half) and reals.
function cplxreal(input: Complex[], tol = 100 * Number.EPSILON) {
    if (!input.length) return { zc: [] as Complex[], zr: [] as number[] };
    const z = input.slice().sort((a, b) => a.re !== b.re ? a.re - b.re : Math.abs(a.im) - Math.abs(b.im));
    const isRealish = (v: Complex) => Math.abs(v.im) <= tol * abs(v);
    const zr = z.filter(isRealish).map(v => v.re);
    if (zr.length === z.length) return { zc: [], zr };

    const complex = z.filter(v => !isRealish(v));
    const zp = complex.filter(v => v.im > 0);
    const zn = complex.filter(v => v.im < 0);
    if (zp.length !== zn.length) throw new Error('Array contains complex value with no matching conjugate.');

    // Within runs of equal real part, order by |imag| so conjugates line up.
    const n = zp.length;
    const same = [0];
    for (let i = 0; i < n - 1; i++) same.push(Math.abs(zp[i + 1].re - zp[i].re) <= tol * abs(zp[i]) ? 1 : 0);
    same.push(0);
    const starts: number[] = [];
    const stops: number[] = [];
    for (let i = 1; i < same.length; i++) {
        if (same[i] - same[i - 1] > 0) starts.push(i - 1);
        if (same[i] - same[i - 1] < 0) stops.push(i - 1);
    }
    const byImag = (a: Complex, b: Complex) => Math.abs(a.im) - Math.abs(b.im);
    starts.forEach((start, r) => {
        const stop = stops[r] + 1;
        zp.splice(start, stop - start, ...zp.slice(start, stop).sort(byImag));
        zn.splice(start, stop - start, ...zn.slice(start, stop).sort(byImag));
    });
    for (let i = 0; i < n; i++) {
        if (Math.hypot(zp[i].re - zn[i].re, zp[i].im + zn[i].im) > tol * abs(zp[i])) {
            throw new Error('Array contains complex value with no matching conjugate.');
        }
    }
    return { zc: zp.map((v, i) => C((v.re + zn[i].re) / 2, (v.im - zn[i].im) / 2)), zr };
}

function nearest(values: Complex[], to: Complex, which: 'any' | 'real' | 'complex') {
    const order = values.map((_, i) => i).sort((a, b) => abs(sub(values[a], to)) - abs(sub(values[b], to)));
    const index = which === 'any' ? order[0] : order.find(i => isReal(values[i]) === (which === 'real'));
    if (index === undefined) throw new Error('No matching root found.');
    return index;
}

function poly(roots: Complex[]) {
    let coeffs = [C(1)];
    for (const r of roots) {
        const next = Array.from({ length: coeffs.length + 1 }, () => C(0));
        coeffs.forEach((c, i) => {
            next[i] = add(next[i], c);
            next[i + 1] = add(next[i + 1], mul(c, neg(r)));
        });
        coeffs = next;
    }
    return coeffs.map(c => c.re);
}

function section(z: Complex[], p: Complex[]): Section {
    const b = poly(z);
    const a = poly(p);
    const sos: Section = [0, 0, 0, 0, 0, 0];
    b.forEach((v, i) => { sos[3 - b.length + i] = v; });
    a.forEach((v, i) => { sos[6 - a.length + i] = v; });
    return sos;
}

// Index of the pole closest to the unit circle.
function worst(p: Complex[]) {
    let best = 0;
    p.forEach((v, i) => { if (Math.abs(1 - abs(v)) < Math.abs(1 - abs(p[best]))) best = i; });
    return best;
}

function zpk2sos({ z: zIn, p: pIn, k }: Zpk): Section[] {
    if (!zIn.length && !pIn.length) return [[k, 0, 0, 1, 0, 0]];
    let z = zIn.slice();
    let p = pIn.slice();
    while (p.length < z.length) p.push(C(0));
    while (z.length < p.length) z.push(C(0));
    const count = Math.floor((p.length + 1) / 2);
    if (p.length % 2) { p.push(C(0)); z.push(C(0)); }

    const zs = cplxreal(z);
    const ps = cplxreal(p);
    z = [...zs.zc, ...zs.zr.map(r => C(r))];
    p = [...ps.zc, ...ps.zr.map(r => C(r))];
    const take = (values: Complex[], index: number) => values.splice(index, 1)[0];

    const sos: Section[] = Array.from({ length: count }, () => [0, 0, 0, 0, 0, 0]);
    for (let si = count - 1; si >= 0; si--) {
        const p1 = take(p, worst(p));
        const realP = p.filter(isReal).length;
        const realZ = z.filter(isReal).length;
        if (isReal(p1) && realP === 0) {
            sos[si] = section([take(z, nearest(z, p1, 'real')), C(0)], [p1, C(0)]);
        } else if (p.length + 1 === z.length && !isReal(p1) && realP === 1 && realZ === 1) {
            const z1 = take(z, nearest(z, p1, 'complex'));
            sos[si] = section([z1, conj(z1)], [p1, conj(p1)]);
        } else {
            let p2: Complex;
            if (isReal(p1)) {
                const reals = p.map((v, i) => i).filter(i => isReal(p[i]));
                p2 = take(p, reals[worst(reals.map(i => p[i]))]);
            } else {
                p2 = conj(p1);
            }
            if (!z.length) {
                sos[si] = section([], [p1, p2]);
            } else {
                const z1 = take(z, nearest(z, p1, 'any'));
                if (!isReal(z1)) sos[si] = section([z1, conj(z1)], [p1, p2]);
                else if (z.length) sos[si] = section([z1, take(z, nearest(z, p1, 'real'))], [p1, p2]);
                else sos[si] = section([z1], [p1, p2]);
            }
        }
    }
    for (let i = 0; i < 3; i++) sos[0][i] *= k;
    return sos;
}

// ------------------------------------------------------------------ design

/** scipy.signal.butter(order, cutoff, type, output='sos', fs=rate); cutoff in Hz. */
export function butterSOS(order: number, cutoff: number | [number, number], type: FilterType, rate: number): Section[] {
    // Prewarp at fs = 2 (cutoffs normalised to Nyquist), as scipy does.
    const warped = (Array.isArray(cutoff) ? cutoff : [cutoff]).map(hz => 4 * Math.tan(Math.PI * hz / rate));
    let f = buttap(order);
    if (type === 'lowpass') f = lp2lp(f, warped[0]);
    else if (type === 'highpass') f = lp2hp(f, warped[0]);
    else {
        const bw = warped[1] - warped[0];
        const wo = Math.sqrt(warped[0] * warped[1]);
        f = type === 'bandpass' ? lp2bp(f, wo, bw) : lp2bs(f, wo, bw);
    }
    return zpk2sos(bilinear(f, 2));
}

/** The cutoff(s) in Hz: one for low/high-pass, [low, high] band edges otherwise. */
export function cutoffs(spec: FilterSpec): number | [number, number] {
    return isBand(spec.type) ? [spec.freq - spec.width / 2, spec.freq + spec.width / 2] : spec.freq;
}

/** Why this spec can't be designed at this rate, or null when it can. */
export function designProblem(spec: FilterSpec, rate: number): string | null {
    if (!Number.isFinite(rate) || rate <= 0) return 'Sampling rate must be above 0 Hz.';
    if (!Number.isInteger(spec.order) || spec.order < 1 || spec.order > MAX_ORDER) {
        return `Order must be a whole number from 1 to ${MAX_ORDER}.`;
    }
    const nyquist = rate / 2;
    if (isBand(spec.type)) {
        if (!(spec.width > 0)) return 'Bandwidth must be above 0 Hz.';
        const [low, high] = cutoffs(spec) as [number, number];
        if (!(low > 0 && high < nyquist)) {
            return `The band (${+low.toFixed(4)}–${+high.toFixed(4)} Hz) must lie between 0 Hz and the Nyquist frequency, ${nyquist} Hz.`;
        }
    } else if (!(spec.freq > 0 && spec.freq < nyquist)) {
        return `Frequency must be between 0 Hz and the Nyquist frequency, ${nyquist} Hz.`;
    }
    return null;
}

/** Sections for a valid spec, or null. */
export function designSOS(spec: FilterSpec, rate: number): Section[] | null {
    if (designProblem(spec, rate)) return null;
    const sos = butterSOS(spec.order, cutoffs(spec), spec.type, rate);
    return sos.every(row => row.every(Number.isFinite)) ? sos : null;
}

/** A short human label, e.g. "Low-pass 30 Hz, order 4". */
export function describe(spec: FilterSpec): string {
    const where = isBand(spec.type) ? `${spec.freq} ± ${spec.width / 2} Hz` : `${spec.freq} Hz`;
    return `${FILTER_TYPE_LABEL[spec.type]} ${where}, order ${spec.order}`;
}

/** Read an unknown value (storage, URL) as a spec, or null. */
export function parseSpec(value: unknown): FilterSpec | null {
    if (!value || typeof value !== 'object') return null;
    const v = value as Record<string, unknown>;
    const type = FILTER_TYPES.find(t => t === v.type);
    // Number(null), Number("") and Number(false) are 0, which would pass as a value:
    // only real numbers and non-blank numeric strings count.
    const num = (x: unknown) => typeof x === 'number' ? x : typeof x === 'string' && x.trim() !== '' ? Number(x) : NaN;
    const [order, freq, width] = [v.order, v.freq, v.width].map(num);
    if (!type || ![order, freq, width].every(Number.isFinite)) return null;
    return { type, order, freq, width };
}

// ------------------------------------------------------------- live filter

/** Runs a cascade of sections on one channel, in the same form as the generated code. */
export class SosFilter {
    private state: Float64Array;

    constructor(private sos: Section[]) {
        this.state = new Float64Array(sos.length * 2);
    }

    reset(): void {
        this.state.fill(0);
    }

    process(input: number): number {
        if (!Number.isFinite(input)) return 0;
        let output = input;
        const s = this.state;
        for (let i = 0; i < this.sos.length; i++) {
            const [b0, b1, b2, , a1, a2] = this.sos[i];
            const z1 = s[2 * i];
            const z2 = s[2 * i + 1];
            const x = output - a1 * z1 - a2 * z2;
            output = b0 * x + b1 * z1 + b2 * z2;
            s[2 * i + 1] = z1;
            s[2 * i] = x;
        }
        if (!Number.isFinite(output)) {
            this.reset();
            return input;
        }
        return output;
    }
}

/** Gain in dB at `points` frequencies from 0 Hz to Nyquist. */
export function frequencyResponse(sos: Section[], rate: number, points = 256): { hz: number; db: number }[] {
    return Array.from({ length: points }, (_, i) => {
        const hz = (i / (points - 1)) * rate / 2;
        const w = 2 * Math.PI * hz / rate;
        // e^{-jw} and e^{-2jw}
        const z1 = C(Math.cos(w), -Math.sin(w));
        const z2 = C(Math.cos(2 * w), -Math.sin(2 * w));
        let h = C(1);
        for (const [b0, b1, b2, a0, a1, a2] of sos) {
            const num = add(add(C(b0), scale(z1, b1)), scale(z2, b2));
            const den = add(add(C(a0), scale(z1, a1)), scale(z2, a2));
            h = mul(h, div(num, den));
        }
        return { hz, db: 20 * Math.log10(Math.max(abs(h), 1e-12)) };
    });
}

// -------------------------------------------------------------- Arduino code

// filter_gen.py prints coefficients with "%.8f". That rounds the tiny gain
// of high-order designs (e.g. order 12 low-pass at 30 Hz, 500 Hz) to zero, so
// those get 9 significant digits in exponent form instead.
function coefficient(x: number) {
    if (Object.is(x, -0)) return '-0.00000000';
    return x !== 0 && Math.abs(x) < 1e-4 ? x.toExponential(8) : x.toFixed(8);
}

// C++ keywords, and Arduino's own setup()/loop(), can't name the function.
const RESERVED = new Set(('alignas alignof and and_eq asm auto bitand bitor bool break case catch char char8_t char16_t ' +
    'char32_t class compl concept const consteval constexpr constinit const_cast continue co_await co_return co_yield ' +
    'decltype default delete do double dynamic_cast else enum explicit export extern false float for friend goto if ' +
    'inline int long mutable namespace new noexcept not not_eq nullptr operator or or_eq private protected public ' +
    'register reinterpret_cast requires return short signed sizeof static static_assert static_cast struct switch ' +
    'template this thread_local throw true try typedef typeid typename union unsigned using virtual void volatile ' +
    'wchar_t while xor xor_eq setup loop main').split(' '));

// Python's repr() of a float: 10 -> "10.0", 0.5 -> "0.5".
function pyFloat(x: number) {
    return Number.isInteger(x) ? x.toFixed(1) : String(x);
}

/** A C identifier for the generated function; falls back to the filter type. */
export function functionName(name: string, type: FilterType) {
    const cleaned = name.trim().replace(/[^A-Za-z0-9_]/g, '_');
    if (!cleaned) return type;
    return /^[0-9]/.test(cleaned) || RESERVED.has(cleaned) ? `_${cleaned}` : cleaned;
}

// The generated code runs in 32-bit float (AVR boards have no 64-bit double).
// Some valid designs don't survive that: an order-20 low-pass at 0.1 Hz and
// 500 Hz has numerators near 1e-65, so the outputs underflow to 0, and poles
// very close to 1 lose too much precision (an order-20 high-pass at 0.1 Hz lets
// a 0.05 Hz tone through at ~4 % instead of blocking it). The JavaScript filter
// (64-bit) is fine, so check the export on its own: run the code's exact steps
// (printed coefficients, Direct Form II) in float32 and float64 side by side,
// on tones across the response: the peak, each -3 dB cutoff, a point in each
// stopband and DC. The error is measured against the input, not the output, so
// a stopband (output near 0) can't hide a large error.
// Error RMS / input RMS. Float DF-II can't do much better near DC: even the
// standard order-2 0.1 Hz high-pass at 250 SPS is off by ~1.7 % of the input
// around its cutoff (what filter_gen.py users always got), so refusing at 3 %
// keeps the common designs and stops the broken ones (order 20 at 0.1 Hz: 8 %).
const EXPORT_TOLERANCE = 0.03;

// |H| at one frequency.
function gainAt(sos: Section[], rate: number, hz: number): number {
    const w = 2 * Math.PI * hz / rate;
    const z1 = C(Math.cos(w), -Math.sin(w));
    const z2 = C(Math.cos(2 * w), -Math.sin(2 * w));
    let h = C(1);
    for (const [b0, b1, b2, a0, a1, a2] of sos) {
        h = mul(h, div(add(add(C(b0), scale(z1, b1)), scale(z2, b2)), add(add(C(a0), scale(z1, a1)), scale(z2, a2))));
    }
    return abs(h);
}

// Frequencies to test: peak, -3 dB crossings, a stopband point beyond each, DC.
function testTones(sos: Section[], rate: number): number[] {
    const nyquist = rate / 2;
    const gain = (hz: number) => gainAt(sos, rate, hz);
    // Log-spaced, so cutoffs near 0 Hz (0.1 Hz at 500 SPS) are resolved too.
    const grid = Array.from({ length: 400 }, (_, i) => nyquist * 1e-5 * (0.999e5) ** (i / 399));
    let best = 0;
    grid.forEach((hz, i) => { if (gain(hz) > gain(grid[best])) best = i; });
    // A narrow band (0.01 Hz wide) can fall between grid points: refine the peak
    // between the best point's neighbours (golden-section search).
    let lo = grid[Math.max(0, best - 1)], hi = grid[Math.min(grid.length - 1, best + 1)];
    for (let i = 0; i < 80; i++) {
        const m1 = hi - (hi - lo) * 0.618, m2 = lo + (hi - lo) * 0.618;
        if (gain(m1) < gain(m2)) lo = m1; else hi = m2;
    }
    const peak = (lo + hi) / 2;
    const points = [...grid, peak].sort((a, b) => a - b);
    const half = gain(peak) * Math.SQRT1_2;
    const tones = new Set<number>([peak, 0]);
    for (let i = 1; i < points.length; i++) {
        let a = points[i - 1], b = points[i];
        const below = gain(a) < half;
        if (below === gain(b) < half) continue;
        for (let k = 0; k < 60; k++) { // pin the -3 dB crossing
            const mid = (a + b) / 2;
            if ((gain(mid) < half) === below) a = mid; else b = mid;
        }
        const cutoff = (a + b) / 2;
        tones.add(cutoff);
        tones.add(cutoff < peak ? cutoff / 2 : (cutoff + nyquist) / 2); // into the stopband
    }
    return [...tones];
}

// Float64 and float32 runs of the generated code on one tone; error RMS / input RMS.
function exportError(coeffs: number[][], rate: number, hz: number, samples: number): number {
    const f = Math.fround;
    const k32 = coeffs.map((row) => row.map(f));
    const n = coeffs.length;
    const d1 = new Float64Array(n), d2 = new Float64Array(n), s1 = new Float64Array(n), s2 = new Float64Array(n);
    // Measure over the end, covering at least one period of a slow tone.
    const tail = Math.min(Math.floor(samples / 2), Math.max(500, Math.floor(samples / 10), hz > 0 ? Math.ceil(rate / hz) : 0));
    let err = 0, power = 0;
    for (let t = 0; t < samples; t++) {
        const input = Math.cos((2 * Math.PI * hz * t) / rate);
        let yd = input, ys = f(input);
        for (let i = 0; i < n; i++) {
            const [b0, b1, b2, a1, a2] = coeffs[i];
            const xd = yd - a1 * d1[i] - a2 * d2[i];
            yd = b0 * xd + b1 * d1[i] + b2 * d2[i];
            d2[i] = d1[i]; d1[i] = xd;
            const [c0, c1, c2, e1, e2] = k32[i];
            const xs = f(f(ys - f(e1 * s1[i])) - f(e2 * s2[i]));
            ys = f(f(f(c0 * xs) + f(c1 * s1[i])) + f(c2 * s2[i]));
            s2[i] = s1[i]; s1[i] = xs;
        }
        if (t >= samples - tail) {
            if (!Number.isFinite(ys)) return Infinity;
            err += (ys - yd) ** 2;
            power += input * input;
        }
    }
    return Math.sqrt(err / power);
}

/** Why the generated float code wouldn't match this design, or null. Can take ~1 s: run it off the main thread. */
export function exportProblem(sos: Section[], rate: number): string | null {
    // Slowest pole sets how long the filter takes to settle.
    let radius = 0;
    for (const [, , , , a1, a2] of sos) {
        const disc = a1 * a1 - 4 * a2;
        radius = Math.max(radius, disc < 0 ? Math.sqrt(a2) : Math.max(Math.abs((-a1 + Math.sqrt(disc)) / 2), Math.abs((-a1 - Math.sqrt(disc)) / 2)));
    }
    if (!(radius < 1)) return "This design is unstable and can't be exported.";
    const settle = radius > 0 ? -1 / Math.log(radius) : 1;
    // Poles this close to the unit circle (a very narrow band or a cutoff very near
    // 0 Hz for the rate) are where float32 breaks down, and the filter takes too
    // long to settle to verify: refuse rather than export unchecked code.
    if (settle > MAX_SETTLE) return SLOW_PROBLEM;
    // The values the code actually contains: coefficients as printed.
    const coeffs = sos.map(([b0, b1, b2, , a1, a2]) => [b0, b1, b2, a1, a2].map((c) => Number(coefficient(c))));
    for (const hz of testTones(sos, rate)) {
        // Long enough to settle and to see a few periods of a slow tone.
        const samples = Math.min(300_000, Math.max(2_000, Math.ceil(30 * settle) + 1_000, hz > 0 ? Math.ceil(3 * rate / hz) : 0));
        if (!(exportError(coeffs, rate, hz, samples) <= EXPORT_TOLERANCE)) return FLOAT_PROBLEM;
    }
    return null;
}
const MAX_SETTLE = 20_000; // samples per time constant (0.1 Hz order 2 at 250 SPS: ~570)
const SLOW_PROBLEM = "This design is too narrow (or its cutoff too close to 0 Hz for this rate) to run reliably in the Arduino's 32-bit float. Try a lower order, a wider band, or a lower sampling rate.";
const FLOAT_PROBLEM = "The Arduino code works in 32-bit float, and this design loses too much precision there (its numbers get too small or too close together). Try a lower order, or a cutoff further from 0 Hz and Nyquist.";

/** The .ino source filter_gen.py emits for this filter. */
export function generateArduino(spec: FilterSpec, rate: number, sos: Section[], name: string): string {
    const freqs = cutoffs(spec);
    const freqText = Array.isArray(freqs) ? `[${freqs.map(pyFloat).join(', ')}]` : pyFloat(freqs);
    const print = { lowpass: 'Low-Pass', highpass: 'High-Pass', bandpass: 'Band-Pass', bandstop: 'Band-Stop' }[spec.type];
    let out = `// ${print} Butterworth IIR digital filter, generated using filter_gen.py.\n`;
    out += `// Sampling rate: ${pyFloat(rate)} Hz, frequency: ${freqText} Hz.\n`;
    out += `// Filter is order ${spec.order}, implemented as second-order sections (biquads).\n`;
    out += '// Reference: https://docs.scipy.org/doc/scipy/reference/generated/scipy.signal.butter.html\n';
    out += `float ${functionName(name, spec.type)}(float input)\n{\n  float output = input;\n`;
    for (const [b0, b1, b2, , a1, a2] of sos) {
        out += '  {\n';
        out += '    static float z1, z2; // filter section state\n';
        out += `    float x = output - ${coefficient(a1)}*z1 - ${coefficient(a2)}*z2;\n`;
        out += `    output = ${coefficient(b0)}*x + ${coefficient(b1)}*z1 + ${coefficient(b2)}*z2;\n`;
        out += '    z2 = z1;\n';
        out += '    z1 = x;\n';
        out += '  }\n';
    }
    out += '  return output;\n}\n';
    return out;
}
