import assert from "node:assert/strict";
import { test } from "node:test";
import { Sweep } from "../src/components/plotTiming";

test("cold 4s sweep expands from 500 vertices without wrapping or dropping peaks", () => {
    const ready = Array(6).fill(false);
    const sweep = new Sweep(500, ready, true);
    for (let i = 0; i < 4100; i++) {
        sweep.push([i % 256, i === 500 ? -999 : i], [1], () => [i, 0, 1], (position) => {
            assert.equal(position, i);
            assert.equal(sweep.points, Math.max(500, i + 1));
        });
    }
    assert.equal(ready.some(Boolean), false);
    for (let i = 0; i < 4100; i++) {
        assert.deepEqual(sweep.at(0, i), [i === 500 ? -999 : i, i, 0, 1]);
    }
});

test("late lock repartitions complete snapshots and continues at the live cursor", () => {
    const ready = Array(6).fill(false);
    const sweep = new Sweep(500, ready, true);
    let ticks = 0;
    const push = (i: number) => sweep.push([i % 256, i], [1], () => [ticks++], () => {});
    for (let i = 0; i < 2050; i++) push(i);
    sweep.reframe(1000, false);
    assert.equal(sweep.points, 1000);
    assert.deepEqual(ready, [true, true, false, false, false, false]);
    for (let i = 0; i < 2000; i++) {
        assert.deepEqual(sweep.at(i < 1000 ? 2 : 1, i % 1000), [i, i]);
    }
    assert.deepEqual(sweep.at(0, 49), [2049, 2049]);
    assert.equal(sweep.at(0, 50), undefined);
    for (let i = 51; i < 60; i++) assert.equal(sweep.at(0, i), undefined);
    assert.deepEqual(sweep.at(0, 60), [1060, 1060]);
    push(2051);
    assert.deepEqual(sweep.at(0, 50), [NaN, 2050]);
    assert.deepEqual(sweep.at(0, 51), [2051, 2051]);
    sweep.reframe(4000, false);
    assert.equal(ready.some(Boolean), false);
    assert.deepEqual(sweep.at(0, 0), [0, 0]);
    assert.deepEqual(sweep.at(0, 2051), [2051, 2051]);
});

test("exact lock at the provisional width preserves both endpoints until the next tick", () => {
    const sweep = new Sweep(500, [], true);
    for (let i = 0; i < 500; i++) sweep.push([i % 256, i], [1], () => null, () => {});
    sweep.reframe(500, false);
    assert.deepEqual(sweep.at(0, 0), [0]);
    assert.deepEqual(sweep.at(0, 499), [499]);
    sweep.push([500 % 256, 500], [1], () => null, () => {});
    assert.deepEqual(sweep.at(0, 0), [500]);
    assert.equal(sweep.at(0, 1), undefined);
    assert.deepEqual(sweep.at(1, 0), [0]);
});
