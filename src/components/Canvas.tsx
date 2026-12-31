import React, {
    useEffectEvent,
    useLayoutEffect,
    useRef,
    useImperativeHandle,
    forwardRef,
} from "react";
import { useTheme } from "next-themes";
import { BitSelection } from "./DataPass";
import { type WebglPlot, ColorRGBA, WebglLine, WebglSquare } from "webgl-plot";
import { createWebglPlot } from "@/lib/webgl";
import { lightThemeColors, darkThemeColors, accelThemeColors } from "./Colors";

import { BandTimeline, type BandPoint } from "./bandTimeline";
import { Sweep, AccelClock, ACCEL_DISPLAY_RANGE_G, type ImuRow } from "./plotTiming";

interface CanvasProps {
    pauseRef: React.RefObject<boolean>;
    selectedBits?: BitSelection;
    isDisplay: boolean;
    canvasCount?: number;
    selectedChannels: number[];
    timeBase?: number;
    currentSamplingRate: number;
    ratePending?: boolean;
    advanceFrame?: (time: number) => void;
    Zoom: number;
    currentSnapshot: number;
    snapShotRef: React.MutableRefObject<boolean[]>;
    bandMotionRate?: number;
    bufferedBand?: boolean;
    accelEnabled?: boolean; // show the accelerometer panel (NPG Lite Band)
}

type PlotCanvas = { canvas: HTMLCanvasElement; plot: WebglPlot };
type SignalPlot = PlotCanvas & { line: WebglLine; marker: WebglSquare };

// Keep the line and its GL buffer attached. Only the draw count and the X
// transform change on most provisional ticks; grow CPU storage geometrically.
function fitLine(line: WebglLine, points: number) {
    if (line.numPoints < points) {
        const storage = new Float32Array(2 * Math.max(points, line.numPoints * 2));
        storage.set(line.xy);
        line.xy = storage;
        line.numPoints = storage.length / 2;
        for (let i = line.webglNumPoints; i < line.numPoints; i++) {
            line.setX(i, i);
            line.setY(i, NaN);
        }
    }
    line.webglNumPoints = points;
    line.scaleX = 2 / points;
    line.offsetX = -1;
}

// Render each acquired vertex at its timestamp. A separator breaks the line
// at a counter gap or wrap; no missing point is replaced by a held reading.
function paintTrack(line: WebglLine, live: BandPoint[], old: BandPoint[],
    from: number, span: number, channel: number, divisor = 1) {
    let n = 0;
    line.scaleX = 2 / span;
    line.offsetX = -1;
    const add = (x: number, y: number) => {
        if (n >= line.numPoints) {
            const grown = new Float32Array(line.xy.length * 2);
            grown.set(line.xy);
            line.xy = grown;
            line.numPoints = grown.length / 2;
        }
        line.setX(n, x);
        line.setY(n++, y);
    };
    const segment = (rows: BandPoint[], origin: number) => {
        for (let i = 0; i < rows.length; i++) {
            const point = rows[i];
            const x = point.time - origin;
            if (point.gap && i) add(x, NaN);
            add(x, point.row[channel] / divisor);
        }
    };
    segment(live, from);
    const head = n ? n - 1 : undefined;
    if (n && old.length) add(0, NaN);
    segment(old, from - span);
    line.webglNumPoints = n;
    return head;
}

