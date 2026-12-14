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
    private gap = false;

    private lastArrival?: number;
    private start?: number;
    private count = 0;
    private longestMs = 0;
    private longestRows = 0;

    receive(rows: ImuRow[], now: number) {
        let dropped = 0;
        // A notification outage is not an ODR measurement. Allow slow FIFO bursts.
        if (this.lastArrival !== undefined && now - this.lastArrival > Math.max(1000, 2000 * rows.length / this.rate)) {
            dropped = this.queue.filter(Boolean).length;
            this.queue = [];
            this.remaining = 0;
            this.gap = true;
            this.start = undefined;
            this.count = 0;
        }
        if (this.start === undefined) {
            this.start = now;
            this.longestMs = 0;
        } else {
            const interval = now - this.lastArrival!;
            if (interval > this.longestMs) {
                this.longestMs = interval;
                this.longestRows = rows.length;
            }
            this.count += rows.length;
        }
        this.lastArrival = now;
        const elapsed = now - this.start;
        const rest = elapsed - this.longestMs;
        if (elapsed >= 1000 && rest > 0) {
            const rate = nearestRate(this.count * 1000 / elapsed);
            // A single late notification can mimic a lower ODR. Require the
            // other intervals to support the same slowdown.
            if (rate > this.rate || (rate < this.rate &&
                nearestRate((this.count - this.longestRows) * 1000 / rest) === rate)) {
                // Never replay an old backlog on a new time scale.
                dropped = this.queue.filter(Boolean).length;
                this.queue = [];
                this.remaining = 0;
                this.rate = rate;
            }
            this.start = now;
            this.count = 0;
            this.longestMs = 0;
        }
        // The Band recorder documents an in-packet counter, not a shared EMG clock.
        rows.forEach(([counter, x, y, z], i) => {
            const delta = i ? (counter - rows[i - 1][0] + 256) % 256 : 1;
            const gaps = delta > 0 && delta < 128 ? delta - 1 : 1;
            for (let j = 0; j < gaps; j++) this.queue.push(null);
            this.queue.push([scale(x), scale(y), scale(z)]);
        });
        const limit = Math.max(32, Math.ceil(this.rate / 2));
        if (this.queue.length > limit) {
            dropped += this.queue.splice(0, this.queue.length - limit).filter(Boolean).length;
        }
        if (dropped) {
            this.gap = true;
            this.remaining = 0;
        }
        return dropped;
    }

    tick(signalRate: number) {
        if (signalRate !== this.signalRate) {
            if (this.signalRate) this.remaining *= signalRate / this.signalRate;
            this.signalRate = signalRate;
        }
        if (this.gap) {
            this.gap = false;
            return null;
        }
        // Integer phase avoids the extra tick from accumulating 0.1 ten times.
        // Several IMU rows can be due at one signal tick. Display the latest
        // without drawing through a gap; recording retains the full batch.
        let crossedGap = false;
        while (this.remaining <= 0) {
            if (!this.queue.length) {
                this.remaining = 0;
                return null;
            }
            this.current = this.queue.shift()!;
            if (this.current === null) crossedGap = true;
            this.remaining += signalRate;
        }
        this.remaining -= this.rate;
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

    push(data: number[], channels: number[], nextAccel: () => number[] | null,
         draw: (position: number, row: number[]) => void) {
        // Signal packets use a uint8 sample counter. A repeat or backward jump
        // is ambiguous: break the line rather than infer nearly a full cycle.
        const delta = this.previous === undefined ? 1 : (data[0] - this.previous + 256) % 256;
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
        if (position > 0 && position === this.active.length) return undefined;
        return this.active[position] ?? this.history[0]?.[position];
    }
}
