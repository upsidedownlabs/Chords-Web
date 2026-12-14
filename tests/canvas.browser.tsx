// Browser probe (run from repo root; open index.html in Chromium with WebGL):
// npx esbuild tests/canvas.browser.tsx --bundle --minify --outfile=app.js
// index.html: <body><script src="app.js"></script>  (title reports PASS or the failure)
import React from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { ThemeProvider } from "next-themes";
import { WebglPlot, type WebglLine } from "webgl-plot";
import Canvas from "../src/components/Canvas";

const root = createRoot(document.body.appendChild(document.createElement("div")));
const pauseRef = { current: true };
const snapShotRef = { current: Array(6).fill(false) };
const ref = React.createRef<{ updateData(row: number[]): void }>();
let channels = [1];
const render = (rate: number, pending: boolean, snapshot = 0, zoom = 1) => flushSync(() => {
    root.render(<ThemeProvider defaultTheme="light">
        <Canvas ref={ref} pauseRef={pauseRef} snapShotRef={snapShotRef}
            currentSamplingRate={rate} ratePending={pending} currentSnapshot={snapshot}
            isDisplay={pauseRef.current} selectedChannels={channels} Zoom={zoom} />
    </ThemeProvider>);
});

let plot: WebglPlot;
const update = WebglPlot.prototype.update;
WebglPlot.prototype.update = function () {
    plot = this;
    update.call(this);
};
function check(ok: boolean, label: string) {
    if (!ok) throw new Error(label);
}

const nextFrame = () => new Promise(resolve => requestAnimationFrame(resolve));
async function probe() {
    render(125, true);
    const original = document.querySelector("canvas");
    const line = () => plot.linesData[0] as WebglLine;
    check(line().webglNumPoints === 500, "initial scale");
    render(512, true);
    check(line().webglNumPoints === 2048, "cached rate during revalidation");
    render(125, true);
    ref.current!.updateData([0, 0.5]);
    await nextFrame();
    // A single point has no line segment. Read back the actual WebGL marker.
    const gl = original!.getContext("webgl")!;
    const pixel = new Uint8Array(4);
    plot!.update();
    gl.readPixels(0, Math.floor(original!.height * 0.75), 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
    check(pixel[3] > 0, "first sample marker pixel");
    for (let i = 1; i < 2050; i++) ref.current!.updateData([i % 256, i === 500 ? -1 : 0.5]);
    check(line().webglNumPoints === 2050 && line().getY(500) === -1, "provisional peak");
    check(Math.abs(line().getX(1025) * line().scaleX + line().offsetX) < 1e-6, "squeezed X scale");
    check(line().getY(0) === 0.5 && line().getY(2049) === 0.5, "both edges retained");
    render(500, false);
    check(document.querySelector("canvas") === original, "context reused");
    check(line().webglNumPoints === 2000 && line().getY(500) === -1, "late lock");
    check(Number.isNaN(line().getY(50)) && Number.isNaN(line().getY(69)) &&
        line().getY(70) === 0.5, "one percent cursor gap");
    const marker = plot!.surfaces[0];
    check(marker.visible && Math.abs(marker.xy[0] + 1 - 2 * 49 / 2000) < 0.01, "marker follows locked scale");
    ref.current!.updateData([2050 % 256, 0.25]);
    check(line().getY(50) === 0.25, "next live row");
    pauseRef.current = false;
    render(500, false, 1, 2);
    document.querySelector("main")!.style.width = "432px";
    // Stand in for Tailwind's w-full; ResizeObserver runs after layout.
    document.querySelector("canvas")!.style.width = "100%";
    await nextFrame();
    await nextFrame();
    check(document.querySelector("canvas")!.width === 432, "canvas resized");
    check(line().getY(50) === 0.5 && line().getY(500) === -1, "paused snapshot on resize");
    const beforeTheme = line();
    flushSync(() => { window.dispatchEvent(new StorageEvent("storage", { key: "theme", newValue: "dark" })); });
    check(line() !== beforeTheme && line().getY(500) === -1, "paused snapshot on theme change");
    render(1000, false, 1);
    check(line().getY(500) === -1, "removed snapshot falls back to retained live rows");
    render(500, false, 0, 3);
    check(line().getY(50) === 0.25 && plot!.gScaleY === 3, "paused zoom");
    render(1000, false);
    check(line().getY(2050) === 0.25 && Number.isNaN(line().getY(2051)), "no zero fill");
    pauseRef.current = true;
    render(125, true);
    for (let i = 2051; i < 25000; i++) ref.current!.updateData([i % 256, 0.75]);
    check(line().webglNumPoints <= 24000, "bounded if detection never resolves");
    render(1000, false);
    check(line().getY(999) === 0.75 && snapShotRef.current[4], "five windows after timeout");
    for (const rate of [333, 512, 1000]) {
        // Start a new trace, preview after 600 ms, then lock near two seconds.
        channels = [channels[0] === 1 ? 2 : 1];
        render(125, true);
        for (let i = 0; i < 4 * rate; i++) {
            if (i === Math.ceil(0.6 * rate)) render(rate, true);
            if (i === 2 * rate) render(rate, false);
            const y = i === 0 ? -0.5 : 0.5;
            ref.current!.updateData([i % 256, y, y]);
            check(line().getY(0) === -0.5, `no early wrap at ${rate} SPS`);
        }
        check(line().webglNumPoints === 4 * rate && snapShotRef.current[0], `four-second snapshot at ${rate} SPS`);
        ref.current!.updateData([(4 * rate) % 256, 0.25, 0.25]);
        check(line().getY(0) === 0.25 && Number.isNaN(line().getY(1)), `wrap at ${rate} SPS`);
    }
    document.title = "PASS";
}
probe().catch(error => { document.title = String(error); });
