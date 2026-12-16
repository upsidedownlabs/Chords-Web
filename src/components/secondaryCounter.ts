// Match the primary sweep's uint8 convention. A repeat, backward jump or
// paused interval has unknown duration: show a break, not a guessed cycle.
export class SecondaryCounter {
    private previous?: number;
    private interrupted = false;

    interrupt() {
        this.interrupted = this.previous !== undefined;
    }

    advance(counter: number, row?: number[]) {
        const stamp = (row as (number[] & {deviceTime?: {flags:number}}) | undefined)?.deviceTime;
        if (stamp && (stamp.flags & 5)) this.interrupt();
        const delta = this.previous === undefined ? 1 : (counter - this.previous + 256) % 256;
        const missing = !this.interrupted && delta > 0 && delta < 128 ? delta - 1 : 1;
        this.previous = counter;
        this.interrupted = false;
        return missing;
    }
}
