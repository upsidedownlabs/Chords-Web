export type ImuRow = [counter: number, x: number, y: number, z: number];

export function decodeImu(value: DataView) {
    const rows: ImuRow[] = [];
    for (let i = 0; i + 7 <= value.byteLength; i += 7) {
        rows.push([value.getUint8(i), value.getInt16(i + 1), value.getInt16(i + 3), value.getInt16(i + 5)]);
    }
    return { rows, trailingBytes: value.byteLength % 7 };
}
export const ACCEL_DISPLAY_RANGE_G = 2;
const scale = (raw: number) => raw / (16384 * ACCEL_DISPLAY_RANGE_G);

const nearestRate = (measured: number) => [10, 25, 50, 100, 200, 400].reduce((best, r) =>
    Math.abs(r - measured) < Math.abs(best - measured) ? r : best);

export class AccelClock {
    private queue: (number[] | null)[] = [];
    private current: number[] | null = null;
    private remaining = 0;
    private signalRate = 0;
    private rate = 100;
    private pace = 100;
    private previous?: number;
    constructor(private readonly configuredHz = 0) {
        if (configuredHz) this.rate = this.pace = configuredHz;
    }
    private buffered = false;
    private lastUnderrun?: number;
    private firstWindow = true;
    private signalTicks = 0;
    private estimatedSignalRate = 0;
    private gap = false;

    private lastArrival?: number;
    private start?: number;
    private sparseWindow = false;
    private burstLimit = 0;
    private periods = 0;
    private longestMs = 0;
    private longestPeriods = 0;

