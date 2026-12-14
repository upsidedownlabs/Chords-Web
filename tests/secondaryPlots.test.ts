import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Spectrum } from '../src/components/spectrum';

test('FFT emits at the first full window and averages ten frames per second, including fractional hops', () => {
    for (const rate of [1, 7, 125.5, 123, 250, 256, 500, 1000, 1024]) {
        const spectrum = new Spectrum(rate);
        const frames: number[] = [];
        for (let n = 1; n <= spectrum.size + 2 * rate; n++) {
            const bins = spectrum.push(Math.sin(2 * Math.PI * n / 4));
            if (!bins) continue;
            frames.push(n);
            assert.ok(Math.abs(bins[spectrum.size / 4] - 1) < 1e-5, `${rate} Hz`);
        }
        assert.equal(frames[0], spectrum.size);
        assert.equal(frames.length, 1 + 2 * Math.min(rate, 10), `${rate} Hz`);
        frames.forEach((n, i) => assert.equal(n, spectrum.size + Math.ceil(i * Math.max(rate, 10) / 10)));
    }
});
