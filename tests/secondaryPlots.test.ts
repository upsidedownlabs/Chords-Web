import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Spectrum } from '../src/components/spectrum';
import { SecondaryCounter } from '../src/components/secondaryCounter';

test('a sweep preserves forward loss through wrap and marks ambiguous interruptions once', () => {
    const counter = new SecondaryCounter();
    assert.deepEqual([254,255,0,1,52,52,51,52].map(n => counter.advance(n)), [0,0,0,0,50,1,1,0]);
    counter.interrupt();
    assert.equal(counter.advance(53), 1);
    assert.equal(counter.advance(54), 0);
    assert.equal(counter.advance(160), 105);
    assert.equal(counter.advance(4), 99);
});

test('a spectrum needs a full contiguous window after loss and excludes earlier averages', () => {
    const spectrum = new Spectrum(500);
    for (let i = 0; i < spectrum.size + 23; i++) spectrum.push(i % 4);
    spectrum.reset();
    for (let i = 1; i < spectrum.size; i++) assert.equal(spectrum.push(7), null);
    assert.deepEqual(spectrum.push(7), Array(spectrum.size / 2).fill(0));
});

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
test('a timed gap spanning a whole counter cycle breaks analysis history',()=>{
 const c=new SecondaryCounter();c.advance(5);
 assert.equal(c.advance(6,Object.assign([6,10],{deviceTime:{flags:3}})),1);
 assert.equal(c.advance(7,[7,10]),0);
});