    receive(rows: ImuRow[], now: number) {
        // The INFO Band uses a continuous counter. Legacy senders may restart
        // at zero for each notification, so only bridge known Band packets.
        if (this.lastArrival !== undefined && now - this.lastArrival > 1000) this.previous = undefined;
        const batch: (number[] | null)[] = [];
        let periods = rows.length;
        rows.forEach(([counter, x, y, z], i) => {
            const previous = i ? rows[i - 1][0] : this.configuredHz ? this.previous : undefined;
            const delta = previous === undefined ? 1 : (counter - previous + 256) % 256;
            this.previous = counter;
            const forward = delta > 0 && delta < 128;
            const gaps = forward ? delta - 1 : 1;
            if (forward) periods += gaps;
            for (let j = 0; j < gaps; j++) batch.push(null);
            batch.push([scale(x), scale(y), scale(z)]);
        });
        let dropped = 0;
        // Allow two packet durations, with one slower ODR band of
        // headroom until the startup estimate has been corroborated.
        const packetMs = 1000 * periods / this.rate;
        const timeout = Math.max(1000, packetMs * (this.firstWindow ? 4 : 2));
        if (this.lastArrival !== undefined && now - this.lastArrival > timeout) {
            dropped = this.queue.filter(Boolean).length;
            this.queue = [];
            this.remaining = 0;
            this.gap = true;
            this.buffered = false;
            this.lastUnderrun = undefined;
            this.start = undefined;
            this.periods = 0;
        }
        if (this.start === undefined) {
            this.start = now;
            this.sparseWindow = false;
            this.longestMs = 0;
            this.firstWindow = true;
            this.signalTicks = 0;
            this.estimatedSignalRate = 0;
        } else {
            const interval = now - this.lastArrival!;
            if (interval > this.longestMs) {
                this.longestMs = interval;
                this.longestPeriods = periods;
            }
            this.periods += periods;
            if (periods > rows.length) this.sparseWindow = true;
        }
        this.lastArrival = now;
        const elapsed = now - this.start;
        const rest = elapsed - this.longestMs;
        // During BLE startup the provisional axis rate is not the sample
        // clock. Measure the signal ticks spanning these same IMU arrivals.
        if (elapsed >= (this.firstWindow ? 40 : 1000) && this.signalTicks) {
            this.estimatedSignalRate = this.signalTicks * 1000 / elapsed;
        }
        // A faster startup cadence can drain a large FIFO immediately. A
        // slowdown still needs corroboration from a second interval.
        if (elapsed >= (this.firstWindow ? 40 : 1000) && (rest > 0 || this.firstWindow)) {
            const measured = this.periods * 1000 / elapsed;
            const nominal = nearestRate(measured);
            const other = rest > 0 ? (this.periods - this.longestPeriods) * 1000 / rest : 0;
            // Ignore a single late notification masquerading as a slowdown.
            // Use the nominal band only for startup and ODR change detection;
            // rounding the settled playback rate creates unbounded drift.
            const consistent = rest > 0 && nearestRate(other) === nominal && measured >= 0.95 * other;
            if ((!this.configuredHz || nominal === this.configuredHz) && (consistent || nominal > nearestRate(this.rate))) {
                if (nominal !== nearestRate(this.rate)) {
                    this.lastUnderrun = undefined;
                    this.buffered = false;
                    if (!this.firstWindow) {
                        // Never replay an old backlog on a new time scale.
                        dropped = this.queue.filter(Boolean).length;
                        this.queue = [];
                        this.remaining = 0;
                    }
                }
                // Legacy counters may restart per packet; sparse packets give a
                // lower bound, not evidence of fractional clock drift.
                this.rate = elapsed < 1000 || this.sparseWindow ? nominal : measured;
                if (this.rate !== nominal) this.buffered = true;
            }
            if (elapsed >= 1000 && rest > 0) {
                this.start = now;
                this.periods = 0;
                this.signalTicks = 0;
                // Startup catch-up can underrun once without indicating drift.
                if (this.firstWindow) this.lastUnderrun = undefined;
                this.firstWindow = false;
                this.sparseWindow = false;
                this.longestMs = 0;
            }
        }
        this.pace = this.playbackRate(periods > rows.length);
        for (const point of batch) this.queue.push(point);
        // Keep room for two packets while priming. Don't shrink the FIFO
        // again until a large burst has drained into the normal budget.
        const normal = Math.max(32, Math.ceil(nearestRate(this.rate) / 2));
        if (this.queue.length <= normal) this.burstLimit = 0;
        this.burstLimit = Math.max(this.burstLimit, 2 * batch.length);
        const limit = Math.max(normal, this.burstLimit);
        if (this.queue.length > limit) {
            dropped += this.queue.splice(0, this.queue.length - limit).filter(Boolean).length;
        }
        if (dropped) {
            this.gap = true;
            this.remaining = 0;
        }
        return dropped;
    }

    private playbackRate(sparse: boolean) {
        if (!this.signalRate) return this.rate;
        // Correct pre-arrival queue error over 500 ms around a 50 ms reserve.
        // For regular streams only drain excess startup backlog (over 200 ms),
        // leaving up to one signal tick of due rows for faster sensors.
        const correction = this.buffered && !sparse
            ? 2 * (this.queue.length - Math.ceil(this.rate * 0.05))
            : 5 * Math.max(0, this.queue.length - Math.floor(this.rate / this.signalRate));
        return this.rate + Math.max(-this.rate * 0.15, Math.min(this.rate * 0.3, correction));
    }

    tick(signalRate: number, provisional = false) {
        this.signalTicks++;
        if (provisional) {
            this.buffered = true;
            // Prime the FIFO rather than drawing a short fragment at the
            // provisional display rate and then running out of rows.
            if (!this.estimatedSignalRate) return null;
            signalRate = this.estimatedSignalRate;
        }
        if (signalRate !== this.signalRate) {
            if (this.signalRate) this.remaining *= signalRate / this.signalRate;
            this.signalRate = signalRate;
        }
        if (this.gap) {
            this.gap = false;
            return null;
        }
        // Keep phase in signal-rate units so nominal integer rates stay exact.
        // Several IMU rows can be due at one signal tick. Display the latest
        // without drawing through a gap; recording retains the full batch.
        let crossedGap = false;
        while (this.remaining <= 0) {
            if (!this.queue.length) {
                // One outage is not drift. Repeated underruns on distinct
                // notifications are evidence that the clocks need headroom.
                if (this.lastUnderrun !== undefined && this.lastArrival !== undefined &&
                    this.lastArrival > this.lastUnderrun && this.lastArrival - this.lastUnderrun <= 1000) {
                    this.buffered = true;
                }
                this.lastUnderrun = this.lastArrival;
                this.remaining = 0;
                return null;
            }
            this.current = this.queue.shift()!;
            if (this.current === null) crossedGap = true;
            this.remaining += signalRate;
        }
        this.remaining -= this.pace;
        return crossedGap ? null : this.current;
    }
}

