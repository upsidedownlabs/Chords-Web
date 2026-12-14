import React, {
    useEffectEvent,
    useLayoutEffect,
    useRef,
    useImperativeHandle,
    forwardRef,
} from "react";
import { useTheme } from "next-themes";
import { BitSelection } from "./DataPass";
import { WebglPlot, ColorRGBA, WebglLine, WebglSquare } from "webgl-plot";
import { lightThemeColors, darkThemeColors, accelThemeColors } from "./Colors";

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
        const accelClock = useRef(new AccelClock());
        const sweep = useRef<Sweep | null>(null);
        // The connection supplies the cold-start scale, cached hint or measured
        // rate. Pending means keep every row, not reset the scale to 125.
        const points = Math.max(2, Math.round(currentSamplingRate * timeBase));
        const channelKey = selectedChannels.join(",");
        const widestBleWindow = Math.max(points, Math.round(1000 * timeBase));

        const source = useRef({ channelKey, snapShotRef, accelEnabled });
        useLayoutEffect(() => {
            // Strict Mode can replay mount effects after the parent has already
            // delivered startup rows. Only reset when the source really changes.
            const last = source.current;
            if (!sweep.current || last.channelKey !== channelKey || last.snapShotRef !== snapShotRef) {
                sweep.current = new Sweep(points, snapShotRef.current, ratePending);
            } else {
                sweep.current.reframe(points, ratePending);
            }
            if (last.accelEnabled !== accelEnabled) accelClock.current = new AccelClock();
            source.current = { channelKey, snapShotRef, accelEnabled };
        }, [points, ratePending, channelKey, snapShotRef, accelEnabled]);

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
                updateData(data: number[]) {
                    if (!pauseRef.current || currentSamplingRate <= 0) return;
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
                    const dropped = accelClock.current.receive(rows, arrival);
                    if (dropped) console.warn(`ACCEL plot skipped ${dropped} queued readings; raw recording unaffected`);
                },
            })
        );

        const createAccelCanvas = () => {
            const container = accelContainerRef.current;
            accelLinesRef.current = [];
            accelPlot.current = null;
            if (!container) return;

            container.querySelectorAll("canvas").forEach((c) => {
                c.getContext("webgl")?.getExtension("WEBGL_lose_context")?.loseContext();
            });
            container.replaceChildren();

            // Same grid as the channel plots, with a stronger centre (0 g) line.
            const grid = document.createElement("div");
            grid.className = "absolute inset-0 pointer-events-none";
            const major = theme === "dark" ? "0.2" : "0.4";
            const minor = theme === "dark" ? "0.05" : "0.1";
            const vertical = timeBase * 5;
            for (let j = 1; j < vertical; j++) {
                const line = document.createElement("div");
                line.className = "absolute bg-[rgb(128,128,128)]";
                line.style.width = "1px";
                line.style.height = "100%";
                line.style.left = `${((j / vertical) * 100).toFixed(3)}%`;
                line.style.opacity = minor;
                grid.appendChild(line);
            }
            const horizontal = 8;
            for (let j = 1; j < horizontal; j++) {
                const line = document.createElement("div");
                line.className = "absolute bg-[rgb(128,128,128)]";
                line.style.height = "1px";
                line.style.width = "100%";
                line.style.top = `${((j / horizontal) * 100).toFixed(3)}%`;
                line.style.opacity = j === horizontal / 2 ? major : minor;
                grid.appendChild(line);
            }
            container.appendChild(grid);

            const canvas = document.createElement("canvas");
            canvas.width = container.clientWidth;
            canvas.height = container.clientHeight;
            canvas.className = "w-full h-full block rounded-xl";
            container.appendChild(canvas);

            const wglp = new WebglPlot(canvas);
            // Same number of points as the channel plots: one per channel sample.
            const palette = accelThemeColors[theme === "dark" ? "dark" : "light"];
            const lines = palette.map((hex) => {
                const line = new WebglLine(hexToColor(hex, theme), points);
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

            // Create grid lines
            const canvasWrapper = document.createElement("div");
            canvasWrapper.className = "absolute inset-0";
            const opacityDarkMajor = "0.2";
            const opacityDarkMinor = "0.05";
            const opacityLightMajor = "0.4";
            const opacityLightMinor = "0.1";
            const numGridLines = timeBase / 0.04; // 40 ms minor, 200 ms major

            for (let j = 1; j < numGridLines; j++) {
                const gridLineX = document.createElement("div");
                gridLineX.className = "absolute bg-[rgb(128,128,128)]";
                gridLineX.style.width = "1px";
                gridLineX.style.height = "100%";
                gridLineX.style.left = `${((j / numGridLines) * 100).toFixed(3)}%`;
                gridLineX.style.opacity = j % 5 === 0 ? (theme === "dark" ? opacityDarkMajor : opacityLightMajor) : (theme === "dark" ? opacityDarkMinor : opacityLightMinor);
                canvasWrapper.appendChild(gridLineX);
            }

            const horizontalline = 50;
            for (let j = 1; j < horizontalline; j++) {
                const gridLineY = document.createElement("div");
                gridLineY.className = "absolute bg-[rgb(128,128,128)]";
                gridLineY.style.height = "1px";
                gridLineY.style.width = "100%";
                gridLineY.style.top = `${((j / horizontalline) * 100).toFixed(3)}%`;
                gridLineY.style.opacity = j % 5 === 0 ? (theme === "dark" ? opacityDarkMajor : opacityLightMajor) : (theme === "dark" ? opacityDarkMinor : opacityLightMinor);
                canvasWrapper.appendChild(gridLineY);
            }
            container.appendChild(canvasWrapper);

            // Create canvasElements for each selected channel
            selectedChannels.forEach((channelNumber) => {
                const canvasWrapper = document.createElement("div");
                canvasWrapper.className = "canvas-container relative flex-[1_1_0%]";

                const canvas = document.createElement("canvas");
                canvas.id = `canvas${channelNumber}`;
                canvas.width = container.clientWidth;
                canvas.height = container.clientHeight / selectedChannels.length;
                canvas.className = "absolute inset-0 w-full h-full block rounded-xl";

                const badge = document.createElement("div");
                badge.className = "absolute text-gray-500 text-sm rounded-full p-2 m-2";
                badge.innerText = `CH${channelNumber}`;

                canvasWrapper.appendChild(badge);
                canvasWrapper.appendChild(canvas);
                container.appendChild(canvasWrapper);

                const wglp = new WebglPlot(canvas);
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
            const head = pauseRef.current || !snapShotRef.current[currentSnapshot - 1] ? sweep.current?.head : undefined;
            plots.current.forEach(({ canvas, plot, line, marker }) => {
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
            repaint();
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
                if (resized) drawPlots();
            });
            canvases.forEach(({ canvas }) => observer.observe(canvas));
            return () => observer.disconnect();
        }, [theme, timeBase, channelKey, accelEnabled]);

        useLayoutEffect(() => {
            redraw(false);
        }, [points, ratePending, currentSnapshot, isDisplay, Zoom, pauseRef, snapShotRef]);

        useLayoutEffect(() => {
            if (!pauseRef.current) {
                sweep.current?.interrupt();
                accelClock.current = new AccelClock();
                return;
            }
            const animate = (time: number) => {
                advanceFrame?.(time);
                drawPlots();
                frame = requestAnimationFrame(animate);
            };
            let frame = requestAnimationFrame(animate);
            return () => cancelAnimationFrame(frame);
        }, [isDisplay, pauseRef, advanceFrame]);

        const accelPalette = accelThemeColors[theme === "dark" ? "dark" : "light"];
        return (
            <>
                <main className=" flex flex-col flex-[1_1_0%] min-h-80 bg-highlight  rounded-2xl m-4 relative"
                    ref={canvasContainerRef}
                >
                </main>
                {accelEnabled && (
                    <div className="flex-none h-[16vh] min-h-24 bg-highlight rounded-2xl mx-4 mb-4 -mt-2 relative">
                        <div className="absolute z-10 flex items-center gap-2 text-gray-500 text-sm rounded-full p-2 m-2 pointer-events-none">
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
