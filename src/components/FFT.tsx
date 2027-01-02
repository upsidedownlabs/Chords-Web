'use client';
import { SecondaryCounter } from "./secondaryCounter";
import { captureLines, restoreLines, plotRate, type FrozenLines } from "./frozenPlot";
import { Spectrum } from "./spectrum";
import React, {
    useEffect,
    useRef,
    useState,
    useImperativeHandle,
    forwardRef,
    useMemo,
    useCallback,
} from "react";
import { Expand, Shrink } from "lucide-react";
import { useTheme } from "next-themes";
import BandPowerGraph from "./BandPowerGraph";
import { type WebglPlot, ColorRGBA, WebglLine } from "webgl-plot";
import { createWebglPlot } from "@/lib/webgl";
import BrightCandleView from "./CandleLit";

interface CanvasProps {
    pauseRef: React.RefObject<boolean>;
    snapShotRef: React.MutableRefObject<boolean[]>;
    currentSnapshot: number;
    selectedChannel: number;
    canvasCount?: number;
    selectedChannels: number[];
    timeBase?: number;
    currentSamplingRate: number;
    Zoom: number;
}

const FFT = forwardRef(
    (
        {
            pauseRef,
            snapShotRef,
            currentSnapshot,
            selectedChannel,
            timeBase = 4,
            currentSamplingRate: deviceRate,
            Zoom,
        }: CanvasProps,
        ref
    ) => {
        const currentSamplingRate = plotRate(deviceRate);
        const [fftData, setFftData] = useState<number[][]>([[]]);
        const fftSize = Spectrum.sizeFor(currentSamplingRate);
        const counter = useRef(new SecondaryCounter());
        const spectrum = useRef<Spectrum | null>(null);
        const fftDataRef = useRef(fftData);
        useEffect(() => {
            counter.current = new SecondaryCounter();
            spectrum.current = new Spectrum(currentSamplingRate);
            fftDataRef.current = [[]];
            setFftData(fftDataRef.current);
        }, [currentSamplingRate, selectedChannel]);
        const canvasRef = useRef<HTMLCanvasElement>(null);
        const containerRef = useRef<HTMLDivElement>(null);
        // Use resolvedTheme, not theme: see the comment in Canvas.tsx.
        const { resolvedTheme: theme } = useTheme();
        const maxFreq = 60;
        const [betaPower, setBetaPower] = useState<number>(0);
        const betaPowerRef = useRef<number>(0);
        const channelColors = useMemo(
            () => ["red", "green", "blue", "purple", "orange", "yellow"],
            []
        );
        const canvasContainerRef = useRef<HTMLDivElement>(null);
        const dataPointCountRef = useRef<number>(2000);
        const wglPlotsref = useRef<WebglPlot[]>([]);
        const linesRef = useRef<WebglLine[]>([]);
        const sweepPositions = useRef<number[]>(new Array(6).fill(0));

        // Buffers used to remember the last few windows of data so that
        // pausing can step back through recently seen snapshots.
        const NUM_SNAPSHOT_BUFFERS = 6;
        const rawBufferRef = useRef<number[][]>(
            Array.from({ length: NUM_SNAPSHOT_BUFFERS }, () => [])
        );
        const fftSnapshotBufferRef = useRef<number[][]>(
            Array.from({ length: NUM_SNAPSHOT_BUFFERS }, () => [])
        );
        const activeBufferIndexRef = useRef<number>(0);
        const dataIndicesRef = useRef<number[]>([]);

        // Extend views to include 'fullcandle'
        const [activeBandPowerView, setActiveBandPowerView] = useState<
            'bandpower' | 'brightcandle' | 'fullcandle'
        >('bandpower');

        const buttonStyles = (view: string) => `
        px-2 py-1 text-sm font-medium transition-all duration-300 rounded-lg
        ${activeBandPowerView === view
                ? 'bg-primary text-primary-foreground border rounded-lg '
                : 'border rounded-lg bg-gray-600 text-primary-foreground'
            }
      `;

        const calculateBandPower = useCallback(
            (magnitudes: number[], range: [number, number]) => {
                const [startFreq, endFreq] = range;
                const freqStep = currentSamplingRate / fftSize;
                const startIndex = Math.max(1, Math.ceil(startFreq / freqStep));
                const endIndex = Math.min(
                    Math.ceil(endFreq / freqStep) - 1,
                    magnitudes.length - 1
                );
                let power = 0;
                for (let i = startIndex; i <= endIndex; i++) {
                    power += magnitudes[i] * magnitudes[i];
                }
                return power;
            },
            [currentSamplingRate, fftSize]
        );

        useEffect(() => {
            const beta = calculateBandPower(fftData[0], [13, 30]);
            const total = calculateBandPower(fftData[0], [0.5, 45]);
            const normalizedBeta = total > 0 ? (beta / total) * 100 : 0;
            setBetaPower(normalizedBeta);
            betaPowerRef.current = normalizedBeta;
        }, [fftData, calculateBandPower]);
        const renderBandPowerView = () => {
            switch (activeBandPowerView) {
                case 'bandpower':
                    return (
                        <BandPowerGraph
                            key={`${selectedChannel}-${currentSamplingRate}-${fftData[0].length}`}
                            fftData={fftData}
                            onBetaUpdate={(beta) => {
                                betaPowerRef.current = beta;
                                setBetaPower(beta);
                            }}
                            samplingRate={currentSamplingRate}
                        />
                    );
                case 'brightcandle':
                    return (
                        <BrightCandleView
                            betaPower={betaPower}
                            fftData={fftData}
                            isFullPage={false} // Pass false to avoid full page view
                        />
                    );
                case 'fullcandle':
                    return (
                        <div className="fixed inset-0 bg-gradient-to-b from-gray-900 to-black z-50 flex flex-col items-center justify-center p-4">
                            <button onClick={() => setActiveBandPowerView('brightcandle')} className="absolute top-4 right-4 p-2 bg-transparent text-white hover:text-gray-300 transition-all duration-300">
                                <Shrink />
                            </button>
                            <div className="w-full max-w-4xl h-full flex justify-center">
                                <div className="w-full max-w-md lg:max-w-lg xl:max-w-xl"> {/* Constrain max width */}
                                    <BrightCandleView betaPower={betaPower} fftData={fftData} isFullPage={true} />
                                </div>
                            </div>
                        </div>
                    );
                default:
                    return (
                        <BandPowerGraph
                            key={`${selectedChannel}-${currentSamplingRate}-${fftData[0].length}`}
                            fftData={fftData}
                            onBetaUpdate={(beta) => {
                                betaPowerRef.current = beta;
                                setBetaPower(beta);
                            }}
                            samplingRate={currentSamplingRate}
                        />
                    );
            }
        };
        const frozenRef = useRef<{ lines: FrozenLines; fft: number[][] } | null>(null);

        const restoreFrozen = useCallback(() => {
            const frozen = frozenRef.current;
            if (!frozen) return;
            restoreLines(linesRef.current, frozen.lines);
            setFftData(frozen.fft);
            const wglp = wglPlotsref.current[0];
            if (wglp) {
                wglp.gScaleY = Zoom;
                wglp.update();
            }
        }, [Zoom]);

        // Buffers the raw sample into the currently active snapshot slot, flipping
        // to the next slot once it's full (mirrors the Canvas component's approach).
        const processBufferedData = useCallback((value: number) => {
            const currentBuffer = rawBufferRef.current[activeBufferIndexRef.current];
            currentBuffer.push(value);

            if (currentBuffer.length >= dataPointCountRef.current) {
                // Include any FFT produced by the last sample in this window.
                fftSnapshotBufferRef.current[activeBufferIndexRef.current] = fftDataRef.current[0];
                snapShotRef.current[activeBufferIndexRef.current] = true;
                activeBufferIndexRef.current = (activeBufferIndexRef.current + 1) % NUM_SNAPSHOT_BUFFERS;
                snapShotRef.current[activeBufferIndexRef.current] = false;
                rawBufferRef.current[activeBufferIndexRef.current] = [];
            } else return;
            dataIndicesRef.current = Array.from(
                { length: 5 },
                (_, i) => (activeBufferIndexRef.current - i - 1 + NUM_SNAPSHOT_BUFFERS) % NUM_SNAPSHOT_BUFFERS
            );
        }, [snapShotRef]);

        const updatePlot = useCallback((data: number, Zoom: number) => {
            if (!wglPlotsref.current[0] || !linesRef.current[0]) {
                return;
            }
            const line = linesRef.current[0];
            wglPlotsref.current[0].gScaleY = Zoom;

            const currentPos = (sweepPositions.current[0] || 0) % line.numPoints;
            line.setY(currentPos, data);

            // Clear next point
            const clearPosition = (currentPos + Math.ceil(line.numPoints / 100)) % line.numPoints;
            if (clearPosition !== currentPos) line.setY(clearPosition, NaN);

            sweepPositions.current[0] = (currentPos + 1) % line.numPoints;
        }, []);

        useImperativeHandle(
            ref,
            () => ({
                updateData(data: number[]) {
                    // While paused, ignore incoming live data entirely; the display
                    // is instead driven by whichever buffered snapshot is selected.
                    if (!pauseRef.current) return counter.current.interrupt();
                    if (frozenRef.current) {
                        restoreFrozen();
                        frozenRef.current = null;
                    }
                    const missing = counter.current.advance(data[0], data);
                    if (missing) {
                        spectrum.current?.reset();
                        fftDataRef.current = [[]];
                        setFftData(fftDataRef.current);
                        for (let i = 0; i < missing; i++) {
                            updatePlot(NaN, Zoom);
                            processBufferedData(NaN);
                        }
                    }
                    const value = data[selectedChannel];
                    updatePlot(value, Zoom);
                    const bins = spectrum.current?.push(value);
                    if (bins) {
                        fftDataRef.current = [bins];
                        setFftData(fftDataRef.current);
                    }
                    processBufferedData(value);
                },
            }),
            [Zoom, selectedChannel, processBufferedData, pauseRef, restoreFrozen, updatePlot]
        );

        useEffect(() => {
            // The waveform shows `timeBase` seconds, like the main Canvas
            // (it used to be a fixed 2000 points = 8 s at 250 Hz).
            dataPointCountRef.current = Math.max(1, Math.round(currentSamplingRate * timeBase));
            sweepPositions.current[0] = 0;

            // Buffered snapshots were sized for the old window length.
            rawBufferRef.current = Array.from({ length: NUM_SNAPSHOT_BUFFERS }, () => []);
            fftSnapshotBufferRef.current = Array.from({ length: NUM_SNAPSHOT_BUFFERS }, () => []);
            activeBufferIndexRef.current = 0;
            dataIndicesRef.current = [];
            snapShotRef.current = Array(NUM_SNAPSHOT_BUFFERS).fill(false);
            frozenRef.current = null;
            const container = canvasContainerRef.current;
            if (!container) return;
            const canvas = document.createElement("canvas");
            canvas.id = "canvas1";
            canvas.className = "w-full h-full block rounded-xl";
            container.appendChild(canvas);
            try {
                const plot = createWebglPlot(canvas);
                if (!plot) { canvas.remove(); return; } // no WebGL: reported, nothing drawn
                const line = new WebglLine(new ColorRGBA(0, 0, 0, 1), dataPointCountRef.current);
                line.lineSpaceX(-1, 2 / line.numPoints);
                plot.addLine(line);
                linesRef.current = [line];
                wglPlotsref.current = [plot];
                const observer = new ResizeObserver(() => {
                    canvas.width = container.clientWidth;
                    canvas.height = container.clientHeight;
                    plot.viewport(0, 0, canvas.width, canvas.height);
                    plot.update();
                });
                observer.observe(container);
                return () => {
                    observer.disconnect();
                    linesRef.current = [];
                    wglPlotsref.current = [];
                    canvas.getContext("webgl")?.getExtension("WEBGL_lose_context")?.loseContext();
                    canvas.remove();
                };
            } catch (error) {
                canvas.remove();
                console.warn("Error creating WebglPlot:", error);
            }
        }, [timeBase, currentSamplingRate, selectedChannel, snapShotRef]);

        useEffect(() => {
            const line = linesRef.current[0];
            const plot = wglPlotsref.current[0];
            if (!line || !plot) return;
            line.color = theme === "dark" ? new ColorRGBA(1, 1, 1, 1) : new ColorRGBA(0, 0, 0, 1);
            plot.gScaleY = Zoom;
            plot.update();
        }, [theme, Zoom, timeBase, currentSamplingRate, selectedChannel]);

        // Renders whichever buffered snapshot is selected while paused, replaying
        // both the raw waveform and its matching FFT magnitudes (mirrors Canvas).
        const updateSnapshot = useCallback((snapshotIndex: number) => {
            const bufferIndex = dataIndicesRef.current[snapshotIndex];
            if (bufferIndex === undefined) return;

            const bufferedRaw = rawBufferRef.current[bufferIndex];
            const line = linesRef.current[0];
            if (bufferedRaw && bufferedRaw.length && line) {
                try {
                    // Write every point directly (NaN past the end of the buffer)
                    // rather than shiftAdd, so the paused view always shows exactly
                    // the selected snapshot instead of blending in stale live data.
                    for (let p = 0; p < line.numPoints; p++) {
                        line.setY(p, p < bufferedRaw.length ? bufferedRaw[p] : NaN);
                    }
                } catch (error) {
                    console.warn("Error replaying buffered snapshot:", error);
                }
            }

            const bufferedFft = fftSnapshotBufferRef.current[bufferIndex];
            setFftData([bufferedFft]);

            wglPlotsref.current[0]?.update();
        }, []);

        useEffect(() => {
            if (pauseRef.current || currentSnapshot === 0) {
                restoreFrozen();
                frozenRef.current = null;
            } else {
                if (!frozenRef.current) {
                    frozenRef.current = { lines: captureLines(linesRef.current), fft: fftDataRef.current };
                }
                updateSnapshot(currentSnapshot - 1);
            }
        }, [pauseRef, currentSnapshot, updateSnapshot, restoreFrozen]);

        useEffect(() => {
            let frame: number;
            const animate = () => {
                if (pauseRef.current) wglPlotsref.current[0]?.update();
                frame = requestAnimationFrame(animate);
            };
            frame = requestAnimationFrame(animate);
            return () => cancelAnimationFrame(frame);
        }, [pauseRef]);

        const plotData = useCallback(() => {
            const canvas = canvasRef.current;
            const container = containerRef.current;
            if (!canvas || !container) return;

            const ctx = canvas.getContext("2d");
            if (!ctx) return;

            canvas.width = container.clientWidth;
            canvas.height = container.clientHeight;

            const width = canvas.width - 20;
            const height = canvas.height;

            const leftMargin = 90;
            const bottomMargin = 50;
            const topMargin = 30; // added top margin

            ctx.clearRect(0, 0, canvas.width, height);

            const axisColor = theme === "dark" ? "white" : "black";

            ctx.beginPath();
            ctx.moveTo(leftMargin, topMargin); // use topMargin
            ctx.lineTo(leftMargin, height - bottomMargin);
            ctx.lineTo(width - 10, height - bottomMargin);
            ctx.strokeStyle = axisColor;
            ctx.stroke();

            const freqStep = currentSamplingRate / fftSize;
            const displayPoints = Math.min(Math.ceil(maxFreq / freqStep), fftSize / 2);

            const xScale = (width - leftMargin - 10) / displayPoints;

            const yMax = fftData[0].reduce((max, bin) => Math.max(max, bin), 0) || 1;

            const yScale = (height - bottomMargin - topMargin) / yMax;

            fftData.forEach((channelData, index) => {
                ctx.beginPath();
                ctx.strokeStyle = channelColors[index];
                for (let i = 0; i < displayPoints && i < channelData.length; i++) {
                    const x = leftMargin + i * xScale;
                    const y = height - bottomMargin - channelData[i] * yScale;
                    ctx.lineTo(x, y);
                }
                ctx.stroke();
            });

            ctx.fillStyle = axisColor;
            ctx.font = "12px Arial";

            ctx.textAlign = "right";
            ctx.textBaseline = "middle";
            for (let i = 0; i <= 5; i++) {
                const labelY = height - bottomMargin - (i / 5) * (height - bottomMargin - topMargin);
                ctx.fillText(((yMax * i) / 5).toFixed(3), leftMargin - 10, labelY);
            }

            ctx.textAlign = "center";
            ctx.textBaseline = "top";
            const numLabels = Math.min(maxFreq / 10, Math.floor(currentSamplingRate / 2 / 10));
            let lastLabelX = -Infinity;
            const labelSpacing = 50; // Increased spacing

            for (let i = 0; i <= numLabels; i++) {
                const freq = i * 10;
                const labelX = leftMargin + (freq / freqStep) * xScale;

                // Only draw label if it is far enough from the last one
                if (labelX - lastLabelX >= labelSpacing) {
                    ctx.fillText(freq.toString(), labelX, height - bottomMargin + 10); // Moved label further up
                    lastLabelX = labelX;
                }
            }

            ctx.font = "14px Arial";
            ctx.textAlign = "center";
            ctx.textBaseline = "bottom";
            ctx.fillText("Frequency (Hz)", (width + leftMargin) / 2, height - 10);

            ctx.save();
            ctx.rotate(-Math.PI / 2);
            ctx.font = "14px Arial";
            ctx.textAlign = "center";
            ctx.textBaseline = "top";
            ctx.fillText("Magnitude", -height / 2, topMargin - 5);
            ctx.restore();
        }, [fftData, theme, maxFreq, currentSamplingRate, fftSize, channelColors]);


        useEffect(() => {
            plotData();
        }, [plotData]);

        useEffect(() => {
            const resizeObserver = new ResizeObserver(() => {
                plotData();
            });

            if (containerRef.current) {
                resizeObserver.observe(containerRef.current);
            }

            return () => resizeObserver.disconnect();
        }, [plotData]);

        return (
            <div className="stream-split flex flex-col flex-1 min-h-64 overflow-hidden">
                {/* Main plotting area with minimum height */}
                <main
                    ref={canvasContainerRef}
                    className="stream-surface flex-1 overflow-hidden min-h-0"
                >

                </main>
                <div className="stream-row flex-1 flex flex-col md:flex-row justify-center overflow-hidden min-h-0"
                >
                    <div
                        ref={containerRef}
                        className="stream-surface flex-1 overflow-hidden min-h-0 min-w-0"
                    >
                        <canvas
                            ref={canvasRef}
                            className="w-full h-full"
                        />
                    </div>
                    <div
                        className="
      relative        
      flex-1 flex flex-col 
     stream-surface overflow-hidden min-h-0 min-w-0
    "
                    >
                         {/* Tabs centred, fullscreen button in its own column on the
                            right: both side columns reserve room for the button, so
                            the tabs stay centred and the two can never overlap.
                            z-10: the candle view overflows upward and must never cover these. */}
                        <div className="relative z-10 grid grid-cols-[minmax(2.5rem,1fr)_auto_minmax(2.5rem,1fr)] items-center gap-2 px-2 pt-2 rounded-t-xl">
                            <div className="col-start-2 flex justify-center space-x-2">
                                <button
                                    onClick={() => setActiveBandPowerView('bandpower')}
                                    className={buttonStyles('bandpower')}
                                >
                                    Band Power
                                </button>
                                <button
                                    onClick={() => setActiveBandPowerView('brightcandle')}
                                    className={buttonStyles('brightcandle')}
                                >
                                    Beta Candle
                                </button>
                            </div>
                            {/* only show when we’re on the Beta Candle view */}
                            {activeBandPowerView === 'brightcandle' && (
                                <button
                                    onClick={() => setActiveBandPowerView('fullcandle')}
                                    className="col-start-3 justify-self-end p-2 bg-transparent text-gray-500 hover:text-gray-700 transition-all duration-300"
                                    aria-label="Fullscreen"
                                >
                                    <Expand />
                                </button>
                            )}
                        </div>

                        {renderBandPowerView()}
                    </div>

                </div>
            </div>
        );
    }
);

FFT.displayName = "FFT";
export default FFT;
