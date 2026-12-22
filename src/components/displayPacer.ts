// Only the display uses this clock. The recorder consumes incoming rows first.
// Keep a small time reserve so jitter in BLE delivery doesn't move the cursor.
export class DisplayPacer<T> {
    private queue: T[] = [];
    private lastFrame?: number;
    private lastInput?: number;
    private credit = 0;

    reset() {
        this.queue = [];
        this.lastFrame = this.lastInput = undefined;
        this.credit = 0;
    }

    push(row: T, now: number, rate: number, draw: (row: T) => void) {
        if (this.lastInput === undefined || (!this.queue.length && now - this.lastInput > 200)) {
            this.lastInput = this.lastFrame = now;
            // Show the first point immediately; retain 20 ms for jitter thereafter.
            this.credit = -0.020 * rate;
            draw(row);
            return;
        }
        this.lastInput = now;
        this.queue.push(row);
        // A throttled/background tab may not request frames for minutes. Keep
        // history current without allocating an unbounded playback backlog.
        if (this.queue.length >= Math.max(256, Math.ceil(rate / 2))) {
            this.flush(draw);
            this.lastFrame = now;
        }
    }

    flush(draw: (row: T) => void) {
        const rows = this.queue;
        this.queue = [];
        this.credit = 0;
        for (const row of rows) draw(row);
    }

    frame(now: number, rate: number, draw: (row: T) => void) {
        if (this.lastFrame === undefined || now <= this.lastFrame || !(rate > 0)) return;
        const elapsed = now - this.lastFrame;
        this.lastFrame = now;
        if (!this.queue.length) { this.credit = 0; return; }
        const due = elapsed * rate / 1000;
        // Recover gradually after a slow provisional estimate. A long render
        // stall consumes its actual elapsed time, not one fixed-size step.
        const excess = Math.max(0, this.queue.length - due - 0.070 * rate);
        this.credit += due + Math.min(due * 0.25, excess);
        const count = Math.min(this.queue.length, Math.floor(this.credit));
        if (count <= 0) return;
        this.credit -= count;
        const ready = this.queue.splice(0, count);
        if (!this.queue.length && this.credit >= 1) this.credit = 0;
        for (const row of ready) draw(row);
    }
}
