import {test} from 'node:test';
import assert from 'node:assert/strict';
import {parseBandInfo, readBandInfo} from '../src/components/bandInfo';
const bytes = Buffer.from('4348010102000100f40164000c023f003f0087ef','hex');
const view = (b: Buffer) => new DataView(b.buffer,b.byteOffset,b.byteLength);
test('Band: decode a 6CH descriptor, reject every single-bit corruption', () => {
    const info = parseBandInfo(view(bytes));
    assert.deepEqual([info.channels, info.signal, info.xyz], [6,500,100]);
    for(let bit=0;bit<160;bit++) {
        const bad=Buffer.from(bytes); bad[bit>>3]^=1<<(bit%8);
        assert.throws(()=>parseBandInfo(view(bad)));
    }
    assert.throws(()=>parseBandInfo(view(bytes.subarray(1))));
});
test('legacy only on absent characteristic; read failure cannot silently fall back',async()=>{
    assert.equal(await readBandInfo(async()=>{throw new DOMException('absent','NotFoundError');}),null);
    await assert.rejects(readBandInfo(async()=>({readValue:async()=>{throw new DOMException('lost','NotFoundError');}})));
    await assert.rejects(readBandInfo(async()=>{throw new Error('network');}));
});
import { parseLink } from '../src/components/bandInfo';
const link = Buffer.from([1,1,9,179,12,0,44,1,244,1,0,8,0,0,0,0,0,0,0,0]);
test('radio reports applied settings, not requested or stale ones',()=>{
    const sample = parseLink(view(link));
    assert.deepEqual([sample.tx, sample.rssi, sample.interval, sample.timeout, sample.mtu, sample.previous],[9,-77,15,3000,500,8]);
    const bad=Buffer.from(link); bad[2]=bad[3]=127;
    assert.equal(parseLink(view(bad)).tx,null);
    assert.equal(parseLink(view(bad)).rssi,null);
    bad[0]=2; assert.throws(()=>parseLink(view(bad)));
    assert.throws(()=>parseLink(view(link.subarray(0,19))));
});
import { LinkMonitor } from '../src/components/bandInfo';
test('link reads never overlap, survive a transient failure, discard stale results', async()=>{
    const m = new LinkMonitor(); let calls=0;
    const get=async()=>({readValue:async()=>{if(++calls===1)throw Error('busy');return view(link);}});
    await Promise.all([m.poll(get,1000),m.poll(get,1000)]);
    assert.equal(calls,1); assert.equal(m.status(1000),null);
    await m.poll(get,3000); assert.equal(m.status(3000)?.tx,9);
    assert.equal(m.status(9000),null);
});
test('old Band firmware does not incur repeated GATT discovery',async()=>{
    const m = new LinkMonitor(); let tries=0;
    const absent=async()=>{tries++; throw new DOMException('legacy','NotFoundError');};
    await m.poll(absent,1000); await m.poll(absent,3000); assert.equal(tries,1);
});
import { Delivery } from '../src/components/bandInfo';
test('count bytes and counter breaks across packets without confusing wrap or duplicates with lost rows',()=>{
    const d=new Delivery();
    for(const [stream,start] of [['signal',254],['motion',44],['signal',0],['motion',48],['signal',1]] as const){
        const frame=new DataView(new ArrayBuffer(14)); frame.setUint8(0,start);frame.setUint8(7,start+1);
        d.receive(stream,frame,7);
    }
    assert.deepEqual(d.window(2),{bytesPerSecond:35,signal:1,motion:1,invalid:0});
    d.receive('motion',new DataView(new ArrayBuffer(5)),7);
    assert.deepEqual(d.window(1),{bytesPerSecond:0,signal:1,motion:1,invalid:1});
});
import {parseQueues} from '../src/components/bandInfo';
test('queue pressure frame carries both depths, high water and minimum heap',()=>{
    const raw=view(Buffer.from([1,0,220,5,44,1,221,5,45,1,2,0,208,7,144,1,0,0,1,0]));
    assert.deepEqual(parseQueues(raw),{signal:1500,motion:300,signalPeak:1501,motionPeak:301,blocks:2,signalMax:2000,motionMax:400,minHeap:65536});
    raw.setUint16(2,2001,true);assert.throws(()=>parseQueues(raw));
});
