// Feed whole notification counts, anchored at the first notification (its
// samples predate the interval). Never time individual rows in a JS loop.
export function createRateDetector(start: number, locked?: number, preview?: (rate: number) => void) {
    let previous: { rate: number; rowsAfterMean: number; msAfterMean: number } | undefined;
    let candidate: number | undefined;
    let count = 0, samples = 0, sumX = 0, sumY = 0, sumXX = 0, sumXY = 0, sumYY = 0;

    return (rows: number, now: number): number | null => {
        if (!Number.isFinite(now) || now < start || !Number.isSafeInteger(rows) || rows <= 0) {
            return null;
        }
        // Regress arrival time on sample index. Unlike measuring endpoints,
        // this averages out BLE batching and event-loop jitter. Constant space.
        const elapsed = now - start;
        samples += rows;
        count++;
        sumX += samples;
        sumY += elapsed;
        sumXX += samples * samples;
        sumXY += samples * elapsed;
        sumYY += elapsed * elapsed;
        const sparse = count === 1;
        const complete = elapsed >= (sparse ? 1000 : 2000);
        if (!complete && (!preview || count < 6 || elapsed < 120)) return null;
        const xx = count * sumXX - sumX * sumX;
        const xy = count * sumXY - sumX * sumY;
        const rate = sparse ? samples * 1000 / elapsed : 1000 * xx / xy;
        if (!complete) {
            // Coalescing several arrivals into one connection interval adds
            // staircase noise. Relax the fit only for the display preview.
            const minFit = elapsed < 180 ? 0.995 : 0.96;
            const yy = count * sumYY - sumY * sumY;
            if (xy > 0 && xy * xy >= minFit * xx * yy) {
                preview?.(Math.max(1, Math.round(rate)));
                preview = undefined;
            }
            return null;
        }

        preview = undefined;
        const meanX = sumX / count, meanY = sumY / count;
        const prior = previous;
        previous = { rate, rowsAfterMean: samples - meanX, msAfterMean: elapsed - meanY };
        start = now;
        count = samples = sumX = sumY = sumXX = sumXY = sumYY = 0;
        if (!Number.isFinite(rate) || rate <= 0) {
            previous = candidate = undefined;
            return null;
        }

        // A pair of independent windows confirms startup. Once locked, require
        // three consistent windows outside the dead band before retuning.
        const close = locked && Math.abs(rate - locked) < locked * 0.012;
        const tolerance = sparse && !locked ? 0.10 : 0.012;
        if (close || !prior || Math.abs(rate - prior.rate) > prior.rate * tolerance) {
            candidate = undefined;
            return locked && Math.abs(rate - locked) <= locked * 0.18 ? locked : null;
        }
        // Slope between the centers of the windows, not their noisy edges.
        const estimate = sparse ? (rate + prior.rate) / 2 :
            1000 * (prior.rowsAfterMean + meanX) / (prior.msAfterMean + meanY);
        if (Math.abs(rate - estimate) > estimate * tolerance) {
            candidate = undefined;
            return null;
        }
        if (locked && Math.abs(estimate - locked) < locked * 0.012) {
            candidate = undefined;
            return locked;
        }
        if (locked && (!candidate || Math.abs(candidate - estimate) > estimate * 0.008)) {
            candidate = estimate;
            return null;
        }
        candidate = undefined;
        locked = Math.max(1, Math.round(estimate));
        return locked;
    };
}

// Legacy NPG Lite BLE sketches advertise their channel layout but not SPS.
// Both stock sketches sample at 500 SPS. This is a display hint, never a DSP clock.
export function legacyLiteProfile(name: string) {
    const match = /^NPG-Lite(-Band)?(?:-(3|6)CH)?(?::[0-9a-f]{2}:[0-9a-f]{2})?$/i.exec(name);
    return match ? { band: !!match[1], rate: 500 } : undefined;
}

// Only a device ID may restore a previous measurement. Never key it by name.
export function cachedBleRate(id?: string, fallback = 125): number {
    if (id) {
        try {
            const rate = Number(localStorage.getItem(`chords:ble-rate-v2:${id}`));
            if (Number.isSafeInteger(rate) && rate > 0) return rate;
        } catch { /* Storage is optional. */ }
    }
    return fallback;
}

export function rememberBleRate(id: string | undefined, rate: number): void {
    if (!id || !Number.isSafeInteger(rate) || rate <= 0) return;
    try {
        localStorage.setItem(`chords:ble-rate-v2:${id}`, String(rate));
    } catch { /* The live measurement still applies. */ }
}
// One clock per stream. Check every row, but time only completed reads.
// A bounded forward jump can advance the provisional sweep. It cannot
// distinguish lost notifications from a reset, so only uninterrupted windows
// may update the filters and the device cache.
export function createSignalMonitor(locked?: number, preview?: (rate: number) => void) {
    let previous: number | undefined, lastTime: number | undefined;
    let rows = 0, positions = 0, ambiguous = false;
    let measure: ReturnType<typeof createRateDetector> | undefined;
    let display: typeof measure;
    function sample(counter: number) {
        const step = previous === undefined ? 1 : (counter - previous + 256) % 256;
        if (!step || step >= 128) ambiguous = true;
        previous = counter;
        positions += step;
        rows++;
    }
    function finish(now: number): number | null {
        if (!rows) return null;
        const reset = lastTime === undefined || now - lastTime >= 1000 || now < lastTime || ambiguous;
        lastTime = now;
        if (preview) {
            if (reset) display = createRateDetector(now, undefined, rate => {
                preview?.(rate);
                preview = undefined;
            });
            else display?.(positions, now);
        }
        let result = null;
        if (reset || positions !== rows) measure = createRateDetector(now, locked);
        else result = measure?.(rows, now) ?? null;
        positions = rows = 0;
        ambiguous = false;
        if (result === null || result === locked) return null;
        preview = undefined;
        locked = result;
        return result;
    }
    return { sample, finish };
}
