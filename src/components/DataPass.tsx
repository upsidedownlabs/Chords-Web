"use client";

import type { ImuRow } from "./plotTiming";
import { DisplayPacer } from "./displayPacer";
import Connection from "./Connection";
import Steps from "./Steps";
import React, { useState, useCallback, useLayoutEffect, useRef } from "react";
import Canvas from "./Canvas";
import Navbar from "./Navbar"; // Import the Navbar
import FFT from "./FFT"; // Import the FFT
import RepForge from "./RepForge"; // Import the RepForge view
import ECG from "./ECG"; // Import the ECG (heart rate) view

export type BitSelection = 10 | 12 | 14 | 16;

type PendingPlotEvent = { signal: number[]; arrival: number; batch: number; last: boolean } | { motion: ImuRow[]; arrival: number };
// Bound a stalled START write independently of the recording path.
const MAX_STARTUP_ROWS = 24_000;

const DataPass = () => {
  const [selectedBits, setSelectedBits] = useState<BitSelection>(10); // Default to 10
  const [isConnected, setIsConnected] = useState<boolean>(false); // Connection status
  const [FFTConnected, setFFTConnected] = useState<boolean>(false); // Connection status
  const [RepForgeConnected, setRepForgeConnected] = useState<boolean>(false); // Connection status
  const [ECGConnected, setECGConnected] = useState<boolean>(false); // Connection status
  const [bufferedBand, setBufferedBand] = useState(false);
  const [bandMotionRate, setBandMotionRate] = useState(0);
  const [accelAvailable, setAccelAvailable] = useState<boolean>(false); // NPG Lite Band accelerometer streaming
  const [isDisplay, setIsDisplay] = useState<boolean>(true); // Display state
  const [canvasCount, setCanvasCount] = useState<number>(1); // Number of canvases
  const [timeBase, setTimeBase] = useState<number>(4); // To track the current index to show
  const [ratePending, setRatePending] = useState(false);
  const [sweepPending, setSweepPending] = useState(true);
  const [currentSamplingRate, setCurrentSamplingRate] = useState<number>(0);
  const [channelCount, setChannelCount] = useState<number>(1); // Number of channels
  const canvasRef = useRef<any>(null); // Create a ref for the Canvas component
  const [selectedChannels, setSelectedChannels] = useState<number[]>([1]);
  const [Zoom, SetZoom] = useState<number>(1); // Number of canvases
  const [currentSnapshot, SetCurrentSnapshot] = useState<number>(0); // Number of canvases
  const pauseRef = useRef<boolean>(true);
  const [selectedChannel, setSelectedChannel] = useState<number>(1);
  const pacer = useRef(new DisplayPacer<number[]>());
  const displayRate = useRef(0);
  const paired = useRef(false);
  const paint = useCallback((row: number[]) => {
    try { canvasRef.current?.updateData(row); }
    catch (error) { console.warn('Plot update failed:', error); }
  }, []);
  const handlePauseChange = (newPauseState: boolean) => {
    const pausing = pauseRef.current && !newPauseState;
    if (pausing) pacer.current.flush(paint);
    pacer.current.reset();
    pauseRef.current = newPauseState;
    // Secondary views treat an update while paused as a counter interruption.
    // Send it once, after the last paced row and before dropping paused rows.
    if (pausing && !isConnected && (FFTConnected || ECGConnected || RepForgeConnected)) paint([]);
  };
  const snapShotRef = useRef<boolean[]>(Array(6).fill(false));
  // Notifications can precede the START acknowledgement and React commit.
  // Preserve their interleaving and arrival times, not just the last packet.
  const startup = useRef<{ events: PendingPlotEvent[]; count: number }>({ events: [], count: 0 });
  const resetPendingPlot = useCallback(() => {
    startup.current = { events: [], count: 0 };
    pacer.current.reset();
  }, []);
  const enqueue = useCallback((event: PendingPlotEvent) => {
    const queue = startup.current;
    const count = "signal" in event ? 1 : event.motion.length;
    if (queue.count + count <= MAX_STARTUP_ROWS) queue.events.push(event);
    else if (queue.count <= MAX_STARTUP_ROWS) console.warn("Startup plot buffer full; skipping display rows");
    queue.count += count;
  }, []);
  const datastream = useCallback((data: number[], arrival = performance.now(), batch = 1, last = true) => {
    if (!pauseRef.current) return;
    if (!canvasRef.current) enqueue({ signal: data, arrival, batch, last });
    else if (paired.current) canvasRef.current.updateData(data, arrival, batch, last);
    else pacer.current.push(data, performance.now(), displayRate.current, paint);
  }, [enqueue, paint]);
  useLayoutEffect(() => {
    displayRate.current = currentSamplingRate;
    paired.current = isConnected && accelAvailable && bandMotionRate > 0;
  }, [currentSamplingRate, isConnected, accelAvailable, bandMotionRate]);
  const advanceFrame = useCallback((time: number) => {
    if (pauseRef.current) pacer.current.frame(time, displayRate.current, paint);
  }, [paint]);
  useLayoutEffect(() => {
    const clock = pacer.current;
    // The primary view drains immediately before its WebGL draw. Only the
    // other views need a separate frame callback.
    if (isConnected || !(FFTConnected || ECGConnected || RepForgeConnected)) return () => clock.reset();
    const advance = (time: number) => {
      advanceFrame(time);
      frame = requestAnimationFrame(advance);
    };
    let frame = requestAnimationFrame(advance);
    return () => { cancelAnimationFrame(frame); clock.reset(); };
  }, [isConnected, FFTConnected, ECGConnected, RepForgeConnected, advanceFrame]);
  const accelstream = useCallback((rows: ImuRow[]) => {
    if (!rows.length) return;
    if (canvasRef.current) canvasRef.current.updateAccel?.(rows);
    else enqueue({ motion: rows, arrival: performance.now() });
  }, [enqueue]);
  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    if (!isConnected || !canvas || currentSamplingRate <= 0) return;
    const { events } = startup.current;
    if (!events.length) return;
    startup.current = { events: [], count: 0 };
    let warned = false;
    for (const event of events) {
      try {
        if ("signal" in event) canvas.updateData(event.signal, event.arrival, event.batch, event.last);
        else canvas.updateAccel(event.motion, event.arrival);
      } catch (error) {
        // A failed drawing callback must not tear down the acquisition tree.
        if (!warned) console.warn("Startup plot update failed:", error);
        warned = true;
      }
    }
  }, [isConnected, currentSamplingRate]);
  return (
    <div className="stream-workspace flex flex-col min-h-screen h-dvh bg-g">
      <div className="bg-highlight">
        <Navbar />
      </div>
      {isConnected ? (
        <Canvas
          advanceFrame={advanceFrame}
          pauseRef={pauseRef}
          Zoom={Zoom}
          snapShotRef={snapShotRef}
          currentSnapshot={currentSnapshot}
          ref={canvasRef} // Pass the ref to the Canvas component
          selectedBits={selectedBits}
          isDisplay={isDisplay}
          canvasCount={canvasCount} // Pass canvas count
          selectedChannels={selectedChannels}
          timeBase={timeBase}
          currentSamplingRate={currentSamplingRate}
          ratePending={ratePending && sweepPending}
          bandMotionRate={bandMotionRate}
          bufferedBand={bufferedBand}
          accelEnabled={accelAvailable}
        />
      ) : FFTConnected ? (
        <FFT
        pauseRef={pauseRef}
        snapShotRef={snapShotRef}
        currentSnapshot={currentSnapshot}
        selectedChannel={selectedChannel}
        Zoom={Zoom}
        ref={canvasRef} // Pass the ref to the Canvas component
        canvasCount={canvasCount} // Pass canvas count
        selectedChannels={selectedChannels}
        timeBase={timeBase}
        currentSamplingRate={currentSamplingRate}
        />
      ) : RepForgeConnected ? (
        <RepForge
        pauseRef={pauseRef}
        snapShotRef={snapShotRef}
        currentSnapshot={currentSnapshot}
        ref={canvasRef} // Pass the ref to the Canvas component
        Zoom={Zoom}
        selectedChannels={selectedChannels}
        currentSamplingRate={currentSamplingRate}
        timeBase={timeBase}
        />
      ) : ECGConnected ? (
        <ECG
        pauseRef={pauseRef}
        snapShotRef={snapShotRef}
        currentSnapshot={currentSnapshot}
        ref={canvasRef}
        Zoom={Zoom}
        selectedChannel={selectedChannel}
        currentSamplingRate={currentSamplingRate}
        timeBase={timeBase}
        />
      ): (
        <Steps />
      )}
      <Connection
        onPauseChange={handlePauseChange}
        snapShotRef={snapShotRef}
        {...{ datastream, accelstream, resetPendingPlot }}
        Connection={setIsConnected}
        FFT={setFFTConnected}
        RepForge={setRepForgeConnected}
        ECG={setECGConnected}
        setBandMotionRate={setBandMotionRate}
        setBufferedBand={setBufferedBand}
        Accel={setAccelAvailable}
        selectedChannel={selectedChannel}
        setSelectedChannel={setSelectedChannel}
        selectedBits={selectedBits}
        setSelectedBits={setSelectedBits}
        isDisplay={isDisplay}
        setIsDisplay={setIsDisplay}
        setCanvasCount={setCanvasCount}
        canvasCount={canvasCount}
        setTimeBase={setTimeBase}
        selectedChannels={selectedChannels}
        setSelectedChannels={setSelectedChannels}
        timeBase={timeBase}
        setRatePending={setRatePending}
        setSweepPending={setSweepPending}
        ratePending={ratePending}
        setCurrentSamplingRate={setCurrentSamplingRate}
        currentSamplingRate={currentSamplingRate}
        channelCount={channelCount}
        SetZoom={SetZoom}
        SetCurrentSnapshot={SetCurrentSnapshot}
        currentSnapshot={currentSnapshot}
        Zoom={Zoom}
      />
    </div>
  );
};

export default DataPass;
