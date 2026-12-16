import test from 'node:test';
import assert from 'node:assert/strict';
import { BandTimeline } from '../src/components/bandTimeline';

test('coalesced first packets at 1000 SPS do not truncate a normal XYZ batch', () => {
    const t = new BandTimeline(1000,100);
    for (let i=0;i<20;i++) t.signal([i,i],50,20,i===19);
    t.motion(Array.from({length:5},(_,i)=>[i,i,0,0]),50);
    t.advance(300);
    assert.deepEqual(t.view(4000,0).motion.map(p=>p.row[1]),[0,1,2,3,4]);
});

function replay(delay = 0, skip = false, motionHz = 100, seconds = 12, fps = 60) {
    const t = new BandTimeline(500, 100);
    let s = 0, m = 0, previous = -1;
    for (let frame = 0; frame <= seconds * fps; frame++) {
        const now = frame * 1000 / fps;
        while (s < seconds*500 && (s+20)*2 <= now) {
            const arrival = (s+20)*2;
            for (let i=0;i<20;i++,s++) t.signal([s%256,s],arrival,20,i===19);
        }
        while (m < seconds*motionHz && (m+5)*1000/motionHz + (m === 50 ? delay : 0) <= now) {
            const start = m;
            m += 5;
            if (skip && start===140) continue;
            t.motion(Array.from({length:5},(_,i)=>[(start+i)%256,start+i,0,0]),m*1000/motionHz+(start===50?delay:0));
        }
        t.advance(now);
        assert.ok(t.cursor >= previous);
        previous = t.cursor;
    }
    t.advance(seconds*1000+200);
    return t;
}

for(const fps of [30,60,120]) for(const delay of [0,44]) {
    test(`native Band sweeps at ${fps} fps and ${delay} ms notification delay`,()=>{
        const t = replay(delay,false,100,12,fps);
        for(const n of [1,2,3]) {
            const {signal,motion} = t.view(4000,n);
            assert.equal(signal.length,2000);
            assert.equal(motion.length,400);
            assert.equal(signal[0].row[1],(3-n)*2000);
            assert.equal(motion[0].row[1],(3-n)*400);
            assert.ok(!motion.some(v=>v.gap));
        }
    });
}
test('lost notification is not bridged or replaced with repeated readings',()=>{
    const {motion,signal}=replay(0,true).view(4000,3);
    assert.equal(signal.length,2000);
    assert.equal(motion.length,395);
    assert.deepEqual(motion.filter(v=>v.gap).map(v=>v.row[1]),[145]);
});
test('motion outage does not freeze signal or draw stale motion',()=>{
    const t=new BandTimeline(500,100);
    t.motion([[0,10,1,2]],10);
    for(let s=0;s<1000;s++) t.signal([s%256,s],2*(s+1));
    t.advance(2200);
    const live=t.view(4000,0);
    assert.equal(live.signal.length,1000);
    assert.equal(live.motion.length,1);
    t.motion([[1,12,1,2]],2300);
    t.advance(2500);
    assert.ok(t.view(4000,0).motion.at(-1)?.gap);
});
test('motion clock drift is bounded without resampling stored points',()=>{
    for(const hz of [99,101.25]) {
        const timeline=replay(0,false,hz,120);
        const view=timeline.view(4000,1);
        assert.ok(view.motion.length>375);
        assert.ok(!view.motion.some(p=>p.gap));
        assert.ok(Math.abs(view.motion.at(-1)!.time-120000)<100);
    }
});
test('pause preserves both histories, resume breaks the trace, long idle does not move the axis',()=>{
    const t=replay();
    const old=t.view(4000,1);
    t.pause(); t.advance(60000);
    assert.deepEqual(t.view(4000,1),old);
    t.signal([93,88],60040);t.motion([[15,999,0,0]],60050);t.advance(60300);
    assert.ok(t.cursor<12500);
    assert.ok(t.view(4000,0).signal.at(-1)?.gap);
    assert.ok(t.view(4000,0).motion.at(-1)?.gap);
});
test('buffered continuous packets after a stall keep their original estimated slots, not a second delay',()=>{
    const t=new BandTimeline(500,100); t.buffered = true;
    for(let s=0;s<4000;s+=20){
        const arrival=s<500?(s+20)*2:Math.max(4000+(s-500), (s+20)*2);
        for(let i=0;i<20;i++)t.signal([(s+i)%256,s+i],arrival,20,i===19);
        t.advance(arrival);
    }
    t.advance(8300);
    const v=t.view(4000,1);
    assert.equal(v.signal.length,2000);assert.equal(v.signal[0].row[1],2000);
    assert.equal(v.signal.at(-1)!.row[1],3999);
});

test('device time places late XYZ against ADC without using arrival order or hiding 256 missing samples',()=>{
    const t=new BandTimeline(500,100);
    const mark=(n:number,elapsed:number,flags=2)=>Object.assign([n,1,2,3],{deviceTime:{elapsed,flags}});
    t.signal(mark(0,4),1000,1); t.signal(mark(1,518,3),1550,1);
    t.motion([mark(0,9),mark(1,19)],1800); t.advance(2200);
    const v=t.view(4000,0);
    assert.deepEqual(v.signal.map(x=>x.time),[4,518]);assert.equal(v.signal[1].gap,true);
    assert.deepEqual(v.motion.map(x=>x.time),[9,19]);
    t.pause();t.signal(mark(2,50000),51000,1);t.advance(51200);
    const resumed=t.view(4000,0).signal.at(-1)!;assert.ok(resumed.time<1500 && resumed.gap);
});
