// Band INFO v1 has independent sample counters, but no acquisition timestamp.
// This is an estimated display timeline only. Never use it to timestamp a file.
export type BandPoint = { time: number; row: number[]; gap: boolean };
const RESERVE = 100;
const DEADLINE = 160;
const HISTORY = 65000; // five 10-second sweeps, current sweep and margin

type Anchor = {elapsed:number;flags:number};
const deviceTime = (row:number[]) => (row as number[] & {deviceTime?:Anchor}).deviceTime;
class Track {
    private data: BandPoint[] = [];
    private first = 0;
    private counter?: number;
    private lastArrival?: number;
    private anchor?: number;
    private elapsed = 0;
    private step: number;
    buffered = false;
    private readonly period: number;
    end = 0;

    constructor(hz: number) { this.period = this.step = 1000 / hz; }

    interrupt() {
        this.counter = this.lastArrival = this.anchor = undefined;
        this.elapsed = 0;
        this.step = this.period;
    }

    // A batch constrains the last row, not every row's capture time. Estimate
    // slow drift over long windows without stretching a batch to fill a pause.
    append(row: number[], arrival: number, start: number, batch: number, last: boolean) {
        const delta = this.counter === undefined ? 1 : (row[0] - this.counter + 256) % 256;
        const outage = this.lastArrival !== undefined && arrival - this.lastArrival > Math.max(300, batch*this.period*3);
        // Stage 2R can deliver a delayed but continuous queue. Avoid placing
        // those readings at arrival time, which counts the stall twice.
        const recover = this.buffered && delta === 1 && arrival - this.end < 4200;
        const restart = this.counter === undefined || (outage && !recover) || delta === 0 || delta >= 128;
        if (outage && recover) this.anchor = undefined;
        const gap = (restart && this.end > 0) || delta !== 1;
        let time = this.end;
        if (restart) {
            const estimate = arrival - batch*this.period;
            time = Math.max(this.end, start, estimate > start + RESERVE || outage ? estimate : start);
            this.anchor = undefined;
            this.elapsed = 0;
            this.step = this.period;
        } else {
            time += (delta - 1) * this.step;
            this.elapsed += delta * this.period;
        }
        this.counter = row[0];
        this.lastArrival = arrival;
        this.data.push({ time, row, gap });
        this.end = time + this.step;
        if (last) {
            if (this.anchor === undefined) { this.anchor = arrival; this.elapsed = 0; }
            else if (this.elapsed >= 4000) {
                const ratio = (arrival - this.anchor) / this.elapsed;
                if (ratio >= 0.95 && ratio <= 1.05) {
                    // Correct modest oscillator error, not packet-scale jitter.
                    const error = arrival - this.end;
                    const phase = Math.abs(error) < 25 ? 0 : Math.max(-0.01, Math.min(0.01, error / 4000));
                    this.step = this.period * (ratio + phase);
                }
                this.elapsed = 0;
                this.anchor = arrival;
            }
        }
        while (this.first < this.data.length && this.data[this.first].time < time - HISTORY) this.first++;
        if (this.first >= 4096) { this.data = this.data.slice(this.first); this.first = 0; }
    }

    appendTimed(row:number[], time:number, anchor:Anchor) {
        // A batch time is an estimate, not an ADC conversion timestamp. Keep
        // the display sorted if two adjacent batch estimates overlap slightly.
        const last = this.data.at(-1);
        const gap = !!(anchor.flags & 5) || (this.counter === undefined && !!last);
        time = Math.max(0, time, last ? last.time + 0.001 : 0);
        this.data.push({row,time,gap});
        this.counter = row[0]; this.end = time + this.period;
        while (this.first < this.data.length && this.data[this.first].time < time-HISTORY) this.first++;
        if (this.first >= 4096) { this.data = this.data.slice(this.first); this.first = 0; }
    }

