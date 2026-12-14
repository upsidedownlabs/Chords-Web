import assert from 'node:assert/strict';
import { test } from 'node:test';
import { EXGFilter, HighPassFilter, Notch, isFilterAvailable } from '../src/components/filters';

// Compare steady-state RMS (longer windows for fractional cycles), after the startup transient.
function gain(rate: number, hz: number, process: (x: number) => number) {
    const window = rate * (hz <= 5 || !Number.isInteger(hz) ? 50 : 2);
    let power = 0;
    for (let i = 0; i < 2 * window; i++) {
        const y = process(Math.sin(2 * Math.PI * hz * i / rate));
        if (i >= window) power += y * y;
    }
    return Math.sqrt(2 * power / window);
}

function near(actual: number, expected: number, tolerance = 0.001) {
    assert.ok(Math.abs(actual - expected) < tolerance, `gain ${actual}, expected ${expected}`);
}

for (const rate of [125, 250, 256, 333, 500, 512, 800, 1000, 1200, 2000]) {
    test(`${rate} Hz: high pass rejects DC even after bypass`, () => {
        const hp = new HighPassFilter();
        hp.setSamplingRate(rate);
        for (let i = 0; i < 50 * rate; i++) assert.equal(hp.process(2048, 0), 2048);
        near(hp.process(2048, 1), 0);
        near(gain(rate, 0.1, x => hp.process(x, 1)), Math.SQRT1_2);
        near(gain(rate, 5, x => hp.process(x, 1)), 1);
    });

    test(`${rate} Hz: changing mode discards incompatible delay state`, () => {
        const exg = new EXGFilter();
        const notch = new Notch();
        exg.setbits('10', rate);
        notch.setbits(rate);
        assert.equal(exg.process(512, 0), 1);
        for (let i = 0; i < rate; i++) {
            exg.process(512, 2);
            notch.process(1, 1);
        }
        assert.equal(exg.process(0, 4), 0);
        assert.equal(notch.process(0, 2), 0);
    });

    for (const [type, cutoff] of [[1, 30], [2, 10], [3, 45], [4, 70]]) {
        test(`${rate} Hz: EXG ${type} cutoff, pass and stop bands`, () => {
            const filter = new EXGFilter();
            filter.setbits('12', rate);
            assert.equal(filter.process(2048, 0), 1);
            const process = (x: number) => filter.process(x * 2048, type);
            if (cutoff >= rate / 2) {
                assert.equal(process(-0.75), -0.75);
                return;
            }
            for (let i = 0; i < rate; i++) process(1);
            near(process(1), type === 4 ? 0 : 1);
            near(gain(rate, cutoff, process), Math.SQRT1_2);
            near(gain(rate, 2, process), type === 4 ? 0 : 1, 0.002);
            near(gain(rate, Math.floor(rate * 0.49), process), type === 4 ? 1 : 0, 0.01);
        });
    }

    for (const [type, center] of [[1, 50], [2, 60]]) {
        test(`${rate} Hz: notch ${center} Hz`, () => {
            const filter = new Notch();
            filter.setbits(rate);
            assert.equal(filter.process(1, 0), 1);
            const process = (x: number) => filter.process(x, type);
            for (let i = 0; i < 5 * rate; i++) process(1);
            near(process(1), 1);
            near(gain(rate, center, process), 0);
            // At 125 SPS warping shifts the half-power band relative to
            // its zero. Check both edges of the centered 4 Hz notch.
            const radians = 2 * Math.PI / rate;
            const midpoint = rate === 125
                ? Math.acos(Math.cos(center * radians) * Math.cos(2 * radians)) / radians
                : center;
            for (const offset of [-2, 2]) near(gain(rate, midpoint + offset, process), Math.SQRT1_2);
            near(gain(rate, 110 - center, process), 1, rate === 125 ? 0.006 : 0.003);
        });
    }
}

test('availability matches bypass at and below Nyquist and for invalid modes', () => {
    const hp = new HighPassFilter();
    const exg = new EXGFilter();
    const notch = new Notch();
    for (const [kind, mode, minimum] of [
        ['highpass', 1, 0.2], ['exg', 1, 60], ['exg', 2, 20], ['exg', 3, 90],
        ['exg', 4, 140], ['notch', 1, 104], ['notch', 2, 124],
    ] as const) {
        assert.equal(isFilterAvailable(kind, mode, minimum + 0.5), true);
        for (const rate of [minimum, minimum / 2, 0, -1, NaN, Infinity, 333]) {
            hp.setSamplingRate(rate);
            exg.setbits('10', rate);
            notch.setbits(rate);
            const type = rate === 333 ? 99 : mode;
            assert.equal(isFilterAvailable(kind, type, rate), false);
            assert.equal(isFilterAvailable(kind, 0, rate), true);
            if (kind === 'highpass') assert.equal(hp.process(-256, type), -256);
            if (kind === 'exg') assert.equal(exg.process(-256, type), -0.5);
            if (kind === 'notch') assert.equal(notch.process(-256, type), -256);
        }
    }
});

test('rate changes clear state, and bad samples do not poison subsequent output', () => {
    const hp = new HighPassFilter();
    const exg = new EXGFilter();
    const notch = new Notch();
    for (const rate of [333, 512, 125, 333]) {
        hp.setSamplingRate(rate);
        exg.setbits('12', rate);
        notch.setbits(rate);
        for (const filter of [hp, exg, notch]) {
            for (const x of [NaN, Infinity, -Infinity, 0]) assert.equal(filter.process(x, 1), 0);
            assert.ok(filter.process(1024, 1) > 0);
        }
    }
});
