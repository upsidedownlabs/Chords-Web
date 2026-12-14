// Optional integration test: install playwright-core separately, set NODE_PATH
// to its node_modules and CHROME_BIN to a local Chrome executable.
const { chromium } = require('playwright-core');
const { buildSync } = require('esbuild');
const assert = require('node:assert/strict');

const bundle = buildSync({ bundle: true, write: false, stdin: {
    resolveDir: process.cwd(), loader: 'jsx', contents: `
    import React from 'react';
    import { createRoot } from 'react-dom/client';
    import { flushSync } from 'react-dom';
    import { ThemeProvider, useTheme } from 'next-themes';
    import { WebglPlot } from 'webgl-plot';
    import FFT from './src/components/FFT';
    import ECG from './src/components/ECG';
    import RepForge from './src/components/RepForge';
    const plots = { FFT, ECG, RepForge };
    const ref = React.createRef(), pauseRef = {current:true}, snapShotRef = {current:[]};
    const root = createRoot(document.querySelector('div'));
    const text = CanvasRenderingContext2D.prototype.fillText;
    CanvasRenderingContext2D.prototype.fillText = function (value, ...args) {
        if (/^\\d+\\.\\d{3}$/.test(value)) window.magnitude = Number(value);
        return text.call(this, value, ...args);
    };
    const update = WebglPlot.prototype.update;
    WebglPlot.prototype.update = function () {
        window.lines = this.linesData;
        window.drawWidth = this.webgl.canvas.width;
        return update.call(this);
    };
    function Plot({name, snapshot, rate, seconds}) {
        window.changeTheme = useTheme().setTheme;
        const Component = plots[name];
        return <Component ref={ref} currentSamplingRate={rate} timeBase={seconds} Zoom={1}
            selectedChannels={[1]} selectedChannel={1} currentSnapshot={snapshot}
            pauseRef={pauseRef} snapShotRef={snapShotRef}/>;
    }
    window.render = (name, snapshot=0, rate=125, seconds=1) => flushSync(() => root.render(
        <ThemeProvider defaultTheme="light"><Plot {...{name,snapshot,rate,seconds}} /></ThemeProvider>));
    window.feed = (start, count) => {
        pauseRef.current = true;
        for(let i=start; i<start+count; i++) ref.current.updateData([i%256, i+1]);
    };
    window.sample = row => ref.current.updateData(row);
    window.beats = rate => {
        for (let i=0; i<rate*12; i++) ref.current.updateData([i%256, (i%rate===0) ? 1 : 0]);
    };
    window.pause = () => pauseRef.current = false;
    window.inspect = () => [snapShotRef.current.filter(Boolean).length,
        ...[0,9,10,50].map(i=>lines[0].getY(i)), lines[1]?.getY(0)];
    window.frames = () => new Promise(resolve => requestAnimationFrame(()=>requestAnimationFrame(()=>resolve())));
    `,
}}).outputFiles[0].text;

(async () => {
    const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN, args:['--enable-unsafe-swiftshader'] });
    try {
        for (const name of ['FFT','RepForge','ECG']) {
            const page = await browser.newPage();
            page.on('pageerror', err => { console.error(err); process.exitCode = 1; });
            await page.route('http://localhost/**', route => route.fulfill({contentType:'text/html',body:'<style>div,main{height:200px}</style><div></div>'}));
            await page.goto('http://localhost/');
            await page.addScriptTag({content:bundle});
            const result = await page.evaluate(async name => {
                render(name); await frames();
                feed(0,260); await frames();
                const live = inspect();
                pause(); render(name,2); await frames();
                const rewind = inspect();
                document.body.style.width='600px'; window.dispatchEvent(new Event('resize')); await frames();
                const resized = inspect(), width = drawWidth;
                changeTheme('dark'); await frames(); await frames();
                const themed = inspect();
                render(name); await frames();
                const restored = inspect();
                render(name,2); await frames();
                feed(260,1); render(name); await frames();
                const resumed = inspect();
                return {width,live,rewind,resized,themed,restored,resumed};
            }, name);
            console.log(name, result);
            try {
                assert.deepEqual(result.live.slice(0,5), [2,251,260,NaN,176]);
                assert.deepEqual(result.rewind.slice(0,5), [2,1,10,11,51]);
                assert.deepEqual(result.resized, result.rewind);
                assert.equal(result.width, name==='RepForge' ? 567 : 600);
                assert.deepEqual(result.themed, result.rewind);
                assert.deepEqual(result.restored, result.live);
                assert.deepEqual(result.resumed.slice(0,5), [2,251,260,261,176]);
                if(name==='RepForge') assert.equal(result.rewind[5], 1/16);
            } catch (err) { console.error(err.message); process.exitCode = 1; }
            if (name === 'FFT') {
                const magnitudes = await page.evaluate(async () => {
                    const values = [];
                    for (const rate of [256, 125.5, 500, 123]) {
                        render('FFT',0,rate); await frames();
                        window.magnitude = null;
                        feed(0,Math.ceil(rate*5)); await frames();
                        values.push(window.magnitude);
                    }
                    return values;
                });
                console.log('FFT magnitudes after rate changes', magnitudes);
                assert.ok(magnitudes.every(value => value > 1));
            }
            if (name === 'ECG') {
                const rates = await page.evaluate(async () => {
                    const results = [];
                    for (const rate of [250, 500, 1000]) {
                        render('ECG',0,rate); await frames();
                        beats(rate); await frames();
                        results.push(document.querySelector('span').textContent);
                        render('ECG',0,rate,4); await frames();
                        results.push(document.querySelector('span').textContent);
                    }
                    return results;
                });
                console.log('BPM before/after time base',rates);
                const interrupted = await page.evaluate(async () => {
                    render('ECG',0,500); await frames();
                    beats(500); await frames();
                    const bpm = () => document.querySelector('span').textContent;
                    const before = bpm();
                    for (let i=6000; i<6650; i++) {
                        if (i<6200 || i>=6250) sample([i%256, +(i%500===0)]);
                    }
                    await frames();
                    const during = bpm();
                    for (let i=6650; i<13000; i++) sample([i%256, +(i%500===0)]);
                    await frames();
                    return [before,during,bpm()];
                });
                assert.deepEqual(interrupted,['60','--','60']);
                assert.ok(rates.every(bpm => bpm==='60'));
            }
            const sizes = await page.evaluate(async name => {
                const counts = [];
                for (const rate of [0, 0.1, NaN, Infinity, Number.MAX_VALUE]) {
                    render(name,0,rate); await frames();
                    feed(0,1); await frames();
                    counts.push(lines[0].numPoints);
                }
                return counts;
            }, name);
            assert.deepEqual(sizes,[500,1,500,500,500]);
            await page.close();
        }
    } finally { await browser.close(); }
})();