    private lower(time: number) {
        let lo = this.first, hi = this.data.length;
        while (lo < hi) {
            const mid = (lo + hi) >>> 1;
            if (this.data[mid].time < time) lo = mid + 1;
            else hi = mid;
        }
        return lo;
    }

    range(begin: number, end: number) { return this.data.slice(this.lower(begin), this.lower(end)); }
}

export class BandTimeline {
    private readonly emg: Track;
    private readonly xyz: Track;
    private origin?: number;
    private start = 0;
    private pauseOffset = 0;
    private rebase = false;
    private timed(track: Track, row:number[], now:number) {
        const point=deviceTime(row);
        if (!point) return false;
        if (this.rebase) { this.pauseOffset=point.elapsed-this.start; this.rebase=false; }
        const time=point.elapsed-this.pauseOffset;
        if (this.origin === undefined) this.origin=now-time;
        track.appendTimed(row, Math.max(this.start,time), point);
        return true;
    }
    cursor = 0;
    constructor(private readonly signalHz: number, private readonly motionHz: number) {
        this.emg = new Track(signalHz);
        this.xyz = new Track(motionHz);
    }

    set buffered(value: boolean) { this.emg.buffered = this.xyz.buffered = value; }

    private relative(now: number, span: number) {
        if (this.origin === undefined) this.origin = now - Math.min(span, RESERVE) - this.start;
        return now - this.origin;
    }

    signal(row: number[], now: number, batch = 20, last = true) {
        if (!this.timed(this.emg,row,now)) this.emg.append(row, this.relative(now, batch * 1000 / this.signalHz), this.start, batch, last);
    }

    motion(rows: number[][], now: number) {
        if (!rows.length) return;
        if (deviceTime(rows[0])) {
            for (const row of rows) this.timed(this.xyz,row,now);
            return;
        }
        const arrival = this.relative(now, rows.length * 1000 / this.motionHz);
        // A full FIFO on connect can predate START. Exclude the estimated
        // pre-session prefix from display only; the recorder already has it.
        // BLE can deliver both first packets together. Never trim a normal
        // batch based on the shorter signal packet's arrival interval.
        const keep = Math.ceil(Math.max(RESERVE, arrival - this.start) * this.motionHz / 1000);
        const begin = this.xyz.end <= this.start ? Math.max(0, rows.length - keep) : 0;
        for (let i = begin; i < rows.length; i++) {
            this.xyz.append(rows[i], arrival, this.start, rows.length - begin, i === rows.length - 1);
        }
    }

    advance(now: number) {
        if (this.origin === undefined) return;
        const time = now - this.origin;
        const available = Math.min(this.emg.end, this.xyz.end);
        // A late packet holds both cursors briefly. A missing stream cannot
        // freeze the other; an outage is left blank, never filled with a repeat.
        const until = Math.min(time - RESERVE, Math.max(available, time - DEADLINE));
        // Keep wall time moving during a live buffered stall. Late real samples
        // backfill their slots; a missing packet does not advance the sample clock.
        const limit = this.emg.buffered ? until : Math.min(until, Math.max(this.emg.end, this.xyz.end));
        this.cursor = Math.max(this.cursor, limit);
    }

    pause() {
        this.origin = undefined;
        this.rebase = true;
        this.start = this.cursor = Math.max(this.cursor, this.emg.end, this.xyz.end);
        this.emg.interrupt(); this.xyz.interrupt();
    }

    view(duration: number, snapshot: number) {
        const completed = Math.floor(this.cursor / duration);
        const from = (completed - snapshot) * duration;
        const end = snapshot ? from + duration : this.cursor;
        const tail = end - duration + duration / 100;
        const previous = !snapshot && from > 0 && tail < from;
        return {
            from, end, completed,
            signal: this.emg.range(from, end), motion: this.xyz.range(from, end),
            oldSignal: previous ? this.emg.range(tail, from) : [],
            oldMotion: previous ? this.xyz.range(tail, from) : [],
        };
    }
}
