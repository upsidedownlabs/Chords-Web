import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRateDetector } from '../src/components/bleRate';

for (const rate of [125, 250, 256, 333, 500, 512, 800, 1000, 1200, 2000, 4417]) {
    test(`${rate} sps: normalize delayed ticks and tolerate notification jitter`, () => {
        const measure = createRateDetector(100);
        assert.equal(measure(2 * rate - 10, 2100), null);
        assert.equal(measure(2 * rate + 10, 4100), rate);
        assert.equal(measure(rate - 20, 5100), rate);
    });
}

test('a burst, implausible window or reconnect cannot confirm a new rate', () => {
    const measure = createRateDetector(0);
    assert.equal(measure(500, 1000), null);
    assert.equal(measure(1000, 2000), null);
    assert.equal(measure(500, 3000), null);
    assert.equal(measure(500, 4000), 500);
    assert.equal(measure(10, 5000), null);
    assert.equal(measure(10, 6000), null);
    assert.equal(measure(250, 7000), null);
    assert.equal(createRateDetector(7000)(250, 8000), null);
});

test('bursty delivery does not keep rebuilding filters; sustained changes do', () => {
    const measure = createRateDetector(0);
    let time = 0;
    for (const rate of [250, 256, 512, 500, 333, 2000, 1200]) {
        const seen = new Set<number>();
        const start = time;
        for (let i = 1; i <= rate * 20 / 10; i++) {
            // A batch can be coalesced with its neighbour by the browser.
            time = start + Math.ceil(i * 10000 / rate / 30) * 30;
            const estimate = measure(10, time);
            if (estimate !== null && time - start > 8000) seen.add(estimate);
        }
        assert.equal(seen.size, 1);
        assert.ok(Math.abs([...seen][0] - rate) <= rate * 0.005, `${rate}: ${[...seen]}`);
    }
});

test('nearby rates are revalidated even with one aggregate count per second', () => {
    const measure = createRateDetector(0);
    assert.equal(measure(250, 1000), null);
    assert.equal(measure(250, 2000), 250);
    measure(256, 3000);
    measure(256, 4000);
    assert.equal(measure(256, 5000), 256);
});

test('long runs with scheduling jitter, coalescing and late bursts stay locked', () => {
    for (const rate of [125, 256, 512, 1000, 2000, 4096]) {
        for (let seed = 0; seed < 12; seed++) {
            let n = seed;
            const random = () => ((n = (Math.imul(n, 1664525) + 1013904223) >>> 0) / 4294967296);
            const measure = createRateDetector(0);
            const seen = new Set<number>();
            let now = 0;
            for (let i = 20; i < rate * 120; i += 20) {
                const delay = random() * 20 + (random() < 0.01 ? random() * 120 : 0);
                now = Math.max(now, Math.ceil(i * 1000 / rate / 15) * 15 + delay);
                const estimate = measure(20, now);
                if (estimate !== null) seen.add(estimate);
                if (now > 10000) assert.equal(seen.size, 1, `${rate}: ${[...seen]}`);
            }
            assert.ok(Math.abs([...seen][0] - rate) <= rate * 0.01);
        }
    }
});

test('one fast provisional estimate uses notification timing, not JS row timing', () => {
    for (const rate of [125, 256, 333, 512, 1200, 4096]) {
        const preview: number[] = [];
        const measure = createRateDetector(0, undefined, r => preview.push(r));
        for (let i = 10; i <= rate; i += 10) {
            const time = i * 1000 / rate;
            assert.equal(measure(10, time), null);
            if (time < 120) assert.deepEqual(preview, []);
        }
        assert.deepEqual(preview, [rate]);
    }
    const burst = createRateDetector(0, undefined, () => assert.fail('no preview from queued rows'));
    for (let i = 0; i < 500; i++) assert.equal(burst(10, 0), null);
    assert.equal(burst(10, 750), null);
});

test('six regular arrival intervals can guide the first sweep before confirmation', () => {
    const preview: number[] = [];
    const measure = createRateDetector(0, undefined, r => preview.push(r));
    for (let i = 1; i <= 6; i++) assert.equal(measure(20, i * 20), null);
    assert.deepEqual(preview, [1000]);
});
test('coalesced 10/20-row notifications resize before the first 500-slot wrap', () => {
    for (const batch of [10, 20]) for (const rate of [500, 1000, 2000]) {
        const preview: number[] = [];
        const measure = createRateDetector(0, undefined, r => preview.push(r));
        for (let i = 1; i * batch < 500; i++) {
            const now = Math.ceil(i * batch * 1000 / rate / 30) * 30;
            measure(batch, now);
        }
        assert.equal(preview.length, 1, `${batch} @ ${rate}`);
        assert.ok(Math.abs(preview[0] - rate) < rate * 0.1, `${batch} @ ${rate}: ${preview}`);
    }
});
