import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
    SosFilter, butterSOS, cutoffs, designProblem, designSOS, functionName, generateJavaScript, parseSpec, stabilityProblem,
    type FilterSpec, type FilterType, type Section,
} from '../src/lib/butterworth';

// Made with scipy.signal.butter(order, Wn, btype, output='sos', fs=rate).
const reference = JSON.parse(readFileSync(new URL('./butterworth.scipy.json', import.meta.url), 'utf8')) as {
    cases: (FilterSpec & { rate: number; sos: number[][] })[];
};

for (const c of reference.cases) {
    test(`matches scipy: ${c.type} order ${c.order}, ${c.freq} Hz (width ${c.width}) at ${c.rate} Hz`, () => {
        const sos = butterSOS(c.order, cutoffs(c), c.type as FilterType, c.rate);
        assert.equal(sos.length, c.sos.length);
        sos.forEach((row, i) => row.forEach((v, j) => {
            assert.ok(Math.abs(v - c.sos[i][j]) < 1e-10, `section ${i} coefficient ${j}: ${v} vs ${c.sos[i][j]}`);
        }));
    });
}

function gain(rate: number, hz: number, filter: SosFilter) {
    const window = Math.round(rate * 4);
    let power = 0;
    for (let i = 0; i < 2 * window; i++) {
        const y = filter.process(Math.sin(2 * Math.PI * hz * i / rate));
        if (i >= window) power += y * y;
    }
    return Math.sqrt(2 * power / window);
}

test('live filter passes and rejects the expected frequencies', () => {
    const rate = 500;
    const low = designSOS({ type: 'lowpass', order: 4, freq: 30, width: 0 }, rate)!;
    assert.ok(Math.abs(gain(rate, 5, new SosFilter(low)) - 1) < 0.01);
    assert.ok(Math.abs(gain(rate, 30, new SosFilter(low)) - Math.SQRT1_2) < 0.01);
    assert.ok(gain(rate, 120, new SosFilter(low)) < 0.01);

    const stop = designSOS({ type: 'bandstop', order: 2, freq: 50, width: 4 }, rate)!;
    assert.ok(gain(rate, 50, new SosFilter(stop)) < 0.01);
    assert.ok(Math.abs(gain(rate, 10, new SosFilter(stop)) - 1) < 0.01);

    const band = designSOS({ type: 'bandpass', order: 3, freq: 20, width: 10 }, rate)!;
    assert.ok(Math.abs(gain(rate, 20, new SosFilter(band)) - 1) < 0.02);
    assert.ok(gain(rate, 100, new SosFilter(band)) < 0.01);
});

test('live filter recovers from non-finite input and state', () => {
    const make = () => new SosFilter(designSOS({ type: 'highpass', order: 2, freq: 1, width: 0 }, 250)!);
    const filter = make();
    assert.equal(filter.process(NaN), 0);
    // Two maximal inputs overflow the internal state; the filter resets and
    // then behaves exactly like a fresh one.
    filter.process(Number.MAX_VALUE);
    assert.equal(filter.process(Number.MAX_VALUE), Number.MAX_VALUE);
    const fresh = make();
    for (let i = 0; i < 50; i++) {
        const x = Math.sin(i / 3);
        assert.equal(filter.process(x), fresh.process(x));
    }
});

test('rejects designs outside 0 to Nyquist and bad orders', () => {
    const ok: FilterSpec = { type: 'lowpass', order: 4, freq: 30, width: 0 };
    assert.equal(designProblem(ok, 250), null);
    assert.ok(designProblem({ ...ok, freq: 125 }, 250));
    assert.ok(designProblem({ ...ok, freq: 0 }, 250));
    assert.ok(designProblem({ ...ok, order: 0 }, 250));
    assert.ok(designProblem({ ...ok, order: 2.5 }, 250));
    assert.ok(designProblem({ ...ok, order: 21 }, 250));
    assert.ok(designProblem(ok, 0));
    assert.ok(designProblem({ type: 'bandpass', order: 2, freq: 10, width: 20 }, 250));
    assert.ok(designProblem({ type: 'bandstop', order: 2, freq: 120, width: 10 }, 250));
    assert.ok(designProblem({ type: 'bandpass', order: 2, freq: 10, width: 0 }, 250));
    assert.equal(designSOS({ ...ok, freq: 200 }, 250), null);
});

test('parses stored specs and rejects junk', () => {
    assert.deepEqual(parseSpec({ type: 'bandstop', order: '2', freq: 50, width: 4 }),
        { type: 'bandstop', order: 2, freq: 50, width: 4 });
    assert.equal(parseSpec({ type: 'notch', order: 2, freq: 50, width: 4 }), null);
    assert.equal(parseSpec({ type: 'lowpass', order: 'x', freq: 50, width: 4 }), null);
    assert.equal(parseSpec(null), null);
    // A cleared field is saved as NaN, which JSON writes as null: not 0.
    assert.equal(parseSpec(JSON.parse(JSON.stringify({ type: 'lowpass', order: 2, freq: NaN, width: 0 }))), null);
    assert.equal(parseSpec({ type: 'lowpass', order: 2, freq: '', width: 0 }), null);
    assert.equal(parseSpec({ type: 'lowpass', order: false, freq: 30, width: 0 }), null);
});