// Each row is one signal tick, with optional XYZ columns. Redraws read the
// same rows as live drawing; neither replay nor resize advances either clock.
export class Sweep {
    private active: number[][] = [];
    private history: number[][][] = [];
    private previous?: number;
    private interrupted = false;

    private size: number;
    private ready: boolean[];
    private pending: boolean;

    get head() {
        if (this.active.length) return this.active.length - 1;
        return this.history.length ? this.size - 1 : undefined;
    }

    // Leave about 1% of the previous trace blank ahead of the cursor.
    // Never erase the beginning of this sweep before the actual wrap.
    get gapWidth() {
        return Math.min(this.size - 1, Math.ceil(this.size / 100));
    }

    get expanding() {
        return this.pending;
    }

    get points() {
        return this.size;
    }

    constructor(size: number, ready: boolean[], pending = false) {
        this.pending = pending;
        this.size = size;
        this.ready = ready;
        ready.fill(false);
    }

    // Repartition the retained ticks, not the packets: don't advance the
    // accelerometer or infer gaps again when the rate becomes known.
    reframe(size: number, pending: boolean) {
        if (size === this.size && pending === this.pending) return;
        const rows = this.history.reverse().flat().concat(this.active);
        this.pending = pending;
        this.size = pending ? Math.max(size, rows.length) : size;
        this.history = [];
        this.ready.fill(false);
        const end = pending ? 0 : rows.length - rows.length % size;
        for (let i = end; i >= size && this.history.length < 5; i -= size) {
            this.ready[this.history.length] = true;
            this.history.push(rows.slice(i - size, i));
        }
        this.active = rows.slice(end);
    }

    interrupt() {
        this.interrupted = this.previous !== undefined;
    }

    push(data: number[] & { deviceTime?: { flags: number } }, channels: number[], nextAccel: () => number[] | null,
         draw: (position: number, row: number[]) => void) {
        // Signal packets use a uint8 sample counter. A repeat or backward jump
        // is ambiguous: break the line rather than infer nearly a full cycle.
        const delta = this.previous === undefined ? 1 : (data[0] - this.previous + 256) % 256;
        // A discontinuity (1) or overflow (4) can hide a whole uint8 cycle.
        if (delta === 1 && ((data.deviceTime?.flags ?? 0) & 5)) this.interrupt();
        this.previous = data[0];
        const gaps = !this.interrupted && delta > 0 && delta < 128 ? delta - 1 : 1;
        for (let i = 0; i <= gaps; i++) {
            const row = channels.map(ch => i === gaps ? data[ch] ?? NaN : NaN);
            const accel = this.interrupted ? null : nextAccel();
            this.interrupted = false;
            if (accel) row.push(...accel);
            if (this.pending) this.size = Math.max(this.size, this.active.length + 1);
            draw(this.active.length, row);
            this.active.push(row);
            if (!this.pending && this.active.length === this.size) {
                this.history.unshift(this.active);
                if (this.history.length > 5) this.history.pop();
                this.ready[this.history.length - 1] = true;
                this.active = [];
            }
        }
    }

    at(snapshot: number, position: number) {
        if (snapshot) return this.history[snapshot - 1]?.[position];
        if (this.active.length && position >= this.active.length &&
            position < this.active.length + this.gapWidth) return undefined;
        return this.active[position] ?? this.history[0]?.[position];
    }
}
