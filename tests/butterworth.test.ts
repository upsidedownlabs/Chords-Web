import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
    SosFilter, butterSOS, cutoffs, designProblem, designSOS, functionName, generateArduino, parseSpec,
    type FilterSpec, type FilterType,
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
    const filter = new SosFilter(designSOS({ type: 'highpass', order: 2, freq: 1, width: 0 }, 250)!);
    assert.equal(filter.process(NaN), 0);
    assert.ok(Number.isFinite(filter.process(1e308 * 10 / 10)));
    for (let i = 0; i < 10; i++) assert.ok(Number.isFinite(filter.process(1)));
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
