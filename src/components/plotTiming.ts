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

export class AccelClock {
    private queue: (number[] | null)[] = [];
    private current: number[] | null = null;
    private remaining = 0;
    private rate = 100;
    private gap = false;

    private start?: number;
    private count = 0;

    receive(rows: ImuRow[], now: number) {
        let dropped = 0;
        if (this.start === undefined) this.start = now;
        else this.count += rows.length;
        const elapsed = now - this.start;
        if (elapsed >= 1000) {
            const measured = this.count * 1000 / elapsed;
            const rate = [10, 25, 50, 100, 200, 400].reduce((best, r) =>
                Math.abs(r - measured) < Math.abs(best - measured) ? r : best);
            if (rate !== this.rate) {
                // Never replay an old backlog on a new time scale.
                dropped = this.queue.filter(Boolean).length;
                this.queue = [];
                this.remaining = 0;
                this.rate = rate;
            }
            this.start = now;
            this.count = 0;
        }
        // The Band recorder documents an in-packet counter, not a shared EMG clock.
        rows.forEach(([counter, x, y, z], i) => {
            if (i && counter !== (rows[i - 1][0] + 1) % 256) this.queue.push(null);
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
        if (this.gap) {
            this.gap = false;
            return null;
        }
        // Integer phase avoids the extra tick from accumulating 0.1 ten times.
        if (this.remaining <= 0) {
            if (!this.queue.length) {
                this.remaining = 0;
                return null;
            }
            this.current = this.queue.shift()!;
            this.remaining += signalRate;
        }
        this.remaining -= this.rate;
        return this.current;
    }
}