// Run the generated source and return the filter it builds.
function runGenerated(code: string, fn: string): (x: number) => number {
    return new Function(`${code}\nreturn ${fn}();`)() as (x: number) => number;
}

test('generates self-contained JavaScript', () => {
    const spec: FilterSpec = { type: 'bandpass', order: 2, freq: 10, width: 4 };
    const sos = designSOS(spec, 250)!;
    const code = generateJavaScript(spec, 250, sos, 'my filter');
    assert.match(code, /^\/\/ Band-pass Butterworth IIR digital filter/);
    assert.match(code, /Sampling rate: 250 Hz, frequency: \[8, 12\] Hz, order 2\./);
    assert.match(code, /function my_filter\(\) \{/);
    assert.equal(code.match(/^ {4}\[.*\],$/gm)?.length, sos.length);
    assert.equal(typeof runGenerated(code, 'my_filter'), 'function');
});

test('generated code matches the live filter exactly', () => {
    for (const [spec, rate] of [
        [{ type: 'lowpass', order: 20, freq: 30, width: 0 }, 500],
        [{ type: 'highpass', order: 2, freq: 0.1, width: 0 }, 250],
        [{ type: 'bandpass', order: 4, freq: 10, width: 4 }, 250],
        [{ type: 'bandstop', order: 2, freq: 50, width: 4 }, 500],
        [{ type: 'lowpass', order: 20, freq: 0.1, width: 0 }, 500], // tiny numerators, fine in 64-bit
        [{ type: 'highpass', order: 2, freq: 249.99, width: 0 }, 500], // passband against Nyquist
    ] as [FilterSpec, number][]) {
        const sos = designSOS(spec, rate)!;
        const generated = runGenerated(generateJavaScript(spec, rate, sos, ''), spec.type);
        const live = new SosFilter(sos);
        let seed = 1;
        for (let i = 0; i < 5000; i++) {
            seed = (seed * 16807) % 2147483647;
            const x = seed / 2147483647 - 0.5 + Math.sin(i / 7);
            assert.equal(generated(x), live.process(x), `${spec.type} ${spec.freq} Hz, sample ${i}`);
        }
    }
});

test('generated filters keep their own state', () => {
    const spec: FilterSpec = { type: 'lowpass', order: 4, freq: 30, width: 0 };
    const code = generateJavaScript(spec, 500, designSOS(spec, 500)!, 'lp');
    const a = runGenerated(code, 'lp'), b = runGenerated(code, 'lp');
    for (let i = 0; i < 100; i++) a(1);
    assert.notEqual(a(1), b(1));
});

test('generated code skips non-finite samples like the live filter', () => {
    const spec: FilterSpec = { type: 'highpass', order: 2, freq: 1, width: 0 };
    const sos = designSOS(spec, 250)!;
    const generated = runGenerated(generateJavaScript(spec, 250, sos, ''), spec.type);
    const live = new SosFilter(sos);
    for (const x of [1, NaN, 1, 0, Infinity, -Infinity, 0.5, 2]) {
        const y = generated(x);
        assert.ok(Number.isFinite(y), `input ${x} gave ${y}`);
        assert.equal(y, live.process(x), `input ${x}`);
    }
});

test('names that shadow the globals the code uses still run', () => {
    const spec: FilterSpec = { type: 'highpass', order: 2, freq: 1, width: 0 };
    const sos = designSOS(spec, 250)!;
    for (const name of ['Float64Array', 'Number']) {
        const fn = functionName(name, spec.type);
        assert.equal(fn, `_${name}`);
        const filter = runGenerated(generateJavaScript(spec, 250, sos, name), fn);
        assert.ok(Number.isFinite(filter(1)) && Number.isFinite(filter(NaN)));
    }
});

test('unstable sections are refused', () => {
    assert.equal(stabilityProblem(designSOS({ type: 'lowpass', order: 20, freq: 30, width: 0 }, 500)!), null);
    assert.match(stabilityProblem([[1, 0, 0, 1, 0, 1.01]]) ?? '', /unstable/);
    assert.match(stabilityProblem([[1, 0, 0, 1, -2.5, 1]]) ?? '', /unstable/);
});

test('function names are valid JavaScript identifiers', () => {
    assert.equal(functionName('', 'lowpass'), 'lowpass');
    assert.equal(functionName('2nd', 'lowpass'), '_2nd');
    assert.equal(functionName('function', 'lowpass'), '_function');
    assert.equal(functionName('class', 'lowpass'), '_class');
    assert.equal(functionName('sections', 'lowpass'), '_sections');
    assert.equal(functionName('my filter', 'lowpass'), 'my_filter');
    assert.equal(functionName('$eeg', 'lowpass'), '$eeg');
    assert.equal(functionName(' ', 'highpass'), 'highpass');
});
