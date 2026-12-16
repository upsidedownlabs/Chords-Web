import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRateDetector, createSignalMonitor } from '../src/components/bleRate';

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
test('watchdog follows sustained cadence changes under jitter without repeated retunes', () => {
    for (const batch of [10, 20]) for (let n = 1; n <= 10; n++) {
        let seed = n;
        const jitter = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
        const measure = createRateDetector(0, 500);
        let t = 0, now = 0;
        for (const rate of [125, 250, 500, 1000]) {
            const seen = new Set<number>();
            for (let i = batch; i <= rate * 24; i += batch) {
                t += batch * 1000 / rate;
                now = Math.max(now, Math.ceil(t / 15) * 15 + jitter() * 24 + (jitter() < 0.01 ? 90 : 0));
                const value = measure(batch, now);
                if (i > rate * 14 && value !== null) seen.add(value);
            }
            assert.equal(seen.size, 1, `${batch} @ ${rate} seed ${n}: ${[...seen]}`);
            assert.ok(Math.abs([...seen][0] - rate) <= rate * 0.01, `${batch} @ ${rate}: ${[...seen]}`);
        }
    }
});
test('counter gaps can guide sweep positions but cannot retune DSP or poison reconnect', () => {
    for (const batch of [10, 20]) {
        const previews: number[] = [], confirmed: number[] = [];
        const monitor = createSignalMonitor(undefined, rate => previews.push(rate));
        let counter = 245, time = 0;
        function emit(skip: number, rate: number) {
            counter += skip;
            time += (batch + skip) * 1000 / rate;
            for (let i = 0; i < batch; i++) monitor.sample(counter++ % 256);
            const value = monitor.finish(time);
            if (value !== null) confirmed.push(value);
        }
        for (let i = 0; i < 250; i++) emit(batch, 500);
        assert.deepEqual(previews, [500]);
        assert.deepEqual(confirmed, []);
        for (let i = 0; i < 250; i++) emit(0, 500);
        assert.deepEqual(confirmed, [500]);
        for (let i = 0; i < 250; i++) emit(batch, 500);
        assert.deepEqual(confirmed, [500]);
        for (let i = 0; i < 250; i++) emit(0, 250);
        assert.deepEqual(confirmed, [500, 250]);
    }
});
test('repeated stalls followed by queued bursts do not confirm an arrival rate', () => {
    const monitor = createSignalMonitor();
    let i = 0;
    for (let time = 0; time <= 10000; time += 1000) {
        for (let j = 0; j < 10; j++) monitor.sample(i++ % 256);
        assert.equal(monitor.finish(time), null);
    }
});
