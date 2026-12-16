export const INFO_UUID = 'ccda99dc-7cc6-458e-ab71-55c54d749303';

export function parseBandInfo(d: DataView) {
    if (d.byteLength !== 20) throw Error('Invalid Band INFO length');
    const word = (offset: number) => d.getUint16(offset, true);
    let crc = 0xffff;
    for (let i = 0; i < 18; i++) {
        crc ^= d.getUint8(i) << 8;
        for (let j = 0; j < 8; j++) crc = ((crc << 1) ^ (crc & 0x8000 ? 0x1021 : 0)) & 0xffff;
    }
    if (word(18) !== crc) throw Error('Band INFO checksum failed');
    const flags = d.getUint8(3), signal = word(8), xyz = word(10), mask = word(16);
    // This pilot decodes only the existing 12-bit Band packet layouts.
    if (word(0) !== 0x4843 || d.getUint8(2) !== 1 || word(4) !== 2 || word(6) !== 1 ||
        (flags & ~17) || d.getUint8(12) !== 12 || d.getUint8(13) !== 2 ||
        signal < 1 || signal > 2000 || (xyz !== 0 && xyz !== 100) || !!xyz !== !!(flags & 1) ||
        word(14) !== mask || (mask !== 7 && mask !== 63)) throw Error('Unsupported Band INFO profile');
    return { channels: mask === 7 ? 3 : 6, signal, xyz, running: !!(flags & 16) };
}

