// NODE_PATH=/path/to/playwright-core/node_modules CHROME_BIN=/path/to/chrome node tests/primaryStartup.browser.cjs
const assert = require('node:assert/strict');
const { chromium } = require('playwright-core');
const { build } = require('esbuild');

// Replace device controls and unrelated views, but exercise the actual DataPass
// mount boundary, Canvas, Sweep, AccelClock and WebGL in React Strict Mode.
async function run() {
    const bundle = await build({ bundle: true, write: false, stdin: {
        resolveDir: process.cwd(), loader: 'jsx', contents: `
        import React from 'react';
        import { createRoot } from 'react-dom/client';
        import { flushSync } from 'react-dom';
        import { WebglPlot } from 'webgl-plot';
        import DataPass from './src/components/DataPass';
        import { Sweep } from './src/components/plotTiming';
        window.primarySweep = Sweep;
        const plots = window.tracePlots = {};
        const update = WebglPlot.prototype.update;
        WebglPlot.prototype.update = function () {
            plots[this.webgl.canvas.id || 'imu'] = this;
            update.call(this);
        };
        flushSync(() => createRoot(document.querySelector('div')).render(<React.StrictMode><DataPass /></React.StrictMode>));
        window.start = async (first) => {
            const source = window.controls;
            source.setCurrentSamplingRate(125);
            source.setRatePending(true);
            source.accelstream([[0, 16384, 0, 0], [1, 8192, 0, 0]]);
            source.datastream([0, first]);
            source.datastream([1, -0.125]);
            // Simulate a pending START write; no Canvas ref yet.
            await new Promise(resolve => setTimeout(resolve, 60));
            source.accelstream([[2, 0, 0, 0]]);
            source.datastream([2, 0.25]);
            flushSync(() => {
                source.Accel(true);
                source.Connection(true);
            });
            source.datastream([3, 0.375]);
            await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
            const line = plots.canvas1.linesData[0];
            return [line.webglNumPoints, ...[0,1,2,3].map(i => line.getY(i)), plots.imu.linesData[0].getY(2)];
        };
        window.stop = () => flushSync(() => controls.Connection(false));`,
    }, plugins: [{ name: 'controls', setup(builder) {
        builder.onResolve({ filter: /^\.\/(Connection|Steps|Navbar|FFT|RepForge|ECG)$/ }, args =>
            ({ path: args.path, namespace: 'standin' }));
        builder.onLoad({ filter: /.*/, namespace: 'standin' }, args => ({ contents: args.path === './Connection'
            ? 'export default props => { window.controls = props; return null; }'
            : 'export default () => null;' }));
    } }] });
    const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN, args: ['--enable-unsafe-swiftshader'] });
    try {
        const page = await browser.newPage();
        page.on('pageerror', error => { console.error(error); process.exitCode = 1; });
        await page.route('http://localhost/**', route => route.fulfill({ contentType: 'text/html', body: '<style>main,div{height:200px}</style><div></div>' }));
        await page.goto('http://localhost/');
        const sweep = await build({ bundle: true, write: false, minify: true, entryPoints: ['tests/canvas.browser.tsx'] });
        await page.addScriptTag({ content: sweep.outputFiles[0].text });
        await page.waitForFunction(() => document.title !== '');
        assert.equal(await page.title(), 'PASS');
        console.log('PASS: provisional scale, rate lock, wrap gap, pause, resize, zoom, theme and history');
        await page.reload();
        await page.addScriptTag({ content: bundle.outputFiles[0].text });
        for (const first of [0.5, -0.5]) {
            await page.evaluate(() => {
                // A failed setup can produce both streams without ever mounting.
                controls.datastream([255, 1]);
                controls.accelstream([[255, -32768, 0, 0]]);
                controls.resetPendingPlot();
            });
            assert.deepEqual(await page.evaluate(value => start(value), first), [500, first, -0.125, 0.25, 0.375, 0.5]);
            await page.evaluate(() => stop());
        }
        const band = await page.evaluate(async () => {
            const c = window.controls;
            c.setCurrentSamplingRate(500); c.setRatePending(false); c.setBandMotionRate(100);
            // Both packets arrive before START commits the StrictMode Canvas.
            for (let i = 0; i < 20; i++) c.datastream([i, i / 32], performance.now(), 20, i === 19);
            c.accelstream(Array.from({ length: 5 }, (_, i) => [i, i * 4096, 0, 0]));
            c.Accel(true); c.Connection(true);
            await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
            await new Promise(r => setTimeout(r, 350));
            return ['canvas1', 'imu'].map(k => {
                const line = window.tracePlots[k].linesData[0];
                return Array.from({ length: line.webglNumPoints }, (_, i) => line.getY(i));
            });
        });
        assert.deepEqual(band, [
            Array.from({ length: 20 }, (_, i) => i / 32),
            Array.from({ length: 5 }, (_, i) => i / 8),
        ]);
        const grids = await page.evaluate(() => Array.from(document.querySelectorAll('canvas')).map(c=>{
            const container=c.id?c.parentElement.parentElement:c.parentElement;
            return Array.from(container.firstElementChild.children).filter(l=>l.style.left).map(l=>[l.style.left,l.style.opacity]);
        }));
        assert.ok(grids[0].length>0);
        assert.deepEqual(grids.at(-1),grids[0], 'ACCEL and EMG must use the same time divisions and contrast');
        console.log('PASS: StrictMode retains queued Band EMG and XYZ vertices');
        await page.evaluate(() => { stop(); controls.setBandMotionRate(0); });
        await page.evaluate(() => {
            const proto = window.primarySweep.prototype;
            const original = proto.push;
            proto.push = function (row, ...args) {
                if (row[0] === 0) throw new Error('test: drawing first row failed');
                return original.call(this, row, ...args);
            };
        });
        assert.deepEqual((await page.evaluate(() => start(1))).slice(0, 4), [500, -0.125, 0.25, 0.375]);
        console.log('PASS: startup batches, reconnect, failed setup and display error isolation');
    } finally {
        await browser.close();
    }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
