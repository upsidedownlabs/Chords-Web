import test from 'node:test';
import assert from 'node:assert/strict';
import {BandSession,sessionCharacteristic} from '../src/components/bandInfo';
function frame(kind:number,seq=0,us=0,flags=2,rows=1,tag=44){
 const d=new DataView(new ArrayBuffer(kind===3?19:11+6*rows));d.setUint8(0,kind);d.setUint8(1,tag);d.setUint32(2,seq,true);d.setUint32(6,us,true);d.setUint8(10,flags);return d;
}
const start=()=>{const s=new BandSession(44,3,500,100);s.decode(frame(3,0,0xfffffff0,16));return s};
test('late session, unacknowledged data and malformed packets cannot enter a recording',()=>{
 const s=new BandSession(44,3,500,100);assert.equal(s.decode(frame(1,0,0,2,1,45)),null);assert.throws(()=>s.decode(frame(1)));s.decode(frame(3,0,0,16));assert.throws(()=>s.decode(frame(1,0,0,2,0)));assert.throws(()=>s.decode(frame(9)));assert.throws(()=>s.decode(frame(1,0,0,128)));
});
test('independent 32-bit sequences detect a whole 8-bit wrap of loss; time unwraps across both streams',()=>{
 const s=start();const a=s.decode(frame(1,0,0xfffffff8,2,2))!;assert.equal(a.rows.length,2);assert.equal(a.rows[1].us,1992);assert.equal(a.rows[1].elapsed,2.008);
 const b=frame(2,0,10000);b.setInt16(11,-100);const xyz=s.decode(b)!;assert.equal(xyz.rows[0].values[0],-100);assert.equal(xyz.gap,false);
 const g=s.decode(frame(1,258,516000))!;assert.equal(g.gap,true);assert.equal(g.rows[0].seq,258);assert.equal(s.decode(frame(1,258,516000)),null);
});
test('status drops latch, repeated status is not a new loss, final is terminal',()=>{
 const s=start();const d=frame(3,4,400,0);d.setUint16(15,3,true);assert.equal(s.decode(d)?.gap,true);assert.equal(s.decode(d)?.gap,false);s.decode(frame(3,4,600,8));assert.throws(()=>s.decode(frame(1)));
});
test('a recording boundary reconciles both producer counts without ending the stream',()=>{
 const s=start();s.decode(frame(1,0,30));s.decode(frame(2,0,40));
 const marker=frame(3,1,60,32); marker.setUint32(11,1,true);
 assert.equal(s.decode(marker)?.gap,false);assert.equal(s.ended,false);
 marker.setUint32(11,2,true);assert.ok(s.decode(marker)?.gap);
 assert.ok(s.decode(frame(1,1,2030)));
});
test('explicit legacy-only MTU indication is accepted before START; other values reject',async()=>{
 const read=(v:string)=>sessionCharacteristic(async()=>Object.assign(new EventTarget(),{
  readValue:async()=>new DataView(new TextEncoder().encode(v).buffer),startNotifications:async()=>{},stopNotifications:async()=>{}
 }));
 assert.equal(await read('CDP1'),null);await assert.rejects(read('junk'));assert.ok(await read('CDP2'));
});
