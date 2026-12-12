const rates = [250, 500, 1000];

export function createRateDetector(start: number) {
    let previous: number | null = null;
    return (samples: number, now: number) => {
        // Browser timers can run late. Count samples per elapsed second,
        // not per callback, and require two plausible windows in a row.
        const perSecond = samples * 1000 / (now - start);
        start = now;
        const rate = rates.find(r => Math.abs(perSecond - r) <= r * 0.2) ?? null;
        const confirmed = previous === rate;
        previous = rate;
        return confirmed ? rate : null;
    };
}
