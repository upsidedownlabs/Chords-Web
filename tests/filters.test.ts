import assert from 'node:assert/strict';
import { test } from 'node:test';
import { EXGFilter, HighPassFilter, Notch } from '../src/components/filters';

// Compare steady-state RMS over whole cycles, after the startup transient.
function gain(rate: number, hz: number, process: (x: number) => number) {
    const window = rate * (hz <= 5 ? 50 : 2);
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

for (const rate of [250, 500, 1000]) {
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
            near(gain(rate, cutoff, process), Math.SQRT1_2);
            near(gain(rate, 2, process), type === 4 ? 0 : 1, 0.002);
            near(gain(rate, rate * 0.48, process), type === 4 ? 1 : 0, 0.01);
        });
    }

    for (const [type, center] of [[1, 50], [2, 60]]) {
        test(`${rate} Hz: notch ${center} Hz`, () => {
            const filter = new Notch();
            filter.setbits(rate);
            assert.equal(filter.process(1, 0), 1);
            const process = (x: number) => filter.process(x, type);
            near(gain(rate, center, process), 0);
            for (const offset of [-2, 2]) near(gain(rate, center + offset, process), Math.SQRT1_2);
            near(gain(rate, 110 - center, process), 1, 0.003);
        });
    }
}