export async function readBandInfo(lookup: () => Promise<{ readValue(): Promise<DataView> }>) {
    let characteristic;
    try { characteristic = await lookup(); }
    catch (error) {
        if (error instanceof DOMException && error.name === 'NotFoundError') return null;
        throw error;
    }
    const info = parseBandInfo(await characteristic.readValue());
    if (info.running) throw Error('Band is already streaming');
    return info;
}
export const LINK_UUID = 'ccda99dc-7cc6-458e-ab71-55c54d749304';
export function parseLink(d: DataView) {
    if (d.byteLength !== 20 || d.getUint8(0) !== 1 || ![1,2].includes(d.getUint8(1)))
        throw Error('Unsupported link status');
    const u16 = (i: number) => d.getUint16(i, true);
    const db = (i: number) => d.getInt8(i) === 127 ? null : d.getInt8(i);
    return {
        stage: d.getUint8(1), tx: db(2), rssi: db(3), interval: u16(4)*1.25,
        timeout: u16(6)*10, mtu: u16(8), latency: d.getUint8(10), previous: d.getUint8(11),
        adc: u16(12), motion: u16(14), retries: u16(16), overflow: u16(18),
    };
}
export const QUEUES_UUID = 'ccda99dc-7cc6-458e-ab71-55c54d749305';
export function parseQueues(v: DataView) {
    const get = (i: number) => v.getUint16(i, true);
    if (v.byteLength !== 20 || get(0) !== 1 || !get(12) || !get(14) ||
        get(2) > get(12) || get(4) > get(14) || get(6) > get(12) || get(8) > get(14))
        throw Error('Invalid queue diagnostics');
    return {signal:get(2), motion:get(4), signalPeak:get(6), motionPeak:get(8),
        blocks:get(10), signalMax:get(12), motionMax:get(14), minHeap:v.getUint32(16,true)};
}
type Reader = { readValue(): Promise<DataView> };
// Per connection. Optional telemetry must not block START, tear down a stream,
// or imply that an old RSSI measurement is still current.
export class LinkMonitor {
    private reader?: Reader;
    private busy = false;
    private absent = false;
    private last = -Infinity;
    private reading: ReturnType<typeof parseLink> | null = null;
    private queueReader?: Reader;
    private noQueues = false;
    queues: ReturnType<typeof parseQueues> | null = null;
    async poll(lookup: () => Promise<Reader>, now: number, queueLookup?: () => Promise<Reader>) {
        if (this.busy || this.absent) return;
        this.busy = true;
        try {
            this.reader ??= await lookup();
            this.reading = parseLink(await this.reader.readValue());
            this.last = now;
            this.queues = null;
            if (this.reading.stage === 2 && queueLookup && !this.noQueues) {
                try {
                    this.queueReader ??= await queueLookup();
                    this.queues = parseQueues(await this.queueReader.readValue());
                } catch (e) {
                    if (!this.queueReader && e instanceof DOMException && e.name === 'NotFoundError') this.noQueues = true;
                }
            }
        } catch (e) {
            if (!this.reader && e instanceof DOMException && e.name === 'NotFoundError') this.absent = true;
            this.reading = null;
        } finally { this.busy = false; }
    }
    status(now: number) { return now - this.last <= 5000 ? this.reading : null; }
}
// Counter breaks are events, NOT exact missing-row totals: counters wrap at 256.
export class Delivery {
    private bytes = 0;
    private previous: Partial<Record<'signal' | 'motion', number>> = {};
    private breaks = { signal: 0, motion: 0, invalid: 0 };
    receive(stream: 'signal' | 'motion', frame: DataView, width: number) {
        if (width < 1 || !frame.byteLength || frame.byteLength % width) {
            this.breaks.invalid++;
            return true;
        }
        const before = this.breaks[stream];
        this.bytes += frame.byteLength;
        let prev = this.previous[stream];
        for (let i = 0; i < frame.byteLength; i += width) {
            const current = frame.getUint8(i);
            if (prev !== undefined && (prev + 1) % 256 !== current) this.breaks[stream]++;
            prev = current;
        }
        this.previous[stream] = prev;
        return this.breaks[stream] !== before;
    }
    window(seconds: number) {
        const bytesPerSecond = Math.round(this.bytes / seconds);
        this.bytes = 0;
        return {bytesPerSecond, ...this.breaks};
    }
}
export function describeLink(link: ReturnType<LinkMonitor['status']>, traffic: ReturnType<Delivery['window']> | null, xyz: boolean) {
    const parts: string[] = [];
    if (traffic) {
        parts.push(`${(traffic.bytesPerSecond / 1000).toFixed(2)} kB/s`,
            `Counter breaks: ${traffic.signal} signal` + (xyz ? ` / ${traffic.motion} XYZ` : ''));
        if (traffic.invalid) parts.push(`Invalid packets: ${traffic.invalid}`);
    }
    if (link) {
        parts.push(link.rssi === null ? 'Band RSSI unavailable' : `Band RSSI ${link.rssi} dBm`,
            link.tx === null ? 'TX unverified' : `TX ${link.tx > 0 ? '+' : ''}${link.tx} dBm`);
        if (link.interval) parts.push(`Interval ${link.interval} ms`);
        if (link.timeout) parts.push(`Timeout ${link.timeout} ms`);
        if (link.mtu) parts.push(`MTU ${link.mtu}`);
        if (link.latency !== 255) parts.push(`Latency ${link.latency} events`);
        if (link.previous) parts.push(`Previous disconnect 0x${link.previous.toString(16).padStart(2,'0')}`);
        if (link.stage === 2) {
            const count = (n: number) => n === 65535 ? '65535+' : String(n);
            parts.push(`Dropped rows: ${count(link.adc)} signal / ${count(link.motion)} XYZ`,
                `Submit failures: ${count(link.retries)}`, `Hardware overflows: ${count(link.overflow)}`);
        }
    }
    return parts.join(' · ');
}
// v0.2 Band transport binding: ATT already preserves packet boundaries. Keep
// the 20-byte INFO unchanged; a distinct characteristic advertises opt-in.
export const SESSION_UUID = 'ccda99dc-7cc6-458e-ab71-55c54d749307';
export type BandTime = {seq:number; us:number; flags:number; elapsed:number};
type Sample = BandTime & {values:number[]};
export async function sessionCharacteristic<T extends EventTarget & {readValue():Promise<DataView>;startNotifications():Promise<unknown>;stopNotifications():Promise<unknown>}>(find:()=>Promise<T>) {
    let ch:T;
    try {ch=await find();} catch (e) {
        if (e instanceof DOMException && e.name==='NotFoundError') return null;
        throw e;
    }
    const capability = new TextDecoder().decode(await ch.readValue());
    if (capability === 'CDP1') return null; // explicit MTU fallback before START
    if (capability !== 'CDP2') throw Error('Invalid Band capability');
    return ch;
}
export class BandSession {
    private next = [0,0,0];
    private clock = 0;
    private start = 0;
    private dropped = [0,0];
    started = false;
    ended = false;
    constructor(readonly tag:number, private channels:number, private signal:number, private motion:number) {}
    decode(frame:DataView) {
        if (frame.byteLength < 2) throw Error('Short packet');
        if (frame.getUint8(1)!==this.tag) return null;
        if (this.ended || frame.byteLength < 11) throw Error('Invalid session');
        const type=frame.getUint8(0), seq=frame.getUint32(2,true), us=frame.getUint32(6,true), flags=frame.getUint8(10);
        const rows: Sample[]=[];
        if (flags & ~63) throw Error('Unknown flags');
        if (type===3) {
            if (frame.byteLength!==19 || (flags & 32 && flags & 24)) throw Error('Invalid status');
            if (!this.started) {
                if (!(flags&16)) throw Error('No start acknowledgment');
                this.start=this.clock=us; this.started=true;
            } else {
                if (flags&16) throw Error('Duplicate start');
                this.clock+=(us-(this.clock>>>0))|0;
            }
            this.ended=!!(flags&8);
            const counts=[frame.getUint16(15,true),frame.getUint16(17,true)];
            const gap=!!(flags&5) || counts.some((n,i)=>n!==this.dropped[i]) ||
                ((this.ended || !!(flags&32)) && (seq!==this.next[1] || frame.getUint32(11,true)!==this.next[2]));
            this.dropped=counts;
            return {type,rows,gap,marker:!!(flags&32)};
        }
        if (!this.started || (type!==1 && type!==2) || (type===2 && !this.motion) || flags&56) throw Error('Unexpected data');
        const width=2*(type===1?this.channels:3), count=(frame.byteLength-11)/width;
        if (!Number.isInteger(count) || !count || frame.byteLength>514) throw Error('Truncated row');
        const delta=(seq-this.next[type])>>>0;
        if (delta>=0x80000000) return null; // old or duplicate packet
        const gap=delta>0 || !!(flags&5);
        // Status anchors each device counter wrap. A buffered stream may be
        // older than the most recent status, so use a signed relative offset.
        const base=this.clock+((us-(this.clock>>>0))|0)-this.start;
        for(let i=0;i<count;i++) {
            const values:number[]=[];
            for(let j=0;j<width;j+=2) {
                const offset=11+i*width+j;
                const code=type===1 ? frame.getUint16(offset) : frame.getInt16(offset);
                if (type===1 && code>4095) throw Error('ADC out of range');
                values.push(code);
            }
            const offset=Math.round(i*1e6/(type===1?this.signal:this.motion));
            rows.push({seq:(seq+i)>>>0,us:(us+offset)>>>0,elapsed:(base+offset)/1000,flags:i?flags&2:flags|(gap?1:0),values});
        }
        this.next[type]=(seq+count)>>>0;
        return {type,rows,gap,marker:!!(flags&32)};
    }
}