const Canvas = forwardRef(
    (
        {
            pauseRef,
            isDisplay,
            timeBase = 4,
            currentSamplingRate,
            ratePending = false,
            advanceFrame,
            Zoom,
            selectedChannels,
            currentSnapshot,
            snapShotRef,
            accelEnabled = false,
            bandMotionRate = 0, bufferedBand = false,
        }: CanvasProps,
        ref
    ) => {
        // Use resolvedTheme, not theme: the app defaults to the "system"
        // setting, so `theme` stays the literal string "system" until the
        // user manually picks light/dark — every `theme === "dark"` check
        // below would then be false even on a dark system, leaving the
        // WebGL-drawn lines/grid in light colors against a dark page.
        const { resolvedTheme: theme } = useTheme();
        const canvasContainerRef = useRef<HTMLDivElement>(null);
        const accelContainerRef = useRef<HTMLDivElement>(null);
        const plots = useRef<SignalPlot[]>([]);
        const accelPlot = useRef<PlotCanvas | null>(null);
        const accelLinesRef = useRef<WebglLine[]>([]);
        const accelClock = useRef(new AccelClock(bandMotionRate));
        const sweep = useRef<Sweep | null>(null);
        const timeline = useRef<BandTimeline | null>(null);
        const paired = accelEnabled && bandMotionRate > 0 && currentSamplingRate > 0 && !ratePending;
        // The connection supplies the cold-start scale, cached hint or measured
        // rate. Pending means keep every row, not reset the scale to 125.
        const points = Math.max(2, Math.round(currentSamplingRate * timeBase));
        const channelKey = selectedChannels.join(",");
        const widestBleWindow = Math.max(points, Math.round(1000 * timeBase));

        const source = useRef({ channelKey, snapShotRef, accelEnabled, bandMotionRate, currentSamplingRate });
        useLayoutEffect(() => {
            // Strict Mode can replay mount effects after the parent has already
            // delivered startup rows. Only reset when the source really changes.
            const last = source.current;
            if (!paired) timeline.current = null;
            else if (!timeline.current || last.currentSamplingRate !== currentSamplingRate || last.bandMotionRate !== bandMotionRate) {
                timeline.current = new BandTimeline(currentSamplingRate, bandMotionRate);
            }
            if (!sweep.current || last.channelKey !== channelKey || last.snapShotRef !== snapShotRef) {
                sweep.current = new Sweep(points, snapShotRef.current, ratePending);
            } else {
                sweep.current.reframe(points, ratePending);
            }
            if (last.accelEnabled !== accelEnabled || last.bandMotionRate !== bandMotionRate) accelClock.current = new AccelClock(bandMotionRate);
            source.current = { channelKey, snapShotRef, accelEnabled, bandMotionRate, currentSamplingRate };
        }, [points, ratePending, channelKey, snapShotRef, accelEnabled, bandMotionRate, currentSamplingRate, paired]);
        useLayoutEffect(() => {
            if (timeline.current) timeline.current.buffered = bufferedBand;
        }, [paired, currentSamplingRate, bandMotionRate, bufferedBand]);

        const writePoint = (position: number, row?: number[]) => {
            plots.current.forEach(({ line }, i) => line.setY(position, row?.[i] ?? NaN));
            accelLinesRef.current.forEach((line, i) => line.setY(position, row?.[selectedChannels.length + i] ?? NaN));
        };

        const fitLines = (size: number) => {
            plots.current.forEach(({ line }) => fitLine(line, size));
            accelLinesRef.current.forEach(line => fitLine(line, size));
        };

        const repaint = () => {
            const live = sweep.current;
            if (!live) return;
            fitLines(live.points);
            const snapshot = !pauseRef.current && snapShotRef.current[currentSnapshot - 1]
                ? currentSnapshot : 0;
            for (let p = 0; p < live.points; p++) writePoint(p, live.at(snapshot, p));
        };

        useImperativeHandle(
            ref,
            () => ({
                updateData(data: number[], arrival = performance.now(), batch = 1, last = true) {
                    if (!pauseRef.current || currentSamplingRate <= 0) return;
                    if (timeline.current) return timeline.current.signal(data, arrival, batch, last);
                    const live = sweep.current;
                    if (!live) return;
                    live.push(data, selectedChannels,
                        () => accelEnabled ? accelClock.current.tick(currentSamplingRate, ratePending) : null,
                        (position, row) => {
                            if (live.expanding && position >= points) fitLines(live.points);
                            writePoint(position, row);
                            // Open the full gap on wrap; then advance its far edge.
                            if (position === 0) {
                                for (let i = 1; i < live.gapWidth; i++) writePoint(i);
                            }
                            if (position + live.gapWidth < live.points) writePoint(position + live.gapWidth);
                        });
                    // If detection stalls indefinitely, bound storage after a live
                    // window plus five snapshots at the highest supported BLE rate.
                    if (live.expanding && live.points >= 6 * widestBleWindow) {
                        live.reframe(widestBleWindow, false);
                        repaint();
                    }
                },
                updateAccel(rows: ImuRow[], arrival = performance.now()) {
                    if (!accelEnabled || !pauseRef.current || !rows.length) return;
                    if (timeline.current) return timeline.current.motion(rows, arrival);
                    const dropped = accelClock.current.receive(rows, arrival);
                    if (dropped) console.warn(`ACCEL plot skipped ${dropped} queued readings; raw recording unaffected`);
                },
            })
        );

        // Match both plots in screen pixels, not divisions per panel. The
        // shorter motion plot keeps a major line at zero without stretching cells.
        const motionGrid = useRef<HTMLDivElement | null>(null);
        const fillGrid = (grid: HTMLDivElement, panel: HTMLDivElement) => {
            grid.replaceChildren();
            const major = theme === "dark" ? "0.2" : "0.4";
            const minor = theme === "dark" ? "0.05" : "0.1";
            const add = (vertical: boolean, position: string, index: number) => {
                const line = document.createElement("div");
                line.className = "absolute bg-[rgb(128,128,128)]";
                line.style.width = vertical ? "1px" : "100%";
                line.style.height = vertical ? "100%" : "1px";
                line.style[vertical ? "left" : "top"] = position;
                line.style.opacity = index % 5 === 0 ? major : minor;
                grid.appendChild(line);
            };
            const divisions = timeBase / 0.04;
            for (let i=1; i<divisions; i++) add(true, `${(i*100/divisions).toFixed(3)}%`, i);
            const pitch = (canvasContainerRef.current?.clientHeight || 0) / 50;
            if (!pitch || !panel.clientHeight) return;
            const half = panel.clientHeight / 2;
            const limit = Math.ceil(half / pitch);
            for (let i=1-limit; i<limit; i++) {
                add(false, `${((half+i*pitch)*100/panel.clientHeight).toFixed(3)}%`, i);
            }
        };
        const resizeMotionGrid = useEffectEvent(() => {
            if (motionGrid.current && accelContainerRef.current) fillGrid(motionGrid.current, accelContainerRef.current);
        });
        const createGrid = (panel: HTMLDivElement) => {
            const grid = document.createElement("div");
            grid.className = "absolute inset-0 pointer-events-none overflow-hidden";
            fillGrid(grid, panel);
            if (panel === accelContainerRef.current) motionGrid.current = grid;
            return grid;
        };

        const createAccelCanvas = () => {
            const container = accelContainerRef.current;
            accelLinesRef.current = [];
            accelPlot.current = null;
            if (!container) return;

            container.querySelectorAll("canvas").forEach((c) => {
                c.getContext("webgl")?.getExtension("WEBGL_lose_context")?.loseContext();
            });
            container.replaceChildren();

            container.appendChild(createGrid(container));

            const canvas = document.createElement("canvas");
            canvas.width = container.clientWidth;
            canvas.height = container.clientHeight;
            canvas.className = "w-full h-full block rounded-xl";
            container.appendChild(canvas);

            const wglp = createWebglPlot(canvas);
            if (!wglp) { container.replaceChildren(); return; } // no WebGL: already reported
            const motionPoints = paired ? Math.max(2, Math.round(bandMotionRate * timeBase)) : points;
            const palette = accelThemeColors[theme === "dark" ? "dark" : "light"];
            const lines = palette.map((hex) => {
                const line = new WebglLine(hexToColor(hex, theme), motionPoints);
                line.lineSpaceX(0, 1);
                wglp.addLine(line);
                return line;
            });
            accelPlot.current = { canvas, plot: wglp };
            accelLinesRef.current = lines;
        };

        const createCanvasElements = () => {
            const container = canvasContainerRef.current;
            if (!container) {
                return; // Exit if the ref is null
            }

            container.querySelectorAll("canvas").forEach(c => {
                c.getContext("webgl")?.getExtension("WEBGL_lose_context")?.loseContext();
            });
            container.replaceChildren();
            const newWglPlots: SignalPlot[] = [];

            container.appendChild(createGrid(container));

            // Create canvasElements for each selected channel
            // Plots are matched to channels by position (row[i], selectedChannels[i]),
            // so it's all or none: if one can't be built, none are kept, and no plot
            // can slide into another channel's slot.
            let failed = false;
            selectedChannels.forEach((channelNumber) => {
                if (failed) return;
                const canvasWrapper = document.createElement("div");
                canvasWrapper.className = "canvas-container relative flex-[1_1_0%]";

                const canvas = document.createElement("canvas");
                canvas.id = `canvas${channelNumber}`;
                canvas.width = container.clientWidth;
                canvas.height = container.clientHeight / selectedChannels.length;
                canvas.className = "absolute inset-0 w-full h-full block rounded-xl";

                const badge = document.createElement("div");
                badge.className = "stream-label absolute";
                badge.innerText = `CH${channelNumber}`;

                canvasWrapper.appendChild(badge);
                canvasWrapper.appendChild(canvas);
                container.appendChild(canvasWrapper);

                const wglp = createWebglPlot(canvas);
                if (!wglp) { failed = true; return; } // no WebGL (hardware acceleration off): reported
                wglp.gScaleY = Zoom;
                const line = new WebglLine(getLineColor(channelNumber, theme), points);
                const marker = new WebglSquare(line.color);
                wglp.gOffsetY = 0;
                line.offsetY = 0;
                line.lineSpaceX(0, 1);

                wglp.addLine(line);
                wglp.addSurface(marker);
                newWglPlots.push({ canvas, plot: wglp, line, marker });
            });

            if (failed) {
                newWglPlots.forEach(({ canvas }) => canvas.getContext("webgl")?.getExtension("WEBGL_lose_context")?.loseContext());
                plots.current = [];
                return;
            }
            plots.current = newWglPlots;
        };

        const getLineColor = (channelNumber: number, theme: string | undefined): ColorRGBA => {
            // Convert 1-indexed channel number to a 0-indexed index
            const index = channelNumber - 1;
            const colors = theme === "dark" ? darkThemeColors : lightThemeColors;
            return hexToColor(colors[index % colors.length], theme);
        };

        const hexToColor = (hex: string, theme: string | undefined): ColorRGBA => {
            const r = parseInt(hex.slice(1, 3), 16) / 255;
            const g = parseInt(hex.slice(3, 5), 16) / 255;
            const b = parseInt(hex.slice(5, 7), 16) / 255;
            const alpha = theme === "dark" ? 1 : 0.8;  // Slight transparency for light theme

            return new ColorRGBA(r, g, b, alpha);
        };


        const drawPlots = useEffectEvent(() => {
            const clock = timeline.current;
            const span = timeBase * 1000;
            const completed = clock ? Math.floor(clock.cursor / span) : 0;
            if (clock) {
                const flags = snapShotRef.current;
                for (let i = 0; i < flags.length; i++) flags[i] = i < Math.min(completed, 5);
            }
            const snapshot = !pauseRef.current && snapShotRef.current[currentSnapshot - 1] ? currentSnapshot : 0;
            const view = clock?.view(span, snapshot);
            if (view) accelLinesRef.current.forEach((line, i) => {
                paintTrack(line, view.motion, view.oldMotion, view.from, span, i + 1, 16384 * ACCEL_DISPLAY_RANGE_G);
            });
            plots.current.forEach(({ canvas, plot, line, marker }, i) => {
                const cursor = view ? paintTrack(line, view.signal, view.oldSignal, view.from, span, selectedChannels[i]) : sweep.current?.head;
                const head = snapshot ? undefined : cursor;
                plot.gScaleY = Zoom;
                const y = head === undefined ? NaN : line.getY(head);
                marker.visible = Number.isFinite(y) && canvas.width > 0 && canvas.height > 0 && Zoom !== 0;
                if (head !== undefined && marker.visible) {
                    // A lone sample can't form a line segment at startup or after a gap.
                    const x = line.getX(head) * line.scaleX + line.offsetX;
                    const dx = 4 / canvas.width;
                    const dy = 4 / (canvas.height * Math.abs(Zoom));
                    marker.setSquare(x - dx, y - dy, x + dx, y + dy);
                }
                plot.update();
            });
            accelPlot.current?.plot.update();
        });

        const redraw = useEffectEvent((rebuild: boolean) => {
            if (rebuild) {
                createCanvasElements();
                createAccelCanvas();
            }
            if (!timeline.current) repaint();
            drawPlots();
        });

        useLayoutEffect(() => {
            redraw(true);
            const canvases: PlotCanvas[] = [...plots.current];
            if (accelPlot.current) canvases.push(accelPlot.current);
            const observer = new ResizeObserver(() => {
                let resized = false;
                for (const { canvas, plot } of canvases) {
                    const { clientWidth: width, clientHeight: height } = canvas;
                    if (!width || !height || (canvas.width === width && canvas.height === height)) continue;
                    canvas.width = width;
                    canvas.height = height;
                    plot.viewport(0, 0, width, height);
                    resized = true;
                }
                if (resized) {
                    resizeMotionGrid();
                    drawPlots();
                }
            });
            canvases.forEach(({ canvas }) => observer.observe(canvas));
            return () => observer.disconnect();
        }, [theme, timeBase, channelKey, accelEnabled, paired, bandMotionRate]);

        useLayoutEffect(() => {
            redraw(false);
        }, [points, ratePending, currentSnapshot, isDisplay, Zoom, pauseRef, snapShotRef]);

        useLayoutEffect(() => {
            if (!pauseRef.current) {
                if (timeline.current) {
                    timeline.current.pause();
                    drawPlots();
                    return;
                }
                sweep.current?.interrupt();
                accelClock.current = new AccelClock(bandMotionRate);
                return;
            }
            const animate = (time: number) => {
                if (timeline.current) timeline.current.advance(time);
                else advanceFrame?.(time);
                drawPlots();
                frame = requestAnimationFrame(animate);
            };
            let frame = requestAnimationFrame(animate);
            return () => cancelAnimationFrame(frame);
        }, [isDisplay, pauseRef, advanceFrame, bandMotionRate]);

        const accelPalette = accelThemeColors[theme === "dark" ? "dark" : "light"];
        return (
            <>
                <main className="stream-panel flex flex-col flex-[1_1_0%] min-h-64 relative"
                    ref={canvasContainerRef}
                >
                </main>
                {accelEnabled && (
                    <div className="stream-panel flex-none h-[16vh] min-h-24 relative">
                        <div className="stream-label absolute z-10 flex items-center gap-2">
                            <span>ACCEL</span>
                            {["X", "Y", "Z"].map((axis, i) => (
                                <span key={axis} style={{ color: accelPalette[i] }}>{axis}</span>
                            ))}
                            <span className="text-xs">±{ACCEL_DISPLAY_RANGE_G} g</span>
                        </div>
                        <div ref={accelContainerRef} className="absolute inset-0" />
                    </div>
                )}
            </>
        );
    }
);
Canvas.displayName = "Canvas";
export default Canvas;
