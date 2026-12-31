import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
    SosFilter, butterSOS, cutoffs, designProblem, designSOS, exportProblem, functionName, generateArduino, parseSpec,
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

test('generates filter_gen.py-style Arduino code', () => {
    const spec: FilterSpec = { type: 'bandpass', order: 2, freq: 10, width: 4 };
    const sos = designSOS(spec, 250)!;
    const code = generateArduino(spec, 250, sos, 'my filter');
    assert.match(code, /^\/\/ Band-Pass Butterworth IIR digital filter/);
    assert.match(code, /Sampling rate: 250\.0 Hz, frequency: \[8\.0, 12\.0\] Hz\./);
    assert.match(code, /float my_filter\(float input\)/);
    assert.equal(code.match(/static float z1, z2;/g)?.length, sos.length);
    assert.match(code, /output = -?\d+\.\d{8}\*x/);
    assert.equal(functionName('', 'lowpass'), 'lowpass');
    assert.equal(functionName('2nd', 'lowpass'), '_2nd');
});

// Run the exported code's own coefficients, as an Arduino would.
function exportedSections(code: string): number[][] {
    const n = String.raw`(-?\d+(?:\.\d+)?(?:e[-+]?\d+)?)`;
    const xs = [...code.matchAll(new RegExp(String.raw`x = output - ${n}\*z1 - ${n}\*z2;\s*output = ${n}\*x \+ ${n}\*z1 \+ ${n}\*z2;`, 'g'))];
    return xs.map(m => [m[3], m[4], m[5], '1', m[1], m[2]].map(Number));
}

test('exported code keeps unity DC gain for high-order low-pass designs', () => {
    for (const order of [4, 12, 20]) {
        const spec: FilterSpec = { type: 'lowpass', order, freq: 30, width: 0 };
        const sos = designSOS(spec, 500)!;
        const exported = exportedSections(generateArduino(spec, 500, sos, ''));
        assert.equal(exported.length, sos.length);
        const filter = new SosFilter(exported as Section[]);
        let out = 0;
        for (let i = 0; i < 5000; i++) out = filter.process(1);
        assert.ok(Math.abs(out - 1) < 1e-3, `order ${order}: DC gain ${out}`);
    }
});

// The generated .ino in 32-bit float, as an AVR board runs it: every step rounded.
function floatDcGain(code: string, samples: number) {
    const sections = exportedSections(code).map((row) => row.map(Math.fround));
    const z1 = sections.map(() => 0), z2 = sections.map(() => 0);
    let y = 0;
    for (let n = 0; n < samples; n++) {
        y = 1;
        sections.forEach(([b0, b1, b2, , a1, a2], i) => {
            const x = Math.fround(Math.fround(y - Math.fround(a1 * z1[i])) - Math.fround(a2 * z2[i]));
            y = Math.fround(Math.fround(Math.fround(b0 * x) + Math.fround(b1 * z1[i])) + Math.fround(b2 * z2[i]));
            z2[i] = z1[i];
            z1[i] = x;
        });
    }
    return y;
}

test('designs that fail in 32-bit float are refused for export', () => {
    // Order 20 at 0.1 Hz: numerators near 1e-65 underflow in float, so the
    // generated code outputs 0 although the 64-bit filter passes DC.
    const tiny: FilterSpec = { type: 'lowpass', order: 20, freq: 0.1, width: 0 };
    const tinySos = designSOS(tiny, 500)!;
    assert.equal(floatDcGain(generateArduino(tiny, 500, tinySos, ''), 100_000), 0);
    assert.match(exportProblem(tinySos, 500) ?? '', /32-bit float/);
    // The same order at 30 Hz runs fine in float and exports.
    const fine: FilterSpec = { type: 'lowpass', order: 20, freq: 30, width: 0 };
    const fineSos = designSOS(fine, 500)!;
    assert.ok(Math.abs(floatDcGain(generateArduino(fine, 500, fineSos, ''), 5_000) - 1) < 1e-2);
    assert.equal(exportProblem(fineSos, 500), null);
    // Common EEG/ECG choices stay exportable.
    for (const [spec, rate] of [
        [{ type: 'highpass', order: 2, freq: 0.1, width: 0 }, 250],
        [{ type: 'highpass', order: 4, freq: 0.5, width: 0 }, 500],
        [{ type: 'bandstop', order: 2, freq: 50, width: 4 }, 250],
        [{ type: 'lowpass', order: 12, freq: 30, width: 0 }, 500],
    ] as [FilterSpec, number][]) assert.equal(exportProblem(designSOS(spec, rate)!, rate), null, `${spec.type} ${spec.freq}`);
});

test('the export check looks at the stopband and narrow bands, not just the peak', () => {
    // Order-20 high-pass at 0.1 Hz: fine at its peak, but in float a 0.05 Hz tone
    // leaks through at ~4 % instead of being blocked.
    const leaky: FilterSpec = { type: 'highpass', order: 20, freq: 0.1, width: 0 };
    assert.match(exportProblem(designSOS(leaky, 500)!, 500) ?? '', /32-bit float/);
    // A 0.01 Hz wide band falls between frequency grid points and settles far too
    // slowly to verify: refused, not passed unchecked.
    const narrow: FilterSpec = { type: 'bandpass', order: 20, freq: 50, width: 0.01 };
    assert.match(exportProblem(designSOS(narrow, 500)!, 500) ?? '', /32-bit float/);
});

test('function names avoid C++ keywords and Arduino entry points', () => {
    assert.equal(functionName('float', 'lowpass'), '_float');
    assert.equal(functionName('loop', 'lowpass'), '_loop');
    assert.equal(functionName('myFilter', 'lowpass'), 'myFilter');
    assert.equal(functionName(' ', 'highpass'), 'highpass');
});
