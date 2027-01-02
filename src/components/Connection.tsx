"use client";
import { decodeImu, type ImuRow } from "./plotTiming";
import React, { useState, useRef, useCallback, useEffect } from "react";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { EXGFilter, Notch, HighPassFilter, isFilterAvailable } from "@/lib/builtInFilters";
import { SosFilter, designProblem, designSOS, MAX_ORDER, type FilterSpec } from '@/lib/butterworth';
import { Switch } from './ui/switch';
import { ViewSwitch } from './ui/view-switch';
import { ResponseChart } from './ResponseChart';
import { cn } from "@/lib/utils";
import { INFO_UUID, readBandInfo, SESSION_UUID, sessionCharacteristic, BandSession, type BandTime, Delivery } from './bandInfo';
import { BleNotifications, type StreamService } from './bleNotifications';
import { legacyLiteProfile, cachedBleRate, createSignalMonitor, rememberBleRate } from './bleRate';
import { MAX_REPFORGE_CHANNELS } from './RepForge';
import { useTheme } from "next-themes";
import { useRouter } from "next/navigation"; // Import useRouter
import { getCustomColor, lightThemeColors } from './Colors';
import {
    Cable,
    Bluetooth,
    Circle,
    CircleStop,
    CircleX,
    FilePenLine,
    Infinity,
    Pause,
    Play,
    CircleOff,
    ReplaceAll,
    Brain,
    Heart,
    Eye,
    BicepsFlexed,
    ArrowRightToLine,
    ArrowLeftToLine,
    Settings,
    Loader,
    Battery,
    BatteryLow,
    BatteryMedium,
    BatteryFull,
    BatteryWarning,
    Activity,
    AudioLines,
    Wand2,
    Check,
    ChevronUp,
    ChevronDown,
    Filter as FilterIcon
} from "lucide-react";

import { BoardsList, boardProfile, sameUsbPort } from "./boards";
import FirmwareUpdateDialog from "./FirmwareUpdateDialog";
import RecordingsMenu, { type RecordingEntry } from "./RecordingsMenu";
import { toast } from "@/lib/toast";
import { canPlot } from "@/lib/webgl";
import { Checkbox } from "@/components/ui/checkbox";
import { saveAs } from "file-saver";
import {
    Tooltip,
    TooltipContent,
    TooltipProvider,
    TooltipTrigger,
} from "./ui/tooltip";
import { Tip } from "./ui/tip";
import { BitSelection } from "./DataPass";
import {
    Popover,
    PopoverContent,
    PopoverTrigger,
    PopoverAnchor,
} from "../components/ui/popover";

interface ConnectionProps {
    onPauseChange: (pause: boolean) => void; // Callback to pass pause state to parent
    datastream: (data: number[], arrival?: number, batch?: number, last?: boolean) => void;
    resetPendingPlot: () => void;
    Connection: (isDeviceConnected: boolean) => void;
    FFT: (isDeviceConnected: boolean) => void;
    RepForge: (isDeviceConnected: boolean) => void;
    ECG: (isDeviceConnected: boolean) => void;
    selectedBits?: BitSelection; // Add `?` if it's optional
    setSelectedBits: React.Dispatch<React.SetStateAction<BitSelection>>;
    isDisplay: boolean;
    setIsDisplay: React.Dispatch<React.SetStateAction<boolean>>;
    setCanvasCount: React.Dispatch<React.SetStateAction<number>>; // Specify type for setCanvasCount
    canvasCount: number;
    selectedChannel: number;
    setSelectedChannel: React.Dispatch<React.SetStateAction<number>>;
    selectedChannels: number[]; // Array of selected channel indices
    setSelectedChannels: React.Dispatch<React.SetStateAction<number[]>>; // State updater for selectedChannels
    channelCount: number;
    timeBase: number;
    setTimeBase: React.Dispatch<React.SetStateAction<number>>;
    SetZoom: React.Dispatch<React.SetStateAction<number>>;
    SetCurrentSnapshot: React.Dispatch<React.SetStateAction<number>>;
    currentSamplingRate: number;
    setRatePending: (pending: boolean) => void;
    setSweepPending: (pending: boolean) => void;
    ratePending: boolean;
    setCurrentSamplingRate: React.Dispatch<React.SetStateAction<number>>;
    currentSnapshot: number;
    Zoom: number;
    snapShotRef: React.RefObject<boolean[]>;
    accelstream?: (rows: ImuRow[]) => void; // NPG Lite Band accelerometer samples (raw int16)
    setBandMotionRate: (hz: number) => void;
    setBufferedBand?: (enabled: boolean) => void;
    Accel?: (isAvailable: boolean) => void; // whether the connected device streams accelerometer data
}

// Visualizers offered by the app switcher, in menu order.
type ViewId = 'chords' | 'fft' | 'repforge' | 'ecg';
const VIEWS: { id: ViewId; label: string; description: string; icon: React.ComponentType<{ size?: number; className?: string }> }[] = [
    { id: 'chords', label: 'Chords Visualizer', description: 'Raw multi-channel waveform', icon: Activity },
    { id: 'fft', label: 'FFT Visualizer', description: 'Spectrum and band power', icon: AudioLines },
    { id: 'repforge', label: 'Rep-Forge', description: 'EMG envelope and reps', icon: BicepsFlexed },
    { id: 'ecg', label: 'ECG Visualizer', description: 'Heart rate with R-peaks', icon: Heart },
];

// Event handlers use wall time for filenames and monotonic time for delivery.
const wallTimeMs = () => Date.now();
const arrivalTimeMs = () => performance.now();
const MAX_RECORDING_MS = 24 * 60 * 60 * 1000; // recordings stop after 24 h at the latest

// Web Bluetooth can reuse the same GATT server even across component remounts.
let bleConnecting = false;
let bleClosing: Promise<void> | null = null;

// Custom mode runs a high-pass, a low-pass and a notch (a 4 Hz wide band-stop,
// 50 Hz by default) on each channel, in that order. The menu sets each one's
// cutoff (the notch's centre) and order; the notch's width is fixed.
type CustomType = "highpass" | "lowpass" | "bandstop";
type CustomSlot = { spec: FilterSpec; on: boolean };
type ChannelFilters = Record<CustomType, CustomSlot>;
const CUSTOM_HINT = "For advanced users who know what they are doing. If you are not sure, leave this off and use the default filters.";
// Why a custom filter is bypassed at this rate, or null. Valid settings can still
// fail to give finite coefficients (e.g. a high-order band right at Nyquist),
// which applyCustomFilter also bypasses. Cached: it runs for every channel on
// every render, and the answer depends only on the design and rate.
const customProblemCache = new Map<string, string | null>();
function customDesignProblem(spec: FilterSpec, rate: number): string | null {
    const key = `${spec.type}|${spec.order}|${spec.freq}|${spec.width}|${rate}`;
    if (!customProblemCache.has(key)) {
        if (customProblemCache.size > 500) customProblemCache.clear();
        customProblemCache.set(key, designProblem(spec, rate)
            ?? (designSOS(spec, rate) ? null : "its coefficients can't be computed for these settings. Try a lower order."));
    }
    return customProblemCache.get(key) ?? null;
}

// The band-stop is a mains notch here, so it is called one.
const CUSTOM_LABEL: Record<CustomType, string> = { highpass: "High-pass", lowpass: "Low-pass", bandstop: "Notch" };

// Web Serial's read buffer. The default, 255 bytes, is ~30 ms of a 6-channel
// 500 Hz board (8 KB/s): a short main-thread stall (GC, a render, a recording
// write) fills it, the host stops taking USB data, and native-USB boards like
// the UNO R4 drop a sample (a counter jump of 2). 64 KB rides out ~8 s.
const SERIAL_BUFFER_SIZE = 64 * 1024;
// Mid-scale of an n-bit ADC. Samples are centred on it before filtering so the
// EXG scale (2 / 2^bits) maps 0…2^bits-1 to -1…1 on every board, with or without
// a high-pass running.
const adcMid = (bits: number): number => 2 ** (bits - 1);
const CHANNEL_TAB_HEIGHT = 40; // px, the h-10 channel tabs
const ALL_CHANNELS = -1; // custom panel tab that edits every channel at once
// A channel tab's filter values each sit in a pill tinted with the text colour
// (the channel's colour on the selected tab, grey on the others). Its corners
// are as round, for its height, as the default filter buttons' rounded-xl.
const SUMMARY_PILL = "rounded-md bg-[color-mix(in_srgb,currentColor_14%,transparent)] px-1.5 py-px";
const FILTER_ORDER: CustomType[] = ["highpass", "lowpass", "bandstop"];
// Every channel starts with all three off, at these values; the user turns on what they want.
const DEFAULT_CHANNEL_FILTERS: ChannelFilters = {
    highpass: { spec: { type: "highpass", order: 2, freq: 0.1, width: 10 }, on: false },
    lowpass: { spec: { type: "lowpass", order: 2, freq: 30, width: 10 }, on: false },
    bandstop: { spec: { type: "bandstop", order: 2, freq: 50, width: 4 }, on: false },
};

// A cutoff box that keeps what is typed ("0.", "") and passes on only usable
// numbers. Leaving it with an unusable entry puts the last good value back.
// Keeps the typed text while it is not a valid value yet; commits only valid
// numbers, and shows the committed value again on blur.
// A number box that keeps its value inside [min, max]: typing past `max` stops at
// `max`, and on leaving the box a value below `min` (or a fraction where a whole
// number is needed) is pulled to the nearest allowed value. Empty or unreadable
// text goes back to the last good value.
// Rounding for the custom filter boxes. Whole numbers, except a high-pass below
// 1 Hz, which keeps 1 decimal (0.1, 0.5 Hz are common for EEG/ECG).
const wholeNumber = (x: number) => Math.round(x);
const highPassValue = (x: number) => (x < 1 ? Math.round(x * 10) / 10 : Math.round(x));
// One step up (dir 1) or down (-1) for the stepper buttons, wheel and arrow keys.
const wholeStep = (x: number, dir: 1 | -1) => (dir > 0 ? Math.floor(x) + 1 : Math.ceil(x) - 1);
// High-pass steps by 0.1 below 1 Hz, then by 1 Hz: 0.1, 0.2 … 0.9, 1, 2, 3,
// landing on that grid.
const highPassStep = (x: number, dir: 1 | -1) => {
    const e = 1e-9;
    const size = dir > 0 ? (x < 1 - e ? 0.1 : 1) : (x <= 1 + e ? 0.1 : 1);
    return highPassValue(dir > 0 ? Math.floor(x / size + e) * size + size : Math.ceil(x / size - e) * size - size);
};
const WHEEL_STEP = 40; // px of scrolling per step, so a trackpad doesn't race

// A number box that keeps its value inside [min, max]. Typing past `max` stops at
// `max`; on leaving the box the value is rounded (`round`) and pulled up to `min`.
// The ▲/▼ buttons, the mouse wheel over the box and the arrow keys step it
// (`step`), stopping at the limits. Empty or unreadable text goes back to the
// last good value. `onLimit` hears whenever a value is held at a limit.
function SpecInput({ value, onChange, onLimit, disabled, label, round = wholeNumber, step = wholeStep, min = 1, max = Number.POSITIVE_INFINITY }: {
    value: number;
    onChange: (value: number) => void;
    onLimit?: (side: "min" | "max", limit: number) => void;
    disabled?: boolean;
    label: string;
    round?: (value: number) => number;
    step?: (value: number, dir: 1 | -1) => number;
    min?: number;
    max?: number;
}) {
    const [draft, setDraft] = useState(String(value));
    // Follow a value changed from outside (a reset, the All tab, another view):
    // show it unless the text already means it, so typing in progress ("1.")
    // isn't overwritten. Adjusted during render, React's pattern for this.
    const [shown, setShown] = useState(value);
    if (value !== shown) {
        setShown(value);
        if (Number(draft) !== value) setDraft(String(value));
    }
    const high = Math.max(min, max);
    const decimals = round !== wholeNumber;
    const commit = (next: number) => {
        setDraft(String(next));
        if (next !== value) onChange(next);
    };
    const stepBy = (dir: 1 | -1) => {
        if (disabled) return;
        const typed = Number(draft);
        const next = step(draft !== "" && Number.isFinite(typed) ? typed : value, dir);
        if (next > high) onLimit?.("max", high);
        else if (next < min) onLimit?.("min", min);
        commit(Math.min(high, Math.max(min, next)));
    };
    // The wheel needs a non-passive listener to stop the page scrolling; it is
    // re-attached each render so it always steps from the current value.
    const boxRef = useRef<HTMLDivElement>(null);
    const wheelRef = useRef(0);
    useEffect(() => {
        const box = boxRef.current;
        if (!box) return;
        const onWheel = (e: WheelEvent) => {
            if (disabled) return;
            e.preventDefault();
            wheelRef.current += e.deltaMode === 0 ? e.deltaY : Math.sign(e.deltaY) * WHEEL_STEP;
            if (Math.abs(wheelRef.current) < WHEEL_STEP) return;
            stepBy(wheelRef.current < 0 ? 1 : -1); // scroll up to increase
            wheelRef.current = 0;
        };
        box.addEventListener("wheel", onWheel, { passive: false });
        return () => box.removeEventListener("wheel", onWheel);
    });
    const arrow = "flex flex-1 items-center justify-center px-0.5 text-muted-foreground hover:bg-muted hover:text-foreground disabled:pointer-events-none";
    return (
        <div ref={boxRef} className="relative">
            <Input
                type="number" inputMode={decimals ? "decimal" : "numeric"}
                min={min} max={Number.isFinite(high) ? high : undefined} step={decimals ? "any" : 1}
                value={draft}
                disabled={disabled}
                aria-label={label}
                onChange={(e) => {
                    const next = Number(e.target.value);
                    if (e.target.value === "" || !Number.isFinite(next)) return setDraft(e.target.value);
                    if (next > high) { onLimit?.("max", high); return commit(high); } // can't go past the limit
                    setDraft(e.target.value);
                    // Applied as you type only once it's already rounded; the rest waits for blur.
                    if (next >= min && round(next) === next) onChange(next);
                }}
                onBlur={() => {
                    const next = Number(draft);
                    if (draft === "" || !Number.isFinite(next)) return setDraft(String(value));
                    const rounded = round(next);
                    if (rounded < min) onLimit?.("min", min);
                    else if (rounded > high) onLimit?.("max", high);
                    commit(Math.min(high, Math.max(min, rounded)));
                }}
                onKeyDown={(e) => {
                    if (e.key === "Enter") e.currentTarget.blur();
                    else if (e.key === "ArrowUp" || e.key === "ArrowDown") {
                        e.preventDefault(); // our steps, not the browser's
                        stepBy(e.key === "ArrowUp" ? 1 : -1);
                    }
                }}
                title={label}
                // The browser's own spinner is hidden; the ▲/▼ buttons replace it.
                className="h-8 w-full pl-2 pr-5 text-sm tabular-nums [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
            />
            <div className="absolute inset-y-px right-px flex w-4 flex-col overflow-hidden rounded-r-[calc(var(--radius)-3px)]">
                <button type="button" tabIndex={-1} disabled={disabled} aria-label={`Increase ${label}`}
                    onMouseDown={(e) => e.preventDefault()} onClick={() => stepBy(1)} className={arrow}>
                    <ChevronUp size={11} strokeWidth={2.5} />
                </button>
                <button type="button" tabIndex={-1} disabled={disabled} aria-label={`Decrease ${label}`}
                    onMouseDown={(e) => e.preventDefault()} onClick={() => stepBy(-1)} className={arrow}>
                    <ChevronDown size={11} strokeWidth={2.5} />
                </button>
            </div>
        </div>
    );
}

// Re-renders only when `version` changes. The filter handlers in `render` only
// touch refs and dispatchers, so an older copy of them stays correct.
const FilterRows = React.memo(
    function FilterRows({ render }: { version: string; render: () => React.ReactNode }) {
        return <>{render()}</>;
    },
    (previous, next) => previous.version === next.version,
);

const Connection: React.FC<ConnectionProps> = ({
    onPauseChange,
    datastream,
    resetPendingPlot,
    Connection,
    FFT,
    RepForge,
    ECG,
    setSelectedBits,
    isDisplay,
    setIsDisplay,
    setCanvasCount,
    setSelectedChannel,
    selectedChannel,
    canvasCount,
    setSelectedChannels,
    selectedChannels,
    SetCurrentSnapshot,
    currentSnapshot,
    snapShotRef,
    SetZoom,
    Zoom,
    timeBase,
    setTimeBase,
    currentSamplingRate,
    setRatePending,
    setSweepPending,
    ratePending,
    setCurrentSamplingRate,
    accelstream,
    Accel,
    setBandMotionRate, setBufferedBand,
}) => {

    // States and Refs for Connection & Recording
    const [isDeviceConnected, setIsDeviceConnected] = useState<boolean>(false); // Track if the device is connected
    const [isSerial, setIsSerial] = useState(false); // Track if the device is connected

    const [FFTDeviceConnected, setFFTDeviceConnected] = useState<boolean>(false); // Track if the device is connected
    const [RepForgeDeviceConnected, setRepForgeDeviceConnected] = useState<boolean>(false); // Track if RepForge view is active
    const [ECGDeviceConnected, setECGDeviceConnected] = useState<boolean>(false); // Track if ECG view is active
    const [isViewMenuOpen, setIsViewMenuOpen] = useState<boolean>(false); // App switcher popover
    // NPG Lite Band (the device with an accelerometer): EMG only, so no FFT/ECG
    // views and only the muscle filter.
    const [isBand, setIsBand] = useState<boolean>(false);
    const muscleFilterOnly = RepForgeDeviceConnected || isBand;
    const currentView: ViewId = FFTDeviceConnected ? 'fft' : RepForgeDeviceConnected ? 'repforge' : ECGDeviceConnected ? 'ecg' : 'chords';
    const isDeviceConnectedRef = useRef<boolean>(false); // Ref to track if the device is connected
    const isRecordingRef = useRef<boolean>(false); // Ref to track if the device is recording
    const isOldfirmwareRef = useRef<boolean>(false); // Ref to track if the device has old firmware
    // Firmware update dialog (serial boards whose firmware doesn't answer WHORU)
    const [firmwareDialogOpen, setFirmwareDialogOpen] = useState(false);
    const [firmwarePid, setFirmwarePid] = useState<number | null>(null);
    const [firmwareDialogKey, setFirmwareDialogKey] = useState(0);
    const firmwarePortRef = useRef<SerialPort | null>(null);

    // UI States for Popovers and Buttons
    const [isEndTimePopoverOpen, setIsEndTimePopoverOpen] = useState(false);
    const [isAllEnabledChannelSelected, setIsAllEnabledChannelSelected] = useState(false);
    const [isSelectAllDisabled, setIsSelectAllDisabled] = useState(false);
    const [recordingMode, setRecordingMode] = useState<'raw' | 'filtered' | null>(null);
    const recordingActive = recordingMode !== null;
    const [reserving, setReserving] = useState(false);
    const reservationRef = useRef<{ cancelled: boolean } | null>(null);
    // Custom mode replaces the built-in filters; their settings come back when it is switched off.
    const [customMode, setCustomMode] = useState(false);
    // On in custom mode: the built-in selections are kept (so their rows stay
    // as they were) but skipped when filtering.
    const customModeRef = useRef(false);
    const [customTarget, setCustomTarget] = useState(0); // channel tab selected in custom mode
    // Values the All tab shows for a filter the channels don't all share (greyed),
    // last set there.
    const [allFilters, setAllFilters] = useState<ChannelFilters>(DEFAULT_CHANNEL_FILTERS);
    const [channelTop, setChannelTop] = useState(0); // first channel tab in view
    // How many 40 px tabs the channel list shows, measured from its column (the list
    // is its height less a 0.5rem gap, rounded down to whole tabs).
    const [listSlots, setListSlots] = useState(0);
    const channelColumnRef = useCallback((column: HTMLDivElement | null) => {
        if (!column) return;
        const observer = new ResizeObserver(() => {
            if (column.clientHeight === 0) return; // popover closed (hidden): keep the last count
            setListSlots(Math.floor((column.clientHeight - 8 + 1) / CHANNEL_TAB_HEIGHT));
        });
        observer.observe(column);
        return () => observer.disconnect();
    }, []);
    const [isFilterPopoverOpen, setIsFilterPopoverOpen] = useState(false);
    // The Filter popover stays mounted while closed (forceMount), so Radix's own
    // focus moves (into the panel on mount, back to the trigger on unmount) never
    // run. Do them on open/close instead. No trap: the popover is non-modal. Only
    // one of the two Filter popovers is rendered at a time, so one pair of refs.
    const filterTriggerRef = useRef<HTMLButtonElement>(null);
    const filterContentRef = useRef<HTMLDivElement>(null);
    const filterWasOpenRef = useRef(false);
    useEffect(() => {
        const content = filterContentRef.current;
        if (isFilterPopoverOpen) {
            // After the panel is shown (it's display:none until the state flips).
            const frame = requestAnimationFrame(() => content?.focus({ preventScroll: true }));
            filterWasOpenRef.current = true;
            return () => cancelAnimationFrame(frame);
        }
        if (!filterWasOpenRef.current) return; // first render: leave focus alone
        filterWasOpenRef.current = false;
        // Closed with focus inside (Escape), or lost to <body> as the panel hid: back
        // to the trigger. A click elsewhere keeps focus where it went.
        const active = document.activeElement;
        if (!active || active === document.body || content?.contains(active)) filterTriggerRef.current?.focus();
    }, [isFilterPopoverOpen]);
    const [manuallySelected, setManuallySelected] = useState(false); // New state to track manual selection

    // Data States
    const [detectedBits, setDetectedBits] = useState<BitSelection | null>(null); // State to store the detected bits
    const detectedBitsRef = React.useRef<BitSelection>(10);
    const [recordingElapsedTime, setRecordingElapsedTime] = useState<number>(0); // State to store the recording duration
    const [customTimeInput, setCustomTimeInput] = useState<string>(""); // State to store the custom stop time input
    const [leftArrowClickCount, setLeftArrowClickCount] = useState(0); // Track how many times the left arrow is clicked
    const [selectedBitsValue, setSelectedBitsValue] = useState<BitSelection>(10);
    const existingRecordRef = useRef<any | undefined>(undefined);
    const devicenameref = useRef<string>("");

    const samplingrateref = useRef<number>(0);
    const [isPauseState, setIsPauseState] = useState(false);
    // UI Themes & Modes
    // Use resolvedTheme, not theme: the app defaults to the "system" theme
    // setting, so `theme` stays the literal string "system" until the user
    // manually picks light/dark, making `theme === "dark"` false even on a
    // dark system and leaving these elements styled for light mode.
    const { resolvedTheme: theme } = useTheme(); // Current theme of the app
    const isDarkModeEnabled = theme === "dark"; // Boolean to check if dark mode is enabled
    const router = useRouter(); // Use Next.js router for navigation
    // Determine the current theme without redeclaring 'theme'
    const activeTheme: 'light' | 'dark' = isDarkModeEnabled ? 'dark' : 'light';
    // Time and End Time Tracking
    const recordingStartTimeRef = useRef<number>(0);
    const endTimeRef = useRef<number | null>(null); // Ref to store the end time of the recording

    // Serial Port States
    const readerRef = useRef<
        ReadableStreamDefaultReader<Uint8Array> | null | undefined
    >(null); // Ref to store the reader for the serial port
    const writerRef = useRef<WritableStreamDefaultWriter<Uint8Array> | null>(
        null
    );
    const portRef = useRef<SerialPort | null>(null); // Ref to store the serial port

    // Canvas Settings & Channels
    const canvasElementCountRef = useRef<number>(1);
    const maxCanvasElementCountRef = useRef<number>(1);
    const [channelNames, setChannelNames] = useState<string[]>([]);

    // Rep-Forge only ever displays up to MAX_REPFORGE_CHANNELS channels, even
    // if the connected device supports more (some boards have up to 16).
    const getMaxSelectableChannels = () => (
        RepForgeDeviceConnected
            ? Math.min(maxCanvasElementCountRef.current, MAX_REPFORGE_CHANNELS)
            : maxCanvasElementCountRef.current
    );

    const currentFileNameRef = useRef<string>("");
    // NPG Lite Band: accelerometer rows of the current recording, saved to
    // their own file (the accelerometer is not sampled with the channels).
    const accelFileNameRef = useRef<string>("");
    const accelBufferRef = useRef<number[][]>([]);
    const ACCEL_FLUSH_SIZE = 100; // about once a second at 100 Hz
    const ACCEL_COLUMNS = ["AccelX", "AccelY", "AccelZ"]; // raw int16 readings
    // Optional name for the current recording, typed next to the end-time
    // button; applied to the files when the recording stops.
    const [recordingName, setRecordingName] = useState<string>("");
    const recordingNameRef = useRef<string>("");


    // Buffer Management

    const MAX_BUFFER_SIZE = 500;
    // Transport callbacks can outlive the render that started the recording.
    const recordingRowsRef = useRef<number[][]>([]);
    const lastRecordingTimeRef = useRef(0);

    // Loading State
    const [isLoading, setIsLoading] = useState(false); // Track loading state for asynchronous operations
    const [isfftLoading, setIsfftLoading] = useState(false); // Track loading state for asynchronous operations

    // Add these interfaces and refs at the top of your component (with other useRef declarations)
    interface DeviceConfig {
        maxChannels: number;
        sampleLength: number;
        hasBattery: boolean;
        name: string;
    }

    const defaultConfig: DeviceConfig = {
        maxChannels: 3,
        sampleLength: 7, // 3 channels * 2 bytes + 1 byte counter = 7 bytes
        hasBattery: true,
        name: ""
    };

    // Add these refs and states with your other useRef declarations
    const deviceConfigRef = useRef<DeviceConfig>(defaultConfig);

    const [stall, setStall] = useState('');
    const [interruption, setInterruption] = useState('');
    const [streamWarning, setStreamWarning] = useState('');
    const [batteryLevel, setBatteryLevel] = useState<number | null>(null); // Battery level percentage for UI
    const [deviceConfig, setDeviceConfig] = useState<DeviceConfig>(defaultConfig);
    const disconnectIntervalRef = useRef<NodeJS.Timeout | null>(null);

    // Add this function to update device configuration based on name
    const updateDeviceConfiguration = (name: string) => {
        let newConfig: DeviceConfig;

        if (name.includes("3CH")) {
            newConfig = {
                maxChannels: 3,
                sampleLength: 7, // 3 channels * 2 bytes + 1 byte counter = 7 bytes
                hasBattery: true,
                name
            };
            isOldfirmwareRef.current = false; // Mark as new firmware if 3CH device is detected

        } else if (name.includes("6CH")) {
            newConfig = {
                maxChannels: 6,
                sampleLength: 13, // 6 channels * 2 bytes + 1 byte counter = 13 bytes
                hasBattery: true,
                name
            };
            isOldfirmwareRef.current = false; // Mark as new firmware if 3CH device is detected

        } else {
            newConfig = {
                maxChannels: 3,
                sampleLength: 7,
                hasBattery: false,
                name
            };
            isOldfirmwareRef.current = true; // Mark as old firmware if device name doesn't match known patterns

        }

        // Update both ref and state
        deviceConfigRef.current = newConfig;
        setDeviceConfig(newConfig);

        // Update maxCanvasElementCountRef
        maxCanvasElementCountRef.current = newConfig.maxChannels;

        // Update selected channels
        const newChannels = Array.from({ length: newConfig.maxChannels }, (_, i) => i + 1);
        setSelectedChannels(newChannels);

        // Update channel names for UI
        setChannelNames(Array.from({ length: newConfig.maxChannels }, (_, i) => `CH${i + 1}`));

        setBatteryLevel(null);

        console.log("Device config updated:", newConfig);
    };

    const togglePause = () => {
        if (reservationRef.current || isRecordingRef.current) return;
        const newPauseState = !isDisplay;
        setIsDisplay(newPauseState);
        onPauseChange(newPauseState); // Notify parent about the change
        SetCurrentSnapshot(0);
        setLeftArrowClickCount(0);
        setIsPauseState(!newPauseState); // <-- Fix: use the new state
    };


    // Snapshot 0 is the screen frozen at pause; each complete buffered window
    // (up to 5) is one more step back.
    const enabledClicks = snapShotRef.current?.filter(Boolean).length ?? 0;

    // Enable/Disable left arrow button
    const handlePrevSnapshot = () => {
        if (leftArrowClickCount < enabledClicks) {
            setLeftArrowClickCount((prevCount) => prevCount + 1); // Use functional update
        }

        if (currentSnapshot < enabledClicks) {
            SetCurrentSnapshot((prevSnapshot) => prevSnapshot + 1); // Use functional update
        }
    };

    useEffect(() => {
        const enabledChannels = Array.from({ length: getMaxSelectableChannels() }, (_, i) => i + 1);

        const allSelected = selectedChannels.length === enabledChannels.length;
        const onlyOneLeft = selectedChannels.length === enabledChannels.length - 1;

        setIsSelectAllDisabled((allSelected && manuallySelected) || onlyOneLeft);

        // Update the "Select All" button state
        setIsAllEnabledChannelSelected(allSelected);
    }, [selectedChannels, maxCanvasElementCountRef.current, RepForgeDeviceConnected, manuallySelected]);
    useEffect(() => {
        setChannelNames(Array.from({ length: maxCanvasElementCountRef.current }, (_, i) => `CH${i + 1}`));
    }, [maxCanvasElementCountRef.current]);
    const handleSelectAllToggle = () => {
        const enabledChannels = Array.from({ length: getMaxSelectableChannels() }, (_, i) => i + 1);

        if (!isAllEnabledChannelSelected) {
            // Programmatic selection of all channels
            setManuallySelected(false); // Mark as not manual
            setSelectedChannels(enabledChannels); // Select all channels
        } else {
            // RESET functionality
            const savedPorts = JSON.parse(localStorage.getItem('savedDevices') || '[]');
            const portInfo = portRef.current?.getInfo();
            let initialSelectedChannelsRefs: number[] = [1]; // Default to channel 1 if no saved channels are found

            if (portInfo) {

                // Find the device by usbVendorId and usbProductId in savedPorts
                const deviceIndex = savedPorts.findIndex(
                    (saved: SavedDevice) =>
                        saved.deviceName === devicenameref.current && sameUsbPort(saved, portInfo)
                );

                if (deviceIndex !== -1) {
                    // Get the saved channels for the device
                    const savedChannels = savedPorts[deviceIndex].selectedChannels;
                    initialSelectedChannelsRefs = savedChannels?.length > 0 ? savedChannels : [1]; // Load saved channels or default to [1]
                }
            }

            // Set the channels back to saved values (capped for Rep-Forge)
            setSelectedChannels(
                RepForgeDeviceConnected
                    ? initialSelectedChannelsRefs.slice(0, MAX_REPFORGE_CHANNELS)
                    : initialSelectedChannelsRefs
            );
        }

        // Toggle the "Select All" button state
        setIsAllEnabledChannelSelected((prevState) => !prevState);
    };


    const toggleChannel = (channelIndex: number) => {
        // Mark as manually selected and update selectedChannels
        setSelectedChannels((prevSelected) => {
            const isRemoving = prevSelected.includes(channelIndex);
            if (!isRemoving && RepForgeDeviceConnected && prevSelected.length >= MAX_REPFORGE_CHANNELS) {
                toast.error(`Rep-Forge supports up to ${MAX_REPFORGE_CHANNELS} channels at a time.`);
                return prevSelected;
            }

            const updatedChannels = isRemoving
                ? prevSelected.filter((ch) => ch !== channelIndex)
                : [...prevSelected, channelIndex];

            const sortedChannels = updatedChannels.sort((a, b) => a - b);

            if (sortedChannels.length === 0) {
                sortedChannels.push(1);
            }

            // Retrieve saved devices from localStorage and persist selection
            try {
                const savedPorts = JSON.parse(localStorage.getItem('savedDevices') || '[]');
                const portInfo = portRef.current?.getInfo();

                if (portInfo) {
                    const deviceIndex = savedPorts.findIndex(
                        (saved: SavedDevice) => saved.deviceName === devicenameref.current && sameUsbPort(saved, portInfo)
                    );

                    if (deviceIndex !== -1) {
                        savedPorts[deviceIndex].selectedChannels = sortedChannels;
                        localStorage.setItem('savedDevices', JSON.stringify(savedPorts));
                    }
                }
            } catch (e) {
                console.warn('Failed to persist selected channels:', e);
            }

            return sortedChannels;
        });

        setManuallySelected(true);
    };

    // Handle right arrow click (reset count and disable button if needed)
    const handleNextSnapshot = () => {
        if (leftArrowClickCount > 0) {
            setLeftArrowClickCount((prevCount) => prevCount - 1); // Use functional update for more clarity
        }
        if (currentSnapshot > 0) {
            SetCurrentSnapshot((prevSnapshot) => prevSnapshot - 1); // Use functional update for more clarity
        }
    };

    // Added useEffect to sync canvasCount state with the canvasElementCountRef and re-render when isRecordingRef changes
    useEffect(() => {
        canvasElementCountRef.current = canvasCount; // Sync the ref with the state
    }, [canvasCount, isRecordingRef]);


    const handleTimeSelection = (minutes: number | null) => {
        // Function to handle the time selection
        if (minutes === null) {
            endTimeRef.current = null;
            toast.success("Recording set to the maximum of 24 hours");
        } else {
            // If the time is not null, set the end time
            const newEndTimeSeconds = minutes * 60 * 1000;
            if (newEndTimeSeconds > MAX_RECORDING_MS) {
                toast.error("Recording can be at most 24 hours (1440 minutes)");
            } else if (newEndTimeSeconds <= recordingElapsedTime) {
                // Check if the end time is greater than the current elapsed time
                toast.error("End time must be greater than the current elapsed time");
            } else {
                endTimeRef.current = newEndTimeSeconds; // Set the end time
                toast.success(`Recording end time set to ${minutes} minutes`);
            }
        }
    };
    const workerRef = useRef<Worker | null>(null);
    const nextRequestRef = useRef(0);
    type RecordingReply = { error?: string; blob?: Blob; recordings?: RecordingEntry[]; channelCount?: number };
    const pendingRef = useRef(new Map<number, (reply: RecordingReply) => void>());

    // A single worker queues writes, rename, list and downloads. A later click
    // must not replace the handler for an earlier request still in flight.
    const requestRecording = async (action: string, payload: Record<string, unknown> = {}) => {
        const requestId = ++nextRequestRef.current;
        const pending = pendingRef.current;
        try {
            if (!workerRef.current) {
                const worker = new Worker(new URL('../../workers/indexedDBWorker.ts', import.meta.url), {
                    type: 'module',
                });
                workerRef.current = worker;
                worker.onmessage = ({ data }) => {
                    pending.get(data.requestId)?.(data);
                    pending.delete(data.requestId);
                };
                worker.onerror = worker.onmessageerror = () => {
                    worker.terminate();
                    workerRef.current = null;
                    for (const resolve of pending.values()) resolve({ error: 'Recording worker failed.' });
                    pending.clear();
                };
            }
            const worker = workerRef.current;
            const reply = await new Promise<RecordingReply>((resolve) => {
                pending.set(requestId, resolve);
                worker.postMessage({ action, requestId, ...payload });
            });
            if (reply.error) throw new Error(reply.error);
            return reply;
        } catch (error) {
            pending.delete(requestId);
            const detail = error instanceof Error ? error.message : String(error);
            if (action === 'beginRecording') {
                toast.error(`Recording could not start: ${detail}`);
                return;
            }
            if (action === 'write') {
                toast.error(`Recording '${payload.filename}' may be incomplete: ${detail}`);
                if (payload.filename === currentFileNameRef.current || payload.filename === accelFileNameRef.current) {
                    recordingBrokenRef.current = true;
                    stopRecording();
                }
            } else {
                toast.error(`Recording ${action} failed: ${detail}`);
            }
        }
    };

    useEffect(() => {
        const newCount = selectedChannels.length;
        if (typeof setCanvasCount === 'function' && newCount !== canvasElementCountRef.current) {
            setCanvasCount(newCount);
        }
    }, [selectedChannels, setCanvasCount]);

    const flushRecordingRows = () => {
        const data = recordingRowsRef.current;
        const filename = currentFileNameRef.current;
        if (!data.length || !filename) return;
        recordingRowsRef.current = [];
        const timing = signalTimesRef.current.length ? signalTimesRef.current : undefined;
        signalTimesRef.current = [];
        void requestRecording('write', { data, filename, timing, rawADC: recordRawRef.current, acquisition:recordingConfigRef.current });
    };

    const recordRow = (row: number[]) => {
        recordingRowsRef.current.push(row);
        if (recordingRowsRef.current.length >= MAX_BUFFER_SIZE) flushRecordingRows();
        // Stop synchronously, not inside a deferred React state updater.
        const elapsed = wallTimeMs() - recordingStartTimeRef.current;
        if (elapsed >= (endTimeRef.current ?? MAX_RECORDING_MS)) {
            if (markTimerRef.current !== null) return;
            if (endTimeRef.current === null) toast.warning("Recording stopped: the maximum recording time is 24 hours.");
            if (markRecordingRef.current) void handleRecord();
            else stopRecording();
        } else {
            setRecordingElapsedTime(elapsed);
        }
    };

    const displayErrorRef = useRef(false);
    const recordRawRef = useRef(false);
    const activeConfigRef = useRef<Record<string, unknown> | null>(null);
    const recordingConfigRef = useRef<Record<string, unknown> | undefined>(undefined);
    const recordingBrokenRef = useRef(false);
    const markRecordingRef = useRef<null | (() => Promise<void>)>(null);
    const markTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const signalTimesRef = useRef<number[][]>([]);
    const motionTimesRef = useRef<number[][]>([]);
    const recordGap = () => {
        if (isRecordingRef.current) recordingBrokenRef.current = true;
        setStreamWarning('Missing or invalid samples. Check the recording for gaps.');
    };
    const deliverSignal = (row: number[], raw?: number[], arrival?: number, batch?: number, last?: boolean) => {
        // Save all channels before routing to the current view. A lost graphics
        // context must not abort a serial read or the rest of a BLE batch.
        if (isRecordingRef.current) recordRow(raw ?? row.slice());
        try {
            datastream(row, arrival, batch, last);
            displayErrorRef.current = false;
        } catch (error) {
            if (!displayErrorRef.current) {
                console.warn('Signal display failed:', error);
                toast.error('Plot unavailable. Acquisition is still running.');
                displayErrorRef.current = true;
            }
        }
    };

    const flushAccelBuffer = () => {
        const rows = accelBufferRef.current;
        const filename = accelFileNameRef.current;
        if (rows.length === 0 || !filename) return;
        accelBufferRef.current = [];
        const timing = motionTimesRef.current.length ? motionTimesRef.current : undefined;
        motionTimesRef.current = [];
        void requestRecording('write', { data: rows, filename, timing, columns: ACCEL_COLUMNS, acquisition:recordingConfigRef.current });
    };

    // Keep letters, digits, "-" and "_"; spaces become "_".
    const sanitizeRecordingName = (name: string) =>
        name.trim().replace(/\s+/g, "_").replace(/[^A-Za-z0-9_-]/g, "").slice(0, 50);

    const downloadRecording = async (filename?: string, mode: 'all' | 'selection' | 'recovery' = 'all', channels?: number[]) => {
        if (isRecordingRef.current) {
            toast.warning("Stop recording before downloading files.");
            return;
        }
        if (mode === 'recovery') {
            const reply = await requestRecording('saveRecoveryZip');
            if (reply?.blob) {
                saveAs(reply.blob, 'ChordsWeb-RECOVERY-incomplete.zip');
                toast.warning('Recovery may be incomplete. See RECOVERY.json for stored chunk order and metadata.');
            }
            return;
        }
        if (mode === 'selection' && (!channels?.length || !filename)) return false;
        const reply = await requestRecording(filename ? 'saveDataByFilename' : 'saveAsZip', {
            filename, selectedChannels: mode === 'selection' ? channels : undefined,
        });
        if (reply?.blob) {
            const output = mode === 'selection' && filename && channels
                ? filename.replace(/\.csv$/i, `-CH${channels.join('-')}.csv`)
                : filename ?? 'ChordsWeb.zip';
            saveAs(reply.blob, output);
            toast.success("Download started.");
            return true;
        }
    };

    const deleteRecording = async (filename?: string) => {
        if (isRecordingRef.current) {
            toast.warning("Stop recording before deleting files.");
            return false;
        }
        if (await requestRecording(filename ? 'deleteFile' : 'deleteAll', { filename })) {
            return true;
        }
        return false;
    };

    const handlecustomTimeInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
        // Update custom time input with only numeric values
        setCustomTimeInput(e.target.value.replace(/\D/g, ""));
    };

    const handlecustomTimeInputSet = () => {
        if (!customTimeInput.trim()) return; // Enter already applied and cleared the field.
        const time = parseInt(customTimeInput, 10);

        if (time > 0) {
            handleTimeSelection(time); // Proceed with valid time
        } else {
            toast.error("Please enter a valid time in minutes"); // Show error for invalid input
        }

        // Clear the input field after handling
        setCustomTimeInput("");
    };


    const formatPortInfo = useCallback(
        (info: SerialPortInfo, deviceName: string, board?: (typeof BoardsList)[number]) => {
            if (!board && !info?.usbVendorId) {
                return {
                    formattedInfo: "Port with no info",
                    adcResolution: null,
                    channelCount: null,
                    baudRate: null,
                    serialTimeout: null,
                    usbProductId: null, // Add usbProductId to the return value
                };
            }

            if (board) {
                const {
                    adc_resolution,
                    channel_count,
                    sampling_rate,
                    baud_Rate,
                    serial_timeout,
                    device_name,
                } = board;

                // Update state and refs
                const bitSelection = adc_resolution as BitSelection;
                setSelectedBitsValue(bitSelection);
                setSelectedBits(bitSelection);
                detectedBitsRef.current = bitSelection;
                maxCanvasElementCountRef.current = channel_count || 0;

                if (sampling_rate) {
                    setRatePending(false);
                    setCurrentSamplingRate(sampling_rate);
                    samplingrateref.current = sampling_rate;
                }

                return {
                    formattedInfo: (
                        <>
                            {device_name}
                        </>
                    ),
                    adcResolution: adc_resolution,
                    channelCount: channel_count,
                    baudRate: baud_Rate,
                    serialTimeout: serial_timeout,
                    usbProductId: info.usbProductId, // Return usbProductId as well
                };
            }

            // Handle case where no matching board is found
            setDetectedBits(null);
            return {
                formattedInfo: `${deviceName}`,
                adcResolution: null,
                channelCount: null,
                baudRate: null,
                serialTimeout: null,
                usbProductId: info.usbProductId, // Return the usbProductId even if no matching board is found
            };
        },
        [] // Dependency array
    );


    type SavedDevice = {
        usbVendorId: number;
        usbProductId: number;
        baudRate: number;
        serialTimeout: number;
        selectedChannels: number[];
        deviceName?: string; // Add deviceName as an optional property
    };

    // `knownPort`: a port this site already has permission for (e.g. the board
    // that was just flashed); used directly, without the port picker.
    const connectToDevice = async (knownPort?: SerialPort) => {
        if (!mountedRef.current || bleConnecting || bleClosing || bleRef.current) return;
        if (!canPlot()) return; // no WebGL: nothing could be plotted, so don't connect
        try {
            activeConfigRef.current = null;
            if (portRef.current && portRef.current.readable) {
                await disconnectDevice();
            }

            const savedPorts = JSON.parse(localStorage.getItem('savedDevices') || '[]');
            let port: SerialPort | null = knownPort ?? null;
            const ports = await navigator.serial.getPorts();

            // Reuse a remembered board only when it is the only one plugged in.
            // With two or more, show the picker so the user chooses, instead of
            // silently connecting to whichever the browser lists first.
            if (!port && savedPorts.length > 0) {
                const known = ports.filter((p) => {
                    const info = p.getInfo();
                    return savedPorts.some(
                        (saved: SavedDevice) => sameUsbPort(saved, info)
                    );
                });
                port = known.length === 1 ? known[0] : null;
            }

            let baudRate;
            let serialTimeout;

            if (!port) {
                port = await navigator.serial.requestPort();
                const newPortInfo = await port.getInfo();
                const usbProductId = newPortInfo.usbProductId ?? 0;

                const board = BoardsList.find((b) => b.field_pid === usbProductId);
                baudRate = board?.baud_Rate ?? 230400;
                serialTimeout = board?.serial_timeout ?? 2000;
                await port.open({ baudRate, bufferSize: SERIAL_BUFFER_SIZE });
                setIsLoading(true);
            } else {
                setIsLoading(true);
                const info = port.getInfo();
                const savedDevice = savedPorts.find(
                    (saved: SavedDevice) => sameUsbPort(saved, info)
                );

                // Not saved yet (e.g. a just-flashed board): use its board config.
                const pidBoard = BoardsList.find((b) => b.field_pid === info.usbProductId);
                baudRate = savedDevice?.baudRate || pidBoard?.baud_Rate || 230400;
                serialTimeout = savedDevice?.serialTimeout || pidBoard?.serial_timeout || 2000;

                await port.open({ baudRate, bufferSize: SERIAL_BUFFER_SIZE });
            }

            portRef.current = port; // Own the port before acquiring either lock.
            if (port.readable) {
                const reader = port.readable.getReader();
                readerRef.current = reader;
                const writer = port.writable?.getWriter();
                if (writer) {
                    writerRef.current = writer;
                    const whoAreYouMessage = new TextEncoder().encode("WHORU\n");
                    const sendWhoru = () =>
                        writer.write(whoAreYouMessage).catch((error) => {
                            // The writer can already be released by the time this
                            // fires (e.g. the user disconnected before the delay
                            // elapsed) — surface it as a toast instead of an
                            // unhandled rejection/error overlay.
                            console.warn("Failed to send device handshake:", error);
                            toast.error("Could not communicate with the device. Please try reconnecting.");
                        });

                    // Wait for a line that names a known board, but don't hang
                    // forever: old firmware never answers WHORU. On Windows,
                    // opening the port can reset an ESP32 USB board (NPG Lite):
                    // its boot log then arrives first and the firmware may not
                    // be listening yet. So ignore lines that aren't a board name
                    // and resend WHORU every second until one is answered.
                    let whoruName = "";
                    let whoruTimedOut = false;
                    let resendTimer: ReturnType<typeof setInterval> | undefined;
                    const firstSendTimer = setTimeout(() => {
                        sendWhoru();
                        resendTimer = setInterval(sendWhoru, 1000);
                    }, serialTimeout);
                    const whoruTimer = setTimeout(() => {
                        whoruTimedOut = true;
                        reader.cancel().catch(() => { });
                    }, serialTimeout + 4000);
                    const decoder = new TextDecoder();
                    let buffer = "";
                    try {
                        readLines: while (true) {
                            const { value, done } = await reader.read();
                            if (done) break;
                            if (!value) continue;
                            buffer += decoder.decode(value, { stream: true });
                            const lines = buffer.split("\n");
                            buffer = lines.pop() ?? "";
                            for (const line of lines) {
                                const name = line.match(/[A-Za-z0-9\-_\s]+$/)?.[0]?.trim() ?? "";
                                if (name && BoardsList.some((b) => b.chords_id.toLowerCase() === name.toLowerCase())) {
                                    whoruName = name;
                                    break readLines;
                                }
                            }
                            // Old firmware may stream binary data without newlines.
                            if (buffer.length > 4096) buffer = buffer.slice(-256);
                        }
                    } finally {
                        clearTimeout(firstSendTimer);
                        clearInterval(resendTimer);
                        clearTimeout(whoruTimer);
                    }
                    if (whoruTimedOut) {
                        // The cancelled reader is dead; grab a fresh one for streaming.
                        reader.releaseLock();
                        readerRef.current = port.readable.getReader();
                    }
                    const currentPortInfo = port.getInfo();
                    const usbProductId = currentPortInfo.usbProductId ?? 0;

                    // Legacy WHORU reports identity only, not the active rate.
                    const board = boardProfile(whoruName, currentPortInfo);
                    if (!board) {
                        // No (valid) firmware: don't start streaming or open the
                        // visualiser. Release the port for the flasher and go
                        // straight to the update popup.
                        try { await readerRef.current?.cancel(); } catch { }
                        readerRef.current?.releaseLock();
                        readerRef.current = null;
                        writerRef.current?.releaseLock();
                        writerRef.current = null;
                        portRef.current = null;
                        await port.close().catch(() => { });
                        if (!BoardsList.some(b => b.field_pid === usbProductId)) {
                            toast.message('Unrecognized board. Check the Chords firmware before reconnecting.');
                            setIsLoading(false);
                            return;
                        }
                        firmwarePortRef.current = port;
                        setFirmwarePid(usbProductId);
                        setFirmwareDialogKey((k) => k + 1);
                        setFirmwareDialogOpen(true);
                        setIsLoading(false);
                        return;
                    }

                    const extractedName = board.chords_id;
                    devicenameref.current = extractedName;
                    // Do not auto-open a port on PID alone. Migrate only after WHORU
                    // confirmed a unique matching legacy preference for this board.
                    const matches = (entry: SavedDevice) => entry.deviceName === extractedName;
                    let saved: SavedDevice | undefined = savedPorts.find((entry: SavedDevice) =>
                        matches(entry) && sameUsbPort(entry, currentPortInfo));
                    if (!saved && currentPortInfo.usbVendorId !== undefined && currentPortInfo.usbProductId !== undefined) {
                        const older = savedPorts.filter((entry: SavedDevice) => matches(entry) &&
                            entry.usbVendorId == null && entry.usbProductId === currentPortInfo.usbProductId);
                        if (older.length === 1) {
                            saved = older[0] as SavedDevice;
                            saved.usbVendorId = currentPortInfo.usbVendorId;
                        } else {
                            savedPorts.push({deviceName: extractedName, usbVendorId: currentPortInfo.usbVendorId,
                                usbProductId: currentPortInfo.usbProductId, baudRate, serialTimeout, selectedChannels: [1]});
                        }
                        localStorage.setItem('savedDevices', JSON.stringify(savedPorts));
                    }

                    const { formattedInfo, adcResolution, channelCount, baudRate: extractedBaudRate, serialTimeout: extractedSerialTimeout } = formatPortInfo(currentPortInfo, extractedName, board);

                    // Update maxCanvasElementCountRef when connecting a new device
                    if (channelCount) {
                        maxCanvasElementCountRef.current = channelCount; // Ensure the new device’s channel count is applied
                    }

                    const valid = Array.isArray(saved?.selectedChannels) ? saved.selectedChannels.filter(
                        n => Number.isInteger(n) && n > 0 && n <= (channelCount ?? 0)) : [];
                    setSelectedChannels(valid.length ? [...new Set(valid)] : [1]);

                    baudRate = extractedBaudRate ?? baudRate;
                    serialTimeout = extractedSerialTimeout ?? serialTimeout;

                    toast.success("Connection Successful", {
                        description: (
                            <div className="mt-2 flex flex-col space-y-1">
                                <p>Device: {formattedInfo}</p>
                                <p>Product ID: {usbProductId}</p>
                                <p>Baud Rate: {baudRate}</p>
                                {adcResolution && <p>Resolution: {adcResolution} bits</p>}
                                {channelCount && <p>Channel: {channelCount}</p>}
                            </div>
                        ),
                    });

                    const startMessage = new TextEncoder().encode("START\n");
                    setTimeout(() => {
                        writer.write(startMessage).catch((error) => {
                            // Same as above: the writer may already be released
                            // by the time this fires, so catch it instead of
                            // letting it surface as an unhandled rejection.
                            console.warn("Failed to send START command:", error);
                            toast.error("Could not start the data stream. Please try reconnecting.");
                        });
                    }, 2000);
                } else {
                    throw new Error("Writable stream not available");
                }
            } else {
                throw new Error("Readable stream not available");
            }
            setIsSerial(true);


            FFT(false);
            RepForge(false);
            ECG(false);
            setECGDeviceConnected(false);
            setFFTDeviceConnected(false);
            setRepForgeDeviceConnected(false);
            Connection(true);
            setIsDeviceConnected(true);
            onPauseChange(true);
            setIsDisplay(true);
            setCanvasCount(1);
            isDeviceConnectedRef.current = true;
            portRef.current = port;

            resetPendingPlot();
            readData();

            await navigator.wakeLock.request("screen");

        } catch (error) {
            await disconnectDevice();
            setIsSerial(false);
            console.warn("Error connecting to device:", error);
            toast.error("Failed to connect to device.");
        }
        setIsLoading(false);
    };

    // After a firmware flash the board reboots (ESP32 USB boards drop off USB
    // and come back), so wait for its already-permitted port to reappear and
    // then connect without asking the user.
    const reconnectAfterFlash = async () => {
        const pid = firmwarePid;
        // Show "Connecting..." (and disable the Connect buttons) for the whole
        // wait, not only once connectToDevice starts.
        setIsLoading(true);
        try {
            await new Promise((r) => setTimeout(r, 1500));
            const deadline = wallTimeMs() + 15000;
            while (wallTimeMs() < deadline) {
                const ports = await navigator.serial.getPorts();
                const flashedPort = ports.find((p) => pid == null || p.getInfo().usbProductId === pid);
                if (flashedPort) {
                    // Give the new firmware a moment to boot before sending WHORU.
                    await new Promise((r) => setTimeout(r, 1000));
                    await connectToDevice(flashedPort);
                    return;
                }
                await new Promise((r) => setTimeout(r, 500));
            }
            toast.error("Couldn't reconnect after the update", {
                description: "Press RESET on the board, then connect again.",
            });
        } catch (error) {
            console.warn("Reconnect after flashing failed:", error);
        } finally {
            if (mountedRef.current) setIsLoading(false);
        }
    };

    const disconnectDevice = async (): Promise<void> => {
        resetPendingPlot();
        stopRecording();
        try {
            if (portRef.current) {
                if (writerRef.current) {
                    const stopMessage = new TextEncoder().encode("STOP\n");
                    try {
                        await writerRef.current.write(stopMessage);
                    } catch (error) {
                        console.warn("Failed to send STOP command:", error);
                    }
                    if (writerRef.current) {
                        writerRef.current.releaseLock();
                        writerRef.current = null;
                    }
                }
                setIsSerial(false);
                snapShotRef.current?.fill(false);
                if (readerRef.current) {
                    try {
                        await readerRef.current.cancel();
                    } catch (error) {
                        console.warn("Failed to cancel reader:", error);
                    }
                    if (readerRef.current) {
                        readerRef.current.releaseLock();
                        readerRef.current = null;
                    }
                }

                // Close port
                const openPort = portRef.current;
                portRef.current = null;
                await openPort.close();
                setIsDeviceConnected(false); // Update connection state
                setFFTDeviceConnected(false);
                setRepForgeDeviceConnected(false);
                FFT(false);
                RepForge(false);
                ECG(false);
                setECGDeviceConnected(false);
                toast.message("Disconnected from device", {
                    action: {
                        label: "Reconnect",
                        onClick: () => connectToDevice(),
                    },
                });
            }
        } catch (error) {
            console.warn("Error during disconnection:", error);
        } finally {
            setIsDeviceConnected(false);
            isDeviceConnectedRef.current = false;
            // Reset pause/rewind state too — this runs whether the user
            // clicked Disconnect or the device dropped out physically, and
            // either way stale pause state shouldn't carry into the next
            // connection.
            setIsDisplay(true);
            onPauseChange(true);
            setIsPauseState(false);
            setLeftArrowClickCount(0);
            SetCurrentSnapshot(0);
            Connection(false);
        }

    };
    const SERVICE_UUID = "4fafc201-1fb5-459e-8fcc-c5c9c331914b";
    const DATA_CHAR_UUID = "beb5483e-36e1-4688-b7f5-ea07361b26a8";
    const CONTROL_CHAR_UUID = "0000ff01-0000-1000-8000-00805f9b34fb";
    // NPG Lite Band: accelerometer (LIS3DH) notifications. Each notification
    // holds one or more 7-byte records: 1 counter + int16 X, Y, Z (big-endian).
    const IMU_CHAR_UUID = "5a153fa9-7be0-400c-8ef8-d84502b31c4d";
    const imuCharRef = useRef<EventTarget | null>(null);

    const lastBleCounter = useRef<number | null>(null);
    interface BluetoothRemoteGATTCharacteristicExtended extends EventTarget {
        value?: DataView;
    }
    // Add these to your component's refs
    const notchFiltersRef = useRef<Notch[]>([]);
    const onehighRef = useRef<HighPassFilter[]>([]);
    const EXGFiltersRef = useRef<EXGFilter[]>([]);
    const bleRef = useRef<BleNotifications | null>(null);
    const mountedRef = useRef(false);

    // // Initialize filters when device connects or channel count changes
    // useEffect(() => {
    //     if (maxCanvasElementCountRef.current > 0) {
    //         notchFiltersRef.current = Array.from({ length: maxCanvasElementCountRef.current }, () => new Notch());
    //         EXGFiltersRef.current = Array.from({ length: maxCanvasElementCountRef.current }, () => new EXGFilter());
    //         onehighRef.current = Array.from({ length: maxCanvasElementCountRef.current }, () => new HighPassFilter());

    //         // Set initial filter parameters
    //         // onehighRef.current.forEach(filter => filter.setbits(500));
    //         onehighRef.current.forEach(filter => filter.setSamplingRate(500));
    //         notchFiltersRef.current.forEach(filter => filter.setbits(500));
    //         EXGFiltersRef.current.forEach(filter => filter.setbits("12", 500));
    //     }
    // }, [maxCanvasElementCountRef.current]);
    const processSample = (dataView: DataView, arrival?: number, batch?: number, last?: boolean, timing?:BandTime): void => {
        const config = deviceConfigRef.current;

        if (dataView.byteLength !== config.sampleLength) {
            console.log("Unexpected sample length: " + dataView.byteLength);
            return;
        }

        const sampleCounter = dataView.getUint8(0);

        if (lastBleCounter.current !== null) {
            const expected = (lastBleCounter.current + 1) % 256;
            if (sampleCounter !== expected) {
                if (activeConfigRef.current) recordGap();
            }
        }
        lastBleCounter.current = sampleCounter;
        const channelData = [sampleCounter];
        const raw = isRecordingRef.current && recordRawRef.current ? [sampleCounter] : undefined;

        for (let channel = 0; channel < config.maxChannels; channel++) {
            const sample = dataView.getUint16(1 + (channel * 2), false);
            raw?.push(sample);
            // Centre on mid-scale so the ADC range maps to -1…1 (before the rate is
            // measured, the same -1…1 without DSP). Raw recordings keep ADC counts.
            const mid = adcMid(detectedBitsRef.current);
            const centred = sample - mid;
            channelData.push(!samplingrateref.current ? centred / mid :
                applyCustomFilter(channel, notchFiltersRef.current[channel].process(
                    EXGFiltersRef.current[channel].process(
                        onehighRef.current[channel].process(centred, customModeRef.current ? 0 : appliedHPFiltersRef.current[channel] || 0),
                        customModeRef.current ? 0 : appliedEXGFiltersRef.current[channel] || 0
                    ),
                    customModeRef.current ? 0 : appliedFiltersRef.current[channel] || 0
                ))
            );
        }

        if (timing) {
            Object.assign(channelData, {deviceTime:timing});
            if (isRecordingRef.current) signalTimesRef.current.push([timing.seq,timing.us,timing.flags]);
        }
        deliverSignal(channelData, raw, arrival, batch, last);
    };
    function handleNotification(event: Event, sample: (counter: number) => void): number {
        const target = event.target as BluetoothRemoteGATTCharacteristicExtended;
        if (!target.value) {
            return 0;
        }

        const config = deviceConfigRef.current;
        const value = target.value;

        // accept any whole number of samples.
        if (value.byteLength > 0 && value.byteLength % config.sampleLength === 0) {
            const arrival = arrivalTimeMs();
            const batch = value.byteLength / config.sampleLength;
            for (let i = 0; i < value.byteLength; i += config.sampleLength) {
                sample(value.getUint8(i));
                processSample(new DataView(value.buffer, value.byteOffset + i, config.sampleLength),
                    arrival, batch, i + config.sampleLength === value.byteLength);
            }
            return value.byteLength / config.sampleLength;
        }
        console.log("Unexpected packet length: " + value.byteLength);
        return 0;
    }

    function handleIMUNotification(event: Event): void {
        const target = event.target as BluetoothRemoteGATTCharacteristicExtended;
        const value = target.value;
        if (!value) return;
        const { rows, trailingBytes } = decodeImu(value);
        if (trailingBytes || !rows.length) console.warn("Malformed IMU notification", value.byteLength);
        // Recording consumes every complete raw row, independent of display pacing or pause.
        if (isRecordingRef.current && accelFileNameRef.current) {
            accelBufferRef.current.push(...rows);
            if (accelBufferRef.current.length >= ACCEL_FLUSH_SIZE) flushAccelBuffer();
        }
        accelstream?.(rows);
    }

    // (Re)build the BLE filters for a sampling rate. New instances, so no
    // state computed with the old coefficients carries over.
    function setupBleFilters(channelCount: number, rate: number): void {
        notchFiltersRef.current = Array.from({ length: channelCount }, () => new Notch());
        EXGFiltersRef.current = Array.from({ length: channelCount }, () => new EXGFilter());
        onehighRef.current = Array.from({ length: channelCount }, () => new HighPassFilter());
        onehighRef.current.forEach(filter => filter.setSamplingRate(rate));
        notchFiltersRef.current.forEach(filter => filter.setbits(rate));
        EXGFiltersRef.current.forEach(filter => filter.setbits(String(detectedBitsRef.current), rate));
    }
    // Function to get battery icon based on level
    const getBatteryIcon = (level: number | null) => {
        if (level === null) return <BatteryWarning size={30} />;

        if (level <= 10) return <Battery
            size={30}
            className="text-red-500 animate-blink"
        />;
        if (level <= 20.0 && level > 10.0) return <BatteryLow size={30} />;
        if (level <= 70.0 && level > 20.0) return <BatteryMedium size={30} />;
        if (level > 70) return <BatteryFull size={30} />;
        return <BatteryFull size={30} />;
    };

    // Function to get battery color based on level
    const getBatteryColor = (level: number | null) => {
        if (level === null) return "text-red-500";

        if (level <= 20.0 && level > 10.0) return "text-red-500";
        if (level <= 70.0 && level > 20.0) return "text-orange-500";
        if (level > 70) return "text-green-500";
        return "text-green-500";
    };

    async function connectBLE(): Promise<void> {
        if (!mountedRef.current || bleConnecting || bleClosing || isDeviceConnectedRef.current) return;
        if (!canPlot()) return; // no WebGL: nothing could be plotted, so don't connect
        bleConnecting = true;
        let stream: BleNotifications | null = null;
        try {
            setIsfftLoading(true);
            const nav = navigator as any;
            if (!nav.bluetooth?.requestDevice) {
                // Where Web Bluetooth isn't on by default (e.g. Chrome on Linux) it sits
                // behind a flag. The flag's address is a link; Chrome may refuse to open
                // chrome:// pages from a website, so a click also copies it.
                // globalThis, not window: same object in the browser, and it also exists
                // where there's no window (the tests run this code outside a browser).
                if (globalThis.isSecureContext) {
                    const flag = "chrome://flags/#enable-web-bluetooth";
                    toast.error("Web Bluetooth is off in this browser.", {
                        description: (
                            <span>
                                Turn it on: open{" "}
                                <a href={flag} target="_blank" rel="noreferrer" className="break-all font-medium underline underline-offset-2"
                                    onClick={() => {
                                        navigator.clipboard?.writeText(flag).then(
                                            () => toast.success("Link copied. If it didn't open, paste it into the address bar."),
                                            () => undefined);
                                    }}>
                                    {flag}
                                </a>
                                , set &quot;Web Bluetooth&quot; to Enabled, then click Relaunch. Or use USB serial.
                            </span>
                        ),
                    });
                } else {
                    toast.error("Web Bluetooth is unavailable. Open this page over HTTPS, check your browser’s Bluetooth settings, or use USB serial.");
                }
                return;
            }

            const device = await nav.bluetooth.requestDevice({
                filters: [{ namePrefix: "NPG" }],
                optionalServices: [SERVICE_UUID, BATTERY_CHAR_UUID ? BATTERY_CHAR_UUID : ""].filter(Boolean),
            });

            if (!mountedRef.current) return;

            const server = device.gatt;
            if (!server) throw new DOMException('No Bluetooth GATT support', 'NotSupportedError');
            stream = new BleNotifications(server);
            bleRef.current = stream;
            resetPendingPlot();
            const onLinkLost = () => {
                if (bleRef.current !== stream || !isDeviceConnectedRef.current) return;
                if (activeConfigRef.current || isRecordingRef.current)
                    setInterruption('Bluetooth disconnected. Check any recording for missing data.');
                void disconnect();
            };
            await stream.connect(device, () => server.connect(), onLinkLost);
            if (bleRef.current !== stream) return;
            const service = await stream.wait<StreamService>(server.getPrimaryService(SERVICE_UUID));
            const controlChar = await stream.wait(service.getCharacteristic(CONTROL_CHAR_UUID));
            const dataChar = await stream.wait(service.getCharacteristic(DATA_CHAR_UUID));
            const info = await stream.wait(readBandInfo(() => service.getCharacteristic(INFO_UUID)));
            if (bleRef.current !== stream) return;
            let signalRows = 0, motionRows = 0, windowStart: number | undefined;
            // Absence or an explicit low-MTU reply selects the older path;
            // a failed read must not start a second or ambiguous stream.
            const enhanced = info ? await stream.wait(sessionCharacteristic(() => service.getCharacteristic(SESSION_UUID))) : null;
            if (bleRef.current !== stream) return;
            const tag = enhanced ? 1 + crypto.getRandomValues(new Uint8Array(1))[0] % 255 : 0;
            const session = info && enhanced ? new BandSession(tag, info.channels, info.signal, info.xyz) : null;
            activeConfigRef.current = info ? {...info, protocol: session ? '0.2-pilot' : '0.1',
                tag:session?.tag, bits:12, revision:1, encoding:'unsigned BE', transport:'BLE',
                timing: session ? 'device microseconds, estimated per batch' : 'independent counters; no common clock'} : null;
            const payload = info ? new Delivery() : null;
            let lastMotion = arrivalTimeMs();
            setStall('');
            setStreamWarning('');
            setBufferedBand?.(!!session);
            setInterruption('');
            const legacy = info ? undefined : legacyLiteProfile(device.name || '');
            // A stale GATT service must not turn a normal Lite into a Band.
            const imu = info?.xyz === 0 || legacy?.band === false ? null : enhanced ?? await stream.subscribeIMU(
                () => service.getCharacteristic(IMU_CHAR_UUID), event => {
                    if (bleRef.current !== stream) return;
                    const view = (event.target as BluetoothRemoteGATTCharacteristicExtended).value;
                    if (view) {
                        if (payload?.receive('motion', view, 7)) recordGap();
                        if (view.byteLength && view.byteLength % 7 === 0) {
                            motionRows += view.byteLength / 7;
                            lastMotion = arrivalTimeMs();
                        }
                    }
                    handleIMUNotification(event);
                }
            );
            if (bleRef.current !== stream) return;
            // Leave the previous channel configuration intact if IMU setup fails.
            if (info?.xyz && !imu) throw Error('Band reports motion but its characteristic is missing');
            updateDeviceConfiguration(info ? `NPG-Lite-Band-${info.channels}CH` : device.name || "");

            // updateDeviceConfiguration writes the ref synchronously before START.
            const channelCount = deviceConfigRef.current.maxChannels;
            console.log("Initializing filters for", channelCount, "channels");
            // NPG boards send 12-bit samples; set it before any filter or sample uses it.
            detectedBitsRef.current = 12;

            // A validated Band is still a Band when its optional IMU is absent.
            const bandProfile = !!info || (legacy?.band ?? imu !== null);
            resetSessionFilters(channelCount, bandProfile);
            const hint = info?.signal ?? cachedBleRate(device.id, legacy?.rate ?? 0);
            const initialRate = hint || 125;
            // A known display scale can wrap immediately while the independent
            // measurement still protects filters and raw startup recordings.
            setSweepPending(!hint);
            setBandMotionRate(info?.xyz ?? 0);
            if (info) setupBleFilters(channelCount, info.signal);
            // The device hint and early estimates are display scales only.
            samplingrateref.current = info?.signal ?? 0;
            setCurrentSamplingRate(initialRate);
            setRatePending(!info);
            lastBleCounter.current = null;

            // Try to get battery characteristic if device supports it
            if (deviceConfigRef.current.hasBattery && BATTERY_CHAR_UUID) {
                try {
                    const batteryChar = await stream.wait(service.getCharacteristic(BATTERY_CHAR_UUID));
                    await stream.subscribe(batteryChar, (event) => {
                        const target = event.target as BluetoothRemoteGATTCharacteristicExtended;
                        if (target.value && target.value.byteLength === 1) {
                            const batteryValue = target.value.getUint8(0);
                            setBatteryLevel(batteryValue);

                            // Show battery notifications based on level
                            if (batteryValue <= 10) {
                                toast.error("Very low battery! Please recharge immediately.");
                            } else if (batteryValue === 20) {
                                toast.warning(`Battery is low at ${batteryValue}%. Consider recharging soon.`);
                            } else if (batteryValue === 99) {
                                toast.success("Battery fully charged.");
                            }
                        }
                    });
                } catch (error) {
                    console.log("Battery characteristic not available:", error);
                }
            }

            if (bleRef.current !== stream) return;
            // Always validate the hint afresh. Start timing with actual data,
            // not GATT setup or the completion of the START write.
            let lastData = lastMotion;
            let displayRate = initialRate;
            // Only an unknown device needs the short preview. Replace a known
            // scale with a different rate only after sustained measurement.
            const monitor = createSignalMonitor(undefined, hint ? undefined : rate => {
                if (Math.abs(rate - initialRate) > initialRate * 0.05) {
                    displayRate = rate;
                    setCurrentSamplingRate(rate);
                }
            });
            let ack: Promise<void> | undefined;
            let lastStatus = lastMotion;
            if (enhanced && session && info) {
                let ready!: () => void;
                ack = new Promise<void>(resolve => { ready = resolve; });
                await stream.subscribe(enhanced, event => {
                    if (bleRef.current !== stream) return;
                    const data = (event.target as BluetoothRemoteGATTCharacteristicExtended).value;
                    if (!data) return;
                    try {
                        const packet = session.decode(data);
                        if (!packet) return;
                        const now = arrivalTimeMs();
                        if (packet.gap) recordGap();
                        if (packet.type === 3) {
                            lastStatus = now;
                            if (packet.marker && markTimerRef.current !== null) stopRecording();
                            ready();
                            if(session.ended) { setInterruption('The Band stopped streaming.'); void disconnect(); }
                            return;
                        }
                        if (packet.type === 1) {
                            if (packet.gap) setupBleFilters(channelCount,info.signal);
                            const n = packet.rows.length;
                            for (let i=0; i<n; ++i) {
                                const row = packet.rows[i];
                                const view = new DataView(new ArrayBuffer(1 + row.values.length*2));
                                view.setUint8(0,row.seq & 255);
                                row.values.forEach((value,j)=>view.setUint16(1+2*j,value));
                                processSample(view,now,n,i===n-1,row);
                            }
                            lastData = now;
                            if (windowStart === undefined) windowStart = now;
                            else signalRows += n;
                        } else {
                            const rows: ImuRow[] = packet.rows.map(row => {
                                const [x,y,z] = row.values;
                                return Object.assign([row.seq & 255,x,y,z] as ImuRow,{deviceTime:row});
                            });
                            if (isRecordingRef.current && accelFileNameRef.current) {
                                for (const row of packet.rows) {
                                    motionTimesRef.current.push([row.seq,row.us,row.flags]);
                                    accelBufferRef.current.push([row.seq & 255,...row.values]);
                                }
                                if (accelBufferRef.current.length >= ACCEL_FLUSH_SIZE) flushAccelBuffer();
                            }
                            lastMotion = now; motionRows += rows.length;
                            accelstream?.(rows);
                        }
                    } catch { recordGap(); }
                });
            } else await stream.subscribe(dataChar, event => {
                if (bleRef.current !== stream) return;
                const now = arrivalTimeMs();
                const view = (event.target as BluetoothRemoteGATTCharacteristicExtended).value;
                if (view && payload?.receive('signal', view, 1 + 2 * channelCount)) recordGap();
                const count = handleNotification(event, monitor.sample);
                if (!count) return;
                if (windowStart === undefined) {
                    windowStart = now;
                    payload?.window(1); // align payload and rate windows
                    motionRows = 0;
                } else signalRows += count;
                lastData = now;
                const rate = monitor.finish(now);
                // Delivery timing must never retune a device-declared acquisition clock.
                if (info || rate === null) return;
                setupBleFilters(channelCount, rate);
                samplingrateref.current = rate;
                if (rate !== displayRate) setCurrentSamplingRate(rate);
                displayRate = rate;
                rememberBleRate(device.id, rate);
                setRatePending(false);
            });
            if (bleRef.current !== stream) return;
            const startWrite = controlChar.writeValue(new TextEncoder().encode(session ? `START2 ${tag}` : 'START'));
            await stream.wait(Promise.all([startWrite, ack]), 3000);
            if (!server.connected) throw Error('Disconnected during START');
            if (bleRef.current !== stream) return;
            markRecordingRef.current = session ? () => controlChar.writeValue(new TextEncoder().encode(`MARK ${tag}`)) : null;
            imuCharRef.current = imu;
            const hasAccel = imu !== null;

            // Update all relevant state with the new channel count
            setSelectedChannels(Array.from({ length: channelCount }, (_, i) => i + 1));
            maxCanvasElementCountRef.current = channelCount;

            FFT(false);
            RepForge(false);
            ECG(false);
            setECGDeviceConnected(false);
            setFFTDeviceConnected(false);
            setRepForgeDeviceConnected(false);
            Connection(true);
            setIsDeviceConnected(true);
            setIsDisplay(true);
            setCanvasCount(1);
            isDeviceConnectedRef.current = true;
            setSelectedBitsValue(12);
            setSelectedBits(12);
            detectedBitsRef.current = 12;
            setSelectedChannel(1);
            Accel?.(hasAccel);
            setIsBand(bandProfile);

            // Clear any existing interval
            if (disconnectIntervalRef.current) {
                clearInterval(disconnectIntervalRef.current);
                disconnectIntervalRef.current = null;
            }
            disconnectIntervalRef.current = setInterval(() => {
                if (bleRef.current !== stream) return;
                const now = arrivalTimeMs();
                if (!server.connected || now - lastData >= 5000) {
                    onLinkLost();
                    return;
                }
                if (info) {
                    const warning = session && now-lastStatus > 3500 ? 'Device status delayed' :
                        now-lastData >= 1000 ? 'Stream stalled' : info.xyz && now-lastMotion >= 1000 ? 'Motion stalled' : '';
                    setStall(warning);
                    if (warning && isRecordingRef.current) recordingBrokenRef.current = true;
                }
                // Observe traffic passively. No periodic ATT reads during streaming.
                if (info && windowStart !== undefined && now - windowStart >= 1900) {
                    const seconds = (now - windowStart) / 1000;
                    const received = payload?.window(seconds);
                    const signal = Math.round(signalRows / seconds);
                    const motion = Math.round(motionRows / seconds);
                    const mismatch = Math.abs(signal - info.signal) > info.signal * 0.1 ||
                        (info.xyz && Math.abs(motion - info.xyz) > info.xyz * 0.1);
                    const broken = received && (received.signal || received.motion || received.invalid);
                    if (broken) setStreamWarning('Stream interrupted. Check the recording for gaps.');
                    else {
                        const rateMessage = 'Receiving data at an unexpected rate.';
                        setStreamWarning(previous => previous && previous !== rateMessage ? previous : mismatch ? rateMessage : '');
                    }
                    signalRows = motionRows = 0;
                    windowStart = now;
                }
            }, 1000);

            console.log("Connected with", channelCount, "channels");

        } catch (error) {
            if (!stream) {
                const name = error instanceof Error ? error.name : '';
                // Chromium uses NotFoundError for both cancellation and an unavailable adapter.
                const adapterMissing = error instanceof Error && /bluetooth adapter/i.test(error.message);
                if (!mountedRef.current || name === 'AbortError' || (name === 'NotFoundError' && !adapterMissing)) return;
                const blocked = ['SecurityError', 'NotAllowedError', 'NotSupportedError'].includes(name);
                toast.error(blocked
                    ? 'Bluetooth access is blocked or unavailable. Check Bluetooth permissions in your browser and system settings, or use USB serial.'
                    : 'Could not open the Bluetooth device list. Check that Bluetooth is on and try again.');
                return;
            }
            if (bleRef.current === stream) {
                bleRef.current = null;
                resetPendingPlot();
                setRatePending(false);
                imuCharRef.current = null;
                setBatteryLevel(null);
                activeConfigRef.current = null;
                setBandMotionRate(0);
                setBufferedBand?.(false);
                await stream.close();
                if (mountedRef.current) toast.error("BLE setup failed. Please reconnect the device.");
            }
            console.warn("BLE connection failed:", error);
        } finally {
            bleConnecting = false;
            if (mountedRef.current && !bleClosing) setIsfftLoading(false);
        }
    }

    // Add the BATTERY_CHAR_UUID constant with your other UUIDs
    const BATTERY_CHAR_UUID = "f633d0ec-46b4-43c1-a39f-1ca06d0602e1"; // Battery characteristic UUID

    async function disconnect(): Promise<void> {
        const stream = bleRef.current;
        if (!stream) return bleClosing ?? undefined;
        bleRef.current = null;
        markRecordingRef.current = null;
        setStall('');
        setStreamWarning('');
        activeConfigRef.current = null;
        setBandMotionRate(0);
        resetPendingPlot();
        setRatePending(false);
        imuCharRef.current = null;
        bleClosing = stream.close().finally(() => {
            bleClosing = null;
            if (mountedRef.current && !bleConnecting) setIsfftLoading(false);
        });
        try {
            if (mountedRef.current) setIsfftLoading(true);
            if (isRecordingRef.current) recordingBrokenRef.current = true;
            stopRecording();
            isDeviceConnectedRef.current = false;
            setIsDeviceConnected(false); // Update connection state
            setFFTDeviceConnected(false);
            setRepForgeDeviceConnected(false);
            FFT(false);
            RepForge(false);
            ECG(false);
            setECGDeviceConnected(false);
            Connection(false);

            setIsDisplay(true);
            onPauseChange(true);
            setIsPauseState(false);
            setLeftArrowClickCount(0);
            SetCurrentSnapshot(0);

            // Reset battery and accelerometer state
            setBatteryLevel(null);
            Accel?.(false);
            setIsBand(false);
            // Reset device configuration
            deviceConfigRef.current = defaultConfig;
            maxCanvasElementCountRef.current = 1;
            setChannelNames([]);
            setSelectedChannels([1]);

            // Clear the sample monitoring interval
            if (disconnectIntervalRef.current) {
                clearInterval(disconnectIntervalRef.current);
                disconnectIntervalRef.current = null;
            }

            await bleClosing;
            if (!mountedRef.current) return;
            toast.message("Disconnected from device", {
                action: {
                    label: "Reconnect",
                    onClick: () => connectBLE(),
                },
            });

        } catch (error) {
            console.log("Error during disconnection: " + (error instanceof Error ? error.message : error));
        }
    }

    // Add cleanup on unmount
    useEffect(() => {
        mountedRef.current = true;
        return () => {
            mountedRef.current = false;
            recordingBrokenRef.current = true;
            stopRecording();
            if (disconnectIntervalRef.current) {
                clearInterval(disconnectIntervalRef.current);
                disconnectIntervalRef.current = null;
            }
            if (bleRef.current) {
                disconnect();
            }
        };
    }, []);


    const appliedFiltersRef = React.useRef<{ [key: number]: number }>({});
    const appliedEXGFiltersRef = React.useRef<{ [key: number]: number }>({});
    const [, forceUpdate] = React.useReducer((x) => x + 1, 0);
    const [, forceEXGUpdate] = React.useReducer((x) => x + 1, 0);
    const appliedHPFiltersRef = React.useRef<{ [key: number]: number }>({});
    const [, forceHPFUpdate] = React.useReducer((x) => x + 1, 0);

    // Custom Butterworth filters, used in custom mode in place of the built-in
    // ones. Each channel has a high-pass, low-pass and notch, each with its
    // own settings and on/off, run one after another.
    const [channelFilters, setChannelFiltersState] = useState<Readonly<Record<number, ChannelFilters>>>({});
    const channelFiltersRef = useRef(channelFilters);
    const setChannelFilters = (next: Readonly<Record<number, ChannelFilters>>) => {
        channelFiltersRef.current = next;
        setChannelFiltersState(next);
    };
    const filtersFor = (channel: number) => channelFilters[channel] ?? DEFAULT_CHANNEL_FILTERS;
    const setChannelFilter = (channel: number, type: CustomType, patch: Partial<CustomSlot>) => {
        const current = channelFiltersRef.current[channel] ?? DEFAULT_CHANNEL_FILTERS;
        // Removed or added back: start from rest, without history from before.
        if (patch.on !== undefined && patch.on !== current[type].on) delete customBankRef.current[channel]?.[type];
        setChannelFilters({ ...channelFiltersRef.current, [channel]: { ...current, [type]: { ...current[type], ...patch } } });
    };
    // The "All" tab: gives every channel the same filter of this type.
    const setAllChannelsFilter = (channels: number, type: CustomType, slot: CustomSlot) => {
        const next = { ...channelFiltersRef.current };
        for (let channel = 0; channel < channels; channel++) {
            const current = next[channel] ?? DEFAULT_CHANNEL_FILTERS;
            if (slot.on !== current[type].on) delete customBankRef.current[channel]?.[type];
            next[channel] = { ...current, [type]: slot };
        }
        setChannelFilters(next);
    };
    // Channels in custom mode: state for the menu, mirrored in a ref for the sample loop.
    const [customChannels, setCustomChannelsState] = useState<ReadonlySet<number>>(() => new Set());
    const appliedCustomRef = useRef<ReadonlySet<number>>(customChannels);
    const setCustomChannels = (next: ReadonlySet<number>) => {
        appliedCustomRef.current = next;
        setCustomChannelsState(next);
    };
    // One filter per channel and type, rebuilt when its design or the sampling rate changes.
    const customBankRef = useRef<Partial<Record<CustomType, { spec: FilterSpec; rate: number; filter: SosFilter | null }>>[]>([]);

    const applyCustomFilter = (channel: number, value: number): number => {
        if (!appliedCustomRef.current.has(channel)) return value;
        const filters = channelFiltersRef.current[channel] ?? DEFAULT_CHANNEL_FILTERS;
        const rate = samplingrateref.current;
        const banks = (customBankRef.current[channel] ??= {});
        for (const type of FILTER_ORDER) {
            const { spec, on } = filters[type];
            if (!on) continue;
            let bank = banks[type];
            if (!bank || bank.spec !== spec || bank.rate !== rate) {
                // New design or rate: rebuild, so no state from old coefficients carries over.
                const sos = designSOS(spec, rate);
                bank = banks[type] = { spec, rate, filter: sos ? new SosFilter(sos) : null };
            }
            if (bank.filter) value = bank.filter.process(value); // null: invalid at this rate, bypassed
        }
        return value;
    };

    const setCustomFilter = (channels: number[], on: boolean) => {
        const next = new Set(appliedCustomRef.current);
        channels.forEach((channel) => {
            if (on) next.add(channel);
            else next.delete(channel);
            delete customBankRef.current[channel]; // start from rest when switched back on
        });
        setCustomChannels(next);
    };

    const removeEXGFilter = (channelIndex: number) => {
        delete appliedEXGFiltersRef.current[channelIndex]; // Remove the filter for the channel
        forceEXGUpdate(); // Trigger re-render

    };

    // Function to handle frequency selection
    const handleFrequencySelectionEXG = (channelIndex: number, frequency: number) => {
        appliedEXGFiltersRef.current[channelIndex] = frequency; // Update the filter for the channel
        forceEXGUpdate(); //Trigger re-render

    };

    // Function to set the same filter for all channels
    const applyEXGFilterToAllChannels = (channels: number[], frequency: number) => {
        channels.forEach((channelIndex) => {
            appliedEXGFiltersRef.current[channelIndex] = frequency; // Set the filter for the channel
        });
        forceEXGUpdate(); // Trigger re-render

    };
    // Function to remove the filter for all channels
    const removeEXGFilterFromAllChannels = (channels: number[]) => {
        channels.forEach((channelIndex) => {
            delete appliedEXGFiltersRef.current[channelIndex]; // Remove the filter for the channel
        });
        forceEXGUpdate(); // Trigger re-render

    };
    // Set defaults before the first sample, not when rate detection rebuilds the filters.
    function resetSessionFilters(channelCount: number, band: boolean) {
        setCustomChannels(new Set());
        customBankRef.current = [];
        setChannelFilters({});
        setCustomMode(false);
        customModeRef.current = false;
        appliedFiltersRef.current = {};
        appliedEXGFiltersRef.current = {};
        appliedHPFiltersRef.current = {};
        for (let channel = 0; channel < channelCount; channel++) {
            appliedHPFiltersRef.current[channel] = 1;
            if (band) appliedEXGFiltersRef.current[channel] = 4;
        }
    }

    const removeHPFilter = (channelIndex: number) => {
        delete appliedHPFiltersRef.current[channelIndex]; // Remove the filter for the channel
        forceHPFUpdate(); // Trigger re-render
    };
    // Function to turn the high-pass filter on for a channel
    const handleHPFSelection = (channelIndex: number, value: number) => {
        appliedHPFiltersRef.current[channelIndex] = value; // Update the filter for the channel
        forceHPFUpdate(); // Trigger re-render
    };
    // Function to set the high-pass filter for all channels
    const applyHPFToAllChannels = (channels: number[], value: number) => {
        channels.forEach((channelIndex) => {
            appliedHPFiltersRef.current[channelIndex] = value; // Set the filter for the channel
        });
        forceHPFUpdate(); // Trigger re-render
    };
    // Function to remove the high-pass filter for all channels
    const removeHPFFromAllChannels = (channels: number[]) => {
        channels.forEach((channelIndex) => {
            delete appliedHPFiltersRef.current[channelIndex]; // Remove the filter for the channel
        });
        forceHPFUpdate(); // Trigger re-render
    };

    const removeNotchFilter = (channelIndex: number) => {
        delete appliedFiltersRef.current[channelIndex]; // Remove the filter for the channel
        forceUpdate(); // Trigger re-render
    };
    // Function to handle frequency selection
    const handleFrequencySelection = (channelIndex: number, frequency: number) => {
        appliedFiltersRef.current[channelIndex] = frequency; // Update the filter for the channel
        forceUpdate(); //Trigger re-render
    };

    // Function to set the same filter for all channels
    const applyFilterToAllChannels = (channels: number[], frequency: number) => {
        channels.forEach((channelIndex) => {
            appliedFiltersRef.current[channelIndex] = frequency; // Set the filter for the channel
        });
        forceUpdate(); // Trigger re-render
    };

    // Function to remove the filter for all channels
    const removeNotchFromAllChannels = (channels: number[]) => {
        channels.forEach((channelIndex) => {
            delete appliedFiltersRef.current[channelIndex]; // Remove the filter for the channel
        });
        forceUpdate(); // Trigger re-render
    };
    useEffect(() => {
        setSelectedChannels(selectedChannels)

    }, [selectedChannels]);


    // Function to read data from a connected device and process it
    const readData = async (): Promise<void> => {
        const buffer: number[] = [];
        let previous: number | null = null;
        const HEADER_LENGTH = 3; // Length of the packet header
        const NUM_CHANNELS = maxCanvasElementCountRef.current; // Number of channels in the data packet
        resetSessionFilters(NUM_CHANNELS, false);
        const PACKET_LENGTH = NUM_CHANNELS * 2 + HEADER_LENGTH + 1; // Total length of each packet
        const SYNC_BYTE1 = 0xc7; // First synchronization byte to identify the start of a packet
        const SYNC_BYTE2 = 0x7c; // Second synchronization byte
        const END_BYTE = 0x01; // End byte to signify the end of a packet
        const ADC_MID = adcMid(detectedBitsRef.current);
        // WHORU identifies the frame format. Treat the profile rate as the
        // initial setting, not permanent proof of the firmware's clock.
        const monitor = samplingrateref.current ? createSignalMonitor(samplingrateref.current) : null;
        const filtersAt = (rate: number) => Array.from({ length: NUM_CHANNELS }, () => {
            const notch = new Notch(), exg = new EXGFilter(), high = new HighPassFilter();
            notch.setbits(rate);
            high.setSamplingRate(rate);
            exg.setbits(detectedBitsRef.current.toString(), rate);
            return { notch, exg, high };
        });
        let filters = monitor ? filtersAt(samplingrateref.current) : [];
        try {
            while (isDeviceConnectedRef.current) {
                const streamData = await readerRef.current?.read(); // Read data from the device
                if (streamData?.done) {
                    // Check if the data stream has ended
                    console.log("Thank you for using our app!"); // Log a message when the stream ends
                    break; // Exit the loop if the stream is done
                }
                if (!streamData) break;
                const now = arrivalTimeMs();
                // A Web Serial read can end anywhere, even between the two sync bytes.
                // Only discard a candidate after its header or terminator fails.
                for (const byte of streamData.value) buffer.push(byte);
                let offset = 0;
                while (offset + PACKET_LENGTH <= buffer.length) {
                    if (buffer[offset] !== SYNC_BYTE1 || buffer[offset + 1] !== SYNC_BYTE2 ||
                        buffer[offset + PACKET_LENGTH - 1] !== END_BYTE) {
                        offset++;
                        continue;
                    }
                    const counter = buffer[offset + 2];
                    monitor?.sample(counter);
                    const row = [counter];
                    // Raw recordings keep the device ADC counts, not the -1…1 display values.
                    const raw = isRecordingRef.current && recordRawRef.current ? [counter] : undefined;
                    for (let channel = 0; channel < NUM_CHANNELS; channel++) {
                        const pos = offset + HEADER_LENGTH + channel * 2;
                        const count = (buffer[pos] << 8) | buffer[pos + 1];
                        raw?.push(count);
                        const value = count - ADC_MID;
                        const filter = filters[channel];
                        if (!filter) {
                            row.push(value / ADC_MID);
                            continue;
                        }
                        const builtIn = !customModeRef.current;
                        const high = filter.high.process(value, builtIn ? appliedHPFiltersRef.current[channel] || 0 : 0);
                        const exg = filter.exg.process(high, builtIn ? appliedEXGFiltersRef.current[channel] : 0);
                        row.push(applyCustomFilter(channel, filter.notch.process(exg, builtIn ? appliedFiltersRef.current[channel] : 0)));
                    }
                    deliverSignal(row, raw);
                    if (previous !== null && counter !== (previous + 1) % 256) {
                        console.warn(`Signal counter discontinuity: ${previous} → ${counter}`);
                    }
                    previous = counter;
                    offset += PACKET_LENGTH;
                }
                // Compact once per read, retaining at most one partial frame.
                if (offset) buffer.splice(0, offset);
                const rate = monitor?.finish(now);
                if (rate && isDeviceConnectedRef.current) {
                    filters = filtersAt(rate);
                    samplingrateref.current = rate;
                    setCurrentSamplingRate(rate);
                }
            }
        } catch (error) {
            console.warn("Error reading from device:", error); // Handle any errors that occur during the read process
        } finally {
            await disconnectDevice(); // Ensure the device is disDeviceConnected when finished
        }
    };

    // Function to handle the recording process
    const handleRecord = async () => {
        if (reservationRef.current) return;
        if (isRecordingRef.current) {
            if (!markRecordingRef.current) return stopRecording();
            if (markTimerRef.current !== null) return;
            // Retain arrivals until the device has sent both queue tails. A lost
            // marker or write failure never certifies a shortened recording.
            const file = currentFileNameRef.current;
            const fail = () => {
                if (currentFileNameRef.current !== file || markTimerRef.current === null) return;
                recordGap(); stopRecording();
                // A late boundary must not close a new recording in the same session.
                setInterruption('Recording boundary not confirmed. Reconnect the Band.');
                void disconnect();
            };
            markTimerRef.current = setTimeout(fail, 6000);
            try { await markRecordingRef.current(); } catch { fail(); }

        } else {
            // Reserve both names before showing Record or accepting any rows.
            const reservation = { cancelled: false };
            reservationRef.current = reservation;
            setReserving(true);
            lastRecordingTimeRef.current = Math.max(wallTimeMs(), lastRecordingTimeRef.current + 1);
            const now = new Date(lastRecordingTimeRef.current);
            const base = `ChordsWeb-${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}-` +
                `${String(now.getHours()).padStart(2, '0')}${String(now.getMinutes()).padStart(2, '0')}${String(now.getSeconds()).padStart(2, '0')}-${String(now.getMilliseconds()).padStart(3, '0')}`;

            const files = [`${base}.csv`];
            if (imuCharRef.current) files.push(`${base}-Accel.csv`);
            const reply = await requestRecording('beginRecording', {files});
            reservationRef.current = null;
            setReserving(false);
            if (!reply) return;
            if (reservation.cancelled) {
                // Retire only our own empty reservations; no samples were accepted.
                void requestRecording('finishRecording', {files, interrupted: false, cancelEmpty: true});
                return;
            }
            currentFileNameRef.current = files[0];
            accelFileNameRef.current = files[1] ?? '';
            accelBufferRef.current = [];
            // Fix the saved representation at Record, independent of live DSP startup.
            recordRawRef.current = !!activeConfigRef.current || !samplingrateref.current;
            recordingConfigRef.current = activeConfigRef.current ? {...activeConfigRef.current, hostStartUTC:new Date().toISOString(),
                signalUnits:'device ADC counts before host filtering', motionUnits:'signed device codes'} : undefined;
            signalTimesRef.current = []; motionTimesRef.current = []; recordingBrokenRef.current = false;
            isRecordingRef.current = true;
            recordingRowsRef.current = [];
            recordingStartTimeRef.current = wallTimeMs();
            setRecordingElapsedTime(0);
            setRecordingMode(recordRawRef.current ? 'raw' : 'filtered');
        }
    };

    const stopRecording = () => {
        if (reservationRef.current) reservationRef.current.cancelled = true;
        if (!isRecordingRef.current) return;
        if (markTimerRef.current !== null) clearTimeout(markTimerRef.current);
        markTimerRef.current = null;
        isRecordingRef.current = false;
        setRecordingElapsedTime(0);
        setRecordingMode(null);
        setIsDisplay(true);

        recordingStartTimeRef.current = 0;
        existingRecordRef.current = undefined;

        flushRecordingRows();
        flushAccelBuffer();
        const files = [currentFileNameRef.current, accelFileNameRef.current].filter(Boolean);
        void requestRecording('finishRecording', {files, interrupted: recordingBrokenRef.current, requirePair: !!accelFileNameRef.current});
        const base = currentFileNameRef.current.replace(/\.csv$/i, "");
        currentFileNameRef.current = "";
        accelFileNameRef.current = "";

        // Name typed during the recording: it replaces the "ChordsWeb" prefix,
        // the date and time stay (e.g. "Arm_test-20261211-154530.csv").
        const name = sanitizeRecordingName(recordingNameRef.current);
        recordingNameRef.current = "";
        setRecordingName("");

        // Both writes are queued before rename. The menu reads on open.
        if (name && base) {
            void requestRecording('renameRecording', { base, newBase: base.replace(/^ChordsWeb/, name), files });
        }
    };

    // Function to format time from seconds into a "MM:SS" string format
    const formatTime = (milliseconds: number): string => {
        // Not via Date: its UTC hours wrap to 00 at 24 h (the recording maximum).
        const totalSeconds = Math.floor(milliseconds / 1000);
        const hours = String(Math.floor(totalSeconds / 3600)).padStart(2, '0');
        const minutes = String(Math.floor((totalSeconds % 3600) / 60)).padStart(2, '0');
        const seconds = String(totalSeconds % 60).padStart(2, '0');
        return `${hours}:${minutes}:${seconds}`;
    };

    // Switch which application view is shown for the already-connected device,
    // without tearing down and re-establishing the Serial/BLE connection.
    const switchToView = (view: ViewId) => {
        if (!isDeviceConnected) return;

        if (view !== 'chords' && !samplingrateref.current) {
            toast.message('Waiting for a confirmed sample rate. Try again when the SPS is shown.');
            return;
        }
        Connection(view === 'chords');
        FFT(view === 'fft');
        RepForge(view === 'repforge');
        ECG(view === 'ecg');
        setFFTDeviceConnected(view === 'fft');
        setRepForgeDeviceConnected(view === 'repforge');
        setECGDeviceConnected(view === 'ecg');

        // Filters are view-specific — reset them on every app switch so a
        // filter chosen in one view doesn't silently keep applying in another.
        appliedFiltersRef.current = {};
        appliedEXGFiltersRef.current = {};
        appliedHPFiltersRef.current = {};
        setCustomChannels(new Set());
        customBankRef.current = [];
        setChannelFilters({});
        setCustomMode(false);
        customModeRef.current = false;
        forceUpdate();
        forceEXGUpdate();

        // High-pass filter stays on by default in every view.
        applyHPFToAllChannels(Array.from({ length: maxCanvasElementCountRef.current }, (_, i) => i), 1);

        if (isBand) {
            // Band keeps its muscle filter preset in every view.
            applyEXGFilterToAllChannels(Array.from({ length: maxCanvasElementCountRef.current }, (_, i) => i), 4);
        }

        if (view === 'fft') {
            setSelectedChannel(1);
            handleFrequencySelectionEXG(0, 3);
        }

        if (view === 'ecg') {
            // Single channel; start on CH1 with the ECG filter on every channel
            // so switching channels keeps a clean trace.
            setSelectedChannel(1);
            applyEXGFilterToAllChannels(Array.from({ length: maxCanvasElementCountRef.current }, (_, i) => i), 1);
        }

        if (view === 'repforge') {
            // Rep-Forge only supports up to MAX_REPFORGE_CHANNELS at a time,
            // even if more are selected coming from the other views.
            setSelectedChannels((prev) =>
                prev.length > MAX_REPFORGE_CHANNELS ? prev.slice(0, MAX_REPFORGE_CHANNELS) : prev
            );
        }
    };


    // Zoom + time base, shared by the settings popover of every visualizer.
    const viewControls = (
        <>
            {/* Zoom Controls */}
            <div className={`relative w-full flex flex-col ${!isDisplay ? "" : "items-start"} text-sm`}>
                {/* Zoom Level label positioned at top left with margin/padding */}
                <p className="mb-2 text-xs justify-start font-semibold text-gray-500">
                    <span className="font-bold text-gray-600">Zoom Level:</span> {Zoom}x
                </p>
                <div className="relative w-[28rem] flex items-center rounded-lg py-2 border border-gray-300 dark:border-gray-600">
                    {/* Button for setting Zoom to 1 */}
                    <button
                        className="text-gray-700 dark:text-gray-400 mx-2 min-w-9 px-2 py-1 text-center border rounded hover:bg-gray-200 dark:hover:bg-gray-700"
                        onClick={() => SetZoom(1)}
                    >
                        1
                    </button>

                    <input
                        type="range"
                        min="1"
                        max="10"
                        value={Zoom}
                        onChange={(e) => SetZoom(Number(e.target.value))}
                        style={{
                            background: `linear-gradient(to right, rgb(101, 136, 205) ${((Zoom - 1) / 9) * 100}%, rgb(165, 165, 165) ${((Zoom - 1) / 9) * 11}%)`,
                        }}
                        className="flex-1 h-[0.15rem] rounded-full appearance-none bg-gray-800 focus:outline-none focus:ring-0 slider-input"
                    />

                    {/* Button for setting Zoom to 10 */}
                    <button
                        className="text-gray-700 dark:text-gray-400 mx-2 min-w-9 px-2 py-1 text-center border rounded hover:bg-gray-200 dark:hover:bg-gray-700"
                        onClick={() => SetZoom(10)}
                    >
                        10
                    </button>
                </div>
            </div>

            {/* Time-Base Selection */}
            {isDisplay && (
                <div className="relative w-full flex flex-col items-start  text-sm">
                    <p className="mb-2 text-xs font-semibold text-gray-500">
                        <span className="font-bold text-gray-600">Time Base:</span> {timeBase} Seconds
                    </p>
                    <div className="relative w-[28rem] flex items-center rounded-lg py-2 border border-gray-300 dark:border-gray-600">
                        {/* Buttons & Slider */}
                        <button
                            className="text-gray-700 dark:text-gray-400 mx-2 min-w-9 px-2 py-1 text-center border rounded hover:bg-gray-200 dark:hover:bg-gray-700"
                            onClick={() => setTimeBase(1)}
                        >
                            1
                        </button>
                        <input
                            type="range"
                            min="1"
                            max="10"
                            value={timeBase}
                            onChange={(e) => setTimeBase(Number(e.target.value))}
                            style={{
                                background: `linear-gradient(to right, rgb(101, 136, 205) ${((timeBase - 1) / 9) * 100}%, rgb(165, 165, 165) ${((timeBase - 1) / 9) * 11}%)`,
                            }}
                            className="flex-1 h-[0.15rem] rounded-full appearance-none bg-gray-200 focus:outline-none focus:ring-0 slider-input"
                        />
                        <button
                            className="text-gray-700 dark:text-gray-400 mx-2 min-w-9 px-2 py-1 text-center border rounded hover:bg-gray-200 dark:hover:bg-gray-700"
                            onClick={() => setTimeBase(10)}
                        >
                            10
                        </button>
                    </div>
                </div>
            )}
        </>
    );

    // Custom mode: the built-in filters are switched off and each channel runs
    // its own high-pass, low-pass and notch, set from tabs here.
    const customProblemFor = (spec: FilterSpec) =>
        currentSamplingRate > 0 ? customDesignProblem(spec, currentSamplingRate) : null;
    const allChannels = channelNames.map((_, i) => i);
    const switchCustomMode = (on: boolean) => {
        if (on === customMode) return;
        // The built-in selections stay as they are, so their rows don't change
        // when custom mode is switched off again.
        customModeRef.current = on;
        if (on) {
            // Each channel starts with all three filters off, or keeps its settings from earlier.
            setChannelFilters(Object.fromEntries(allChannels.map((channel) =>
                [channel, channelFiltersRef.current[channel] ?? DEFAULT_CHANNEL_FILTERS])));
            setCustomFilter(allChannels, true);
        } else {
            setCustomFilter(allChannels, false);
        }
        setCustomMode(on);
    };
    const slotProblem = (slot: CustomSlot) => slot.on ? customProblemFor(slot.spec) : null;
    // Problems go to the stream warning toast, naming the channel and filter.
    const customIssue = (() => {
        for (const channel of customChannels) {
            const name = channelNames[channel] ?? `CH${channel + 1}`;
            const filters = filtersFor(channel);
            for (const type of FILTER_ORDER) {
                const problem = slotProblem(filters[type]);
                if (problem) return `${name} ${CUSTOM_LABEL[type].toLowerCase()} is bypassed: ${problem}`;
            }
            // Both still run, but together they block the whole signal.
            const { highpass, lowpass } = filters;
            if (highpass.on && lowpass.on && highpass.spec.freq >= lowpass.spec.freq) {
                return `${name}: the high-pass cutoff (${highpass.spec.freq} Hz) must be below the low-pass cutoff (${lowpass.spec.freq} Hz), or almost no signal gets through.`;
            }
        }
        return null;
    })();
    // A channel's filters in numbers, each in a pill: high-pass – low-pass | notch,
    // the notch struck through as it is cut out. `label` spells it out.
    // Frequencies in the summary: at most 1 decimal.
    const hz = (x: number) => String(+x.toFixed(1));
    // The widest values possible at this rate (cutoffs stay below Nyquist): whole Hz,
    // or a high-pass like "0.8" below 1 Hz. The high-pass and low-pass pills always
    // take this width, so the column never moves as you type and the pills line up.
    const nyquistDigits = currentSamplingRate > 0 ? String(Math.floor(currentSamplingRate / 2)).length : 3;
    const widestLp = "8".repeat(nyquistDigits);
    const widestHp = nyquistDigits >= 4 ? widestLp : "0.8";
    // The notch is last in the tab, so it only reserves room for the longest notch
    // of all channels (usually "50"): no blank space after it.
    const widestNotch = channelNames.reduce((widest, _, i) => {
        const { bandstop } = filtersFor(i);
        const notch = hz(bandstop.spec.freq); // shown even when off (greyed)
        return notch.length > widest.length ? notch : widest;
    }, "");
    // A pill at least as wide as `widest` (an unseen copy in the same cell), text centred.
    const fixedPill = (text: string, widest: string, off?: boolean) => (
        <span className={cn("inline-grid justify-items-center", SUMMARY_PILL, off && "opacity-40")}>
            <span className="col-start-1 row-start-1">{text}</span>
            <span aria-hidden className="invisible col-start-1 row-start-1">{widest}</span>
        </span>
    );
    const summaryPills = (hp: string, lp: string, notch: string, on = { hp: true, lp: true, notch: true }) => (
        <span className="inline-flex items-center gap-1 tabular-nums">
            {fixedPill(hp, widestHp, !on.hp)}
            <span className={cn(!on.hp && !on.lp && "opacity-40")}>–</span>
            {fixedPill(lp, widestLp, !on.lp)}
            <span aria-hidden className="mx-0.5 h-3 w-px bg-current opacity-30" />
            {/* Struck through with one diagonal line, drawn over the digits. */}
            <span className={cn(SUMMARY_PILL, !on.notch && "opacity-40")}>
                <span className="relative inline-block px-px after:absolute after:inset-x-0 after:top-1/2 after:h-[1.5px] after:-translate-y-1/2 after:-rotate-[25deg] after:rounded-full after:bg-current">{notch}</span>
            </span>
        </span>
    );
    // Every filter stays in the summary; one that's turned off is greyed, not hidden.
    const customSummary = (channel: number) => summaryOf(filtersFor(channel));
    const summaryOf = ({ highpass, lowpass, bandstop }: ChannelFilters): { text: React.ReactNode; label: string } => {
        const [hp, lp, notch] = [highpass, lowpass, bandstop].map((slot) => hz(slot.spec.freq));
        const passes = highpass.on && lowpass.on ? `passes ${hp} to ${lp} Hz`
            : highpass.on ? `passes above ${hp} Hz` : lowpass.on ? `passes below ${lp} Hz` : null;
        const label = [passes, bandstop.on ? `notch at ${notch} Hz` : null].filter(Boolean).join(", ") || "No filter";
        return { label, text: summaryPills(hp, lp, notch, { hp: highpass.on, lp: lowpass.on, notch: bandstop.on }) };
    };
    // Tab -1 is "All", above the channels: an edit there sets every channel the same.
    const showAll = channelNames.length > 1;
    const selected = customTarget === ALL_CHANNELS && showAll
        ? ALL_CHANNELS
        : Math.min(Math.max(0, customTarget), Math.max(0, channelNames.length - 1));
    const allSelected = selected === ALL_CHANNELS;
    const tabOffset = showAll ? 1 : 0; // the All tab takes the first 40 px of the list
    const selectedName = allSelected ? "All channels" : channelNames[selected] ?? `CH${selected + 1}`;
    // All shows a filter as on when every channel has it on with the same cutoff
    // and order, however that came about (set on All, or channel by channel).
    // Otherwise it's greyed, at the value last set on All.
    const allShown = Object.fromEntries(FILTER_ORDER.map((type) => {
        const first = filtersFor(0)[type];
        const shared = channelNames.every((_, i) => {
            const own = filtersFor(i)[type];
            return own.on && own.spec.freq === first.spec.freq && own.spec.order === first.spec.order;
        });
        return [type, shared ? first : { ...allFilters[type], on: false }];
    })) as ChannelFilters;
    const selectedFilters = allSelected ? allShown : filtersFor(selected);
    const allSummary = summaryOf(allShown);
    // Cutoff limits for the selected tab: inside 0 Hz to Nyquist (the notch's whole
    // 4 Hz band too), and the high-pass kept below the low-pass when both are on.
    const nyquist = currentSamplingRate > 0 ? currentSamplingRate / 2 : Number.POSITIVE_INFINITY;
    // Limits are whole Hz like the values, except a high-pass below 1 Hz.
    const topHz = Math.ceil(nyquist) - 1; // largest whole Hz below Nyquist
    type Limits = { min: number; max: number; minWhy: string; maxWhy: string };
    const cutoffLimits = (type: CustomType): Limits => {
        const { highpass, lowpass, bandstop } = selectedFilters;
        const belowNyquist = `must stay below half the sampling rate (${nyquist} Hz)`;
        if (type === "highpass") {
            const lp = lowpass.spec.freq;
            const underLp = lowpass.on && lp < nyquist;
            return {
                min: 0.1, minWhy: "must be at least 0.1 Hz",
                max: underLp ? (lp > 1 ? Math.ceil(lp) - 1 : highPassValue(lp - 0.1)) : topHz,
                maxWhy: underLp ? `must stay below the low-pass (${hz(lp)} Hz)` : belowNyquist,
            };
        }
        if (type === "lowpass") {
            return {
                min: highpass.on ? Math.floor(highpass.spec.freq) + 1 : 1,
                minWhy: highpass.on ? `must stay above the high-pass (${hz(highpass.spec.freq)} Hz)` : "must be at least 1 Hz",
                max: topHz, maxWhy: belowNyquist,
            };
        }
        const half = bandstop.spec.width / 2;
        const band = `needs its ${bandstop.spec.width} Hz band between 0 Hz and ${nyquist} Hz (half the sampling rate)`;
        return { min: Math.floor(half) + 1, max: Math.ceil(nyquist - half) - 1, minWhy: band, maxWhy: band };
    };
    // A value held at its limit says why, in one toast that replaces the last one.
    const limitWarning = (message: string) => toast.warning(message, { id: "custom-filter-limit", duration: 5000 });
    const setSelectedFilter = (type: CustomType, patch: Partial<CustomSlot>) => {
        if (allSelected) {
            const slot = { ...selectedFilters[type], ...patch };
            setAllFilters({ ...allFilters, [type]: slot });
            setAllChannelsFilter(channelNames.length, type, slot);
        }
        else setChannelFilter(selected, type, patch);
    };
    // The graph shows the selected channel's filters together, as they run.
    const graphSos = currentSamplingRate > 0
        ? FILTER_ORDER.flatMap((type) => {
            const { spec, on } = selectedFilters[type];
            return on ? designSOS(spec, currentSamplingRate) ?? [] : [];
        })
        : [];
    const graphEdges = FILTER_ORDER.flatMap((type) => {
        const { spec, on } = selectedFilters[type];
        return on ? [spec.freq] : [];
    });

    const filterHeader = (
        <div className="mb-3 flex items-center justify-between gap-4 border-b border-border pb-3">
            <span className="flex items-center gap-2 text-sm font-semibold">
                <FilterIcon size={15} /> Filter
            </span>
            <Tip label={<span className="block max-w-56">{CUSTOM_HINT}</span>}>
                <label className="flex cursor-pointer items-center gap-2 text-sm font-medium">
                    Custom
                    <Switch
                        checked={customMode}
                        onCheckedChange={switchCustomMode}
                        aria-label="Custom filters"
                        aria-description={CUSTOM_HINT}
                        className="data-[state=checked]:bg-green-700"
                    />
                </label>
            </Tip>
        </div>
    );

    // Folder-style channel tabs open into one panel: a row per filter with its
    // cutoff and a remove/add button, and the selected channel's response below.
    const channelTabs = showAll ? [ALL_CHANNELS, ...channelNames.keys()] : [...channelNames.keys()];
    // A tab's name and its summary. The name column has one width for all tabs
    // (it fits "CH16"), so the summaries line up.
    const tabLabel = (i: number, active: boolean) => {
        const summary = i === ALL_CHANNELS ? allSummary : customSummary(i);
        // Each channel in its plot colour, as in the settings channel buttons.
        const color = i === ALL_CHANNELS ? undefined : getCustomColor(i, activeTheme);
        return (
            <>
                <span className={cn("min-w-10 text-sm font-semibold", active ? "text-foreground" : "text-foreground/75")}
                    style={color ? { color } : undefined}>{i === ALL_CHANNELS ? "All" : channelNames[i]}</span>
                <span title={summary.label} aria-label={summary.label}
                    style={active && color ? { color } : undefined}
                    className={cn("text-[11px] font-medium", active ? "text-foreground" : "text-muted-foreground")}>
                    {summary.text}
                </span>
            </>
        );
    };
    // Page dots for the channel list: a page is as many channels as fit below All.
    const channelsInView = Math.max(1, listSlots - tabOffset);
    const pageCount = listSlots > 0 ? Math.ceil(channelNames.length / channelsInView) : 1;
    const lastTop = Math.max(0, channelNames.length - channelsInView); // furthest the list scrolls
    const currentPage = channelTop >= lastTop ? pageCount - 1 : Math.floor(channelTop / channelsInView);
    // The selected channel's plot colour, used for its tab, the panel outline, the
    // checkboxes and the graph. All has none and uses the theme's colours.
    const accent = allSelected ? undefined : getCustomColor(selected, activeTheme);
    const customPanel = (
        <div className="flex max-w-full">
            {/* The channel list takes no height of its own: the panel's rows and graph set
                it, and many channels scroll. It is 1 px wider so the selected tab opens into
                the panel and sits above it. */}
            <div ref={channelColumnRef} className="relative shrink-0">
            {/* Unseen copy of the tabs, 0 px tall, that sizes the column to its widest
                tab, so no summary is cut and there's no spare space. */}
            <div aria-hidden className="invisible h-0 overflow-hidden pl-3">
                {channelTabs.map((i) => (
                    <div key={i} className="flex gap-2 whitespace-nowrap px-[calc(0.5rem+1px)]">{tabLabel(i, true)}</div>
                ))}
                {/* The widest tab possible, so even "No filter" everywhere keeps the same width. */}
                <div className="flex gap-2 whitespace-nowrap px-[calc(0.5rem+1px)]">
                    <span className="min-w-10 text-sm font-semibold">CH16</span>
                    <span className="text-[11px] font-medium">{summaryPills(widestHp, widestLp, widestNotch)}</span>
                </div>
            </div>
            <div role="tablist" aria-orientation="vertical" aria-label="Channels"
                // Shows whole tabs only (its height rounds down to 40 px steps) and snaps to
                // them. A selected tab scrolled out of view hands over to the nearest one in
                // view, so the selection never hides.
                ref={(list) => {
                    if (!list || list.dataset.placed) return;
                    list.dataset.placed = "1"; // once per mount: start with the selected tab on top
                    list.scrollTop = Math.max(0, selected) * CHANNEL_TAB_HEIGHT;
                }}
                onScroll={(e) => {
                    const list = e.currentTarget;
                    // The All tab is pinned on top, so scrollTop counts channels only:
                    // `top` is the first channel in view below it.
                    const top = Math.round(list.scrollTop / CHANNEL_TAB_HEIGHT);
                    const last = top + Math.max(1, Math.floor((list.clientHeight + 1) / CHANNEL_TAB_HEIGHT) - tabOffset) - 1;
                    setChannelTop(top);
                    if (allSelected) return; // All never scrolls away
                    if (selected < top) setCustomTarget(top);
                    else if (selected > last) setCustomTarget(last);
                }}
                // No scrollbar: the page dots on its left show where you are.
                className={cn("absolute -right-px bottom-2 left-3 top-0 z-10 flex h-[round(down,calc(100%_-_0.5rem),40px)] snap-y snap-mandatory flex-col overflow-y-auto overflow-x-hidden [scrollbar-width:none] [&::-webkit-scrollbar]:hidden",
                    // Snap channels to just below the pinned All tab.
                    showAll && "scroll-pt-10",
                )}>
                {channelTabs.map((i) => {
                    const active = i === selected;
                    const color = i === ALL_CHANNELS ? undefined : getCustomColor(i, activeTheme);
                    return (
                        <button
                            key={i === ALL_CHANNELS ? "all" : channelNames[i]}
                            type="button"
                            role="tab"
                            aria-selected={active}
                            onClick={() => setCustomTarget(i)}
                            style={active && color ? { borderColor: color } : undefined}
                            className={cn(
                                // 40 px tall, so the tabs keep the height they had. The 1 px of
                                // padding on inactive tabs stands in for the active tab's left border.
                                "flex h-10 shrink-0 snap-start items-center gap-2 whitespace-nowrap rounded-l-md text-left transition-colors",
                                // All stays pinned on top; channels scroll under it.
                                i === ALL_CHANNELS && "sticky top-0 z-10 bg-popover",
                                active
                                    ? "border border-r-0 border-input bg-popover px-2"
                                    : "mr-px px-[calc(0.5rem+1px)] hover:bg-muted",
                            )}
                        >
                            {tabLabel(i, active)}
                        </button>
                    );
                })}
            </div>
            {pageCount > 1 && (
                // One dot per page of channels; the filled one is in view. A dot scrolls to
                // its page. A column down the list's left side, in the 12 px it leaves free.
                <div className="absolute bottom-2 left-0 top-0 flex w-3 flex-col items-center justify-center gap-0.5">
                    {Array.from({ length: pageCount }, (_, page) => (
                        <button
                            key={page}
                            type="button"
                            aria-label={`Channels page ${page + 1} of ${pageCount}`}
                            aria-current={page === currentPage || undefined}
                            onClick={(e) => e.currentTarget.parentElement?.parentElement
                                ?.querySelector<HTMLElement>('[role="tablist"]')
                                ?.scrollTo({ top: Math.min(page * channelsInView, lastTop) * CHANNEL_TAB_HEIGHT, behavior: "smooth" })}
                            className="py-1"
                        >
                            <span className={cn("block h-1.5 w-1.5 rounded-full transition-colors",
                                page === currentPage ? "bg-foreground" : "bg-muted-foreground/40 hover:bg-muted-foreground")} />
                        </button>
                    ))}
                </div>
            )}
            </div>
            <div role="tabpanel" aria-label={`${selectedName} custom filters`}
                style={{
                    borderColor: accent,
                    // Tall enough for up to 8 tabs (plus the list's 0.5rem bottom gap), so the list
                    // ends on a whole tab. Never taller than the tabs there are. The extra 1 px
                    // covers display scaling, where the height comes out a hair short and the
                    // list's round-down would drop the last tab.
                    minHeight: `calc(${Math.min(8, channelTabs.length)} * ${CHANNEL_TAB_HEIGHT}px + 0.5rem + 1px)`,
                }}
                className={cn(
                    "flex w-72 min-w-0 flex-col gap-2 rounded-md border border-input p-3",
                    // Square corner where the selected tab joins the panel's top: All (always on
                    // top) or, with no All tab, the first channel in view.
                    (showAll ? allSelected : selected === channelTop) && "rounded-tl-none",
                )}>
                {/* On/off checkbox with the name, cutoff, order. The notch keeps its 4 Hz default width. */}
                {/* Fills the panel's width exactly (the cutoff column takes the rest), so the rows
                    and the graph below have the same width. */}
                <div key={selected} className="grid grid-cols-[auto_minmax(0,1fr)_4rem] items-center gap-x-2 gap-y-2 animate-in fade-in-0 duration-150">
                    <span />
                    <span className="text-xs font-medium text-muted-foreground">Cutoff Hz</span>
                    <span className="text-xs font-medium text-muted-foreground">Order</span>
                    {FILTER_ORDER.map((type) => {
                        const slot = selectedFilters[type];
                        const name = `${selectedName} ${CUSTOM_LABEL[type].toLowerCase()}`;
                        const limits = cutoffLimits(type);
                        const set = (patch: Partial<FilterSpec>) =>
                            setSelectedFilter(type, { spec: { ...slot.spec, ...patch } });
                        return (
                            <div key={type} className="contents">
                                <label className="flex cursor-pointer items-center gap-2">
                                    <Checkbox
                                        checked={slot.on}
                                        // In the channel's colour; the tick is the panel colour, which
                                        // reads on both the darker light-theme and lighter dark-theme shades.
                                        style={accent ? { borderColor: accent, ...(slot.on && { backgroundColor: accent, color: "hsl(var(--popover))" }) } : undefined}
                                        onCheckedChange={(on) => setSelectedFilter(type, { on: on === true })}
                                        aria-label={name}
                                    />
                                    <span className={cn("whitespace-nowrap text-xs font-semibold transition-opacity", !slot.on && "opacity-50")}>{CUSTOM_LABEL[type]}</span>
                                </label>
                                <SpecInput
                                    value={slot.spec.freq}
                                    onChange={(freq) => set({ freq })}
                                    disabled={!slot.on}
                                    round={type === "highpass" ? highPassValue : wholeNumber}
                                    step={type === "highpass" ? highPassStep : wholeStep}
                                    min={limits.min}
                                    max={limits.max}
                                    onLimit={(side, limit) => limitWarning(
                                        `${CUSTOM_LABEL[type]} ${side === "min" ? limits.minWhy : limits.maxWhy}, so it was set to ${limit} Hz.`)}
                                    label={`${name} ${type === "bandstop" ? "centre" : "cutoff"} (Hz)`}
                                />
                                <SpecInput
                                    value={slot.spec.order}
                                    onChange={(order) => set({ order })}
                                    disabled={!slot.on}
                                    max={MAX_ORDER}
                                    onLimit={(_, limit) => limitWarning(
                                        `${CUSTOM_LABEL[type]} order must be a whole number from 1 to ${MAX_ORDER}, so it was set to ${limit}.`)}
                                    label={`${name} order (1–${MAX_ORDER})`}
                                />
                            </div>
                        );
                    })}
                </div>
                {currentSamplingRate > 0 && (
                    <ResponseChart
                        small
                        color={accent}
                        sos={graphSos}
                        rate={currentSamplingRate}
                        edges={graphEdges}
                        label={`${selectedName} filter response at ${currentSamplingRate} Hz`}
                    />
                )}
            </div>
        </div>
    );

    // The per-channel rows are about 12 buttons a channel, far more than any
    // other popover. The popover stays mounted while closed (just hidden), so
    // opening it builds nothing and the plot doesn't stutter, and the rows
    // skip unrelated renders.
    const filterRowsKey = JSON.stringify([
        appliedEXGFiltersRef.current, appliedFiltersRef.current, appliedHPFiltersRef.current,
        channelNames, muscleFilterOnly,
    ]);
    // Filter changes redraw the rows in the background, so the buttons stay responsive.
    const filterRowsVersion = React.useDeferredValue(filterRowsKey);

    const fileNameInput = (autoFocus = false) => (
        <Input
            type="text"
            placeholder="File name"
            aria-label="Recording file name (optional)"
            value={recordingName}
            maxLength={50}
            autoFocus={autoFocus}
            onChange={(e) => {
                setRecordingName(e.target.value);
                recordingNameRef.current = e.target.value;
            }}
            onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
            className="h-9 w-full rounded-lg"
        />
    );

    const bypassed = isDeviceConnected && !ratePending && !customMode && (
        Object.values(appliedEXGFiltersRef.current).some(mode => !isFilterAvailable('exg', mode, currentSamplingRate)) ||
        Object.values(appliedFiltersRef.current).some(mode => !isFilterAvailable('notch', mode, currentSamplingRate)) ||
        Object.values(appliedHPFiltersRef.current).some(mode => !isFilterAvailable('highpass', mode, currentSamplingRate))
    );

    const warning = !isDeviceConnected ? interruption : [
        !isSerial && (stall || streamWarning),
        bypassed && 'Sample rate too low for a selected filter. That filter is bypassed.',
        isDeviceConnected && !ratePending && customIssue,
    ].filter(Boolean).join(' ');
    useEffect(() => {
        if (!warning) return;
        const id = toast.warning(warning, { id: 'stream-warning' });
        return () => { toast.dismiss(id); };
    }, [warning]);

    return (
        <div data-stream-dock className="flex-none min-w-0">
            <div className="flex flex-wrap items-center justify-center gap-2 lg:grid lg:grid-cols-[1fr_auto_1fr]">
                {recordingActive && (
                    // The end-time menu is anchored to the whole group, so it opens from its left edge.
                    <Popover
                        open={isEndTimePopoverOpen}
                        onOpenChange={setIsEndTimePopoverOpen}
                    >
                    <PopoverAnchor asChild>
                    {/* Below lg it gets its own left-aligned row, apart from the tools.
                        It stays on one line; the file name box shrinks instead. */}
                    <div className="flex w-full flex-nowrap justify-start items-center gap-2 min-w-0 lg:w-auto lg:justify-self-start">
                        <span role="timer" aria-label="Recording duration"
                            title={recordingMode === 'raw' ? 'Recording unfiltered signal' : undefined} className="flex shrink-0 items-center gap-2 text-sm font-medium tabular-nums px-1">
                            <span className="h-2 w-2 rounded-full bg-red-500" />
                            {formatTime(recordingElapsedTime)}
                        </span>
                        <div className="shrink-0">
                                <Tip label="Set recording end time">
                                <PopoverTrigger asChild>
                                    <Button
                                        aria-label="Set recording end time"
                                        className="h-9 px-2 rounded-lg tabular-nums"
                                        variant="outline"
                                    >
                                        {endTimeRef.current === null ? (
                                            <Infinity className="h-5 w-5 text-primary" />
                                        ) : (
                                            <div className="text-sm text-primary font-medium">
                                                {formatTime(endTimeRef.current)}
                                            </div>
                                        )}
                                    </Button>
                                </PopoverTrigger>
                                </Tip>
                                <PopoverContent align="start" sideOffset={12} className="w-64 p-4">
                                    <div className="flex flex-col space-y-4">
                                        <div className="text-sm font-medium">
                                            Set End Time (minutes)
                                        </div>
                                        <div className="grid grid-cols-4 gap-2">
                                            {[1, 10, 20, 30].map((time) => (
                                                <Button
                                                    key={time}
                                                    variant="outline"
                                                    size="sm"
                                                    onClick={() => handleTimeSelection(time)}
                                                >
                                                    {time}
                                                </Button>
                                            ))}
                                        </div>
                                        <div className="flex space-x-2 items-center">
                                            <Input
                                                type="text"
                                                inputMode="numeric"
                                                pattern="[0-9]*"
                                                placeholder="Custom"
                                                value={customTimeInput}
                                                onBlur={handlecustomTimeInputSet}
                                                onKeyDown={(e) =>
                                                    e.key === "Enter" && handlecustomTimeInputSet()
                                                }
                                                onChange={handlecustomTimeInputChange}
                                                className="w-20"
                                            />
                                            <Button
                                                variant="outline"
                                                size="sm"
                                                onClick={() => handleTimeSelection(null)}
                                            >
                                                <Infinity className="h-4 w-4" />
                                            </Button>
                                        </div>
                                    </div>
                                </PopoverContent>
                        </div>
                        {/* From 1230 px, where the other buttons show their labels: the name box.
                            Narrower, an icon like theirs that opens the same box. */}
                        <TooltipProvider>
                            <Tooltip>
                                <TooltipTrigger asChild>
                                    <div className="hidden w-24 min-w-16 shrink min-[1230px]:block">{fileNameInput()}</div>
                                </TooltipTrigger>
                                <TooltipContent>
                                    <p>Optional: the recording is saved under this name when it stops</p>
                                </TooltipContent>
                            </Tooltip>
                        </TooltipProvider>
                        <Popover>
                            <Tip label={recordingName ? `File name: ${recordingName}` : "Set file name (optional)"}>
                                <PopoverTrigger asChild>
                                    <Button variant="outline" size="sm" aria-label="Recording file name (optional)"
                                        className="relative h-9 w-9 shrink-0 rounded-lg p-0 min-[1230px]:hidden">
                                        <FilePenLine className="h-4 w-4" />
                                        {recordingName && <span aria-hidden className="absolute right-1 top-1 size-1.5 rounded-full bg-primary" />}
                                    </Button>
                                </PopoverTrigger>
                            </Tip>
                            <PopoverContent align="start" sideOffset={12} className="w-56 space-y-2 p-3">
                                <p className="text-xs text-muted-foreground">Optional: the recording is saved under this name when it stops.</p>
                                {fileNameInput(true)}
                            </PopoverContent>
                        </Popover>
                    </div>
                    </PopoverAnchor>
                    </Popover>
                )}
            <div data-stream-tools className="flex flex-wrap gap-2 items-center justify-center min-w-0 lg:col-start-2">
                {/* Connection controls */}
                {isDeviceConnected || isLoading || isfftLoading ? (
                    <TooltipProvider>
                        <Tooltip>
                            <TooltipTrigger asChild>
                                <Button
                                    className="flex items-center gap-1 py-2 px-4 rounded-xl font-semibold"
                                    aria-label={isDeviceConnected ? "Disconnect" : "Connecting"}
                                    onClick={() => (isDeviceConnected ? (isSerial ? disconnectDevice() : disconnect()) : undefined)}
                                    disabled={isLoading || isfftLoading || isRecordingRef.current}
                                >
                                    {isLoading || isfftLoading ? (
                                        <>
                                            <Loader size={17} className="animate-spin min-[1230px]:hidden" />
                                            <span className="hidden min-[1230px]:inline">Connecting...</span>
                                        </>
                                    ) : (
                                        <>
                                            <span className="hidden min-[1230px]:inline">Disconnect</span>
                                            <CircleX size={17} className="min-[1230px]:hidden" />
                                        </>
                                    )}
                                </Button>
                            </TooltipTrigger>
                            <TooltipContent>
                                <p>Disconnect Device</p>
                            </TooltipContent>
                        </Tooltip>
                    </TooltipProvider>
                ) : (
                    <div className="flex items-center h-9 rounded-lg overflow-hidden text-primary-foreground font-medium">
                        <div className="hidden min-[1230px]:flex items-center h-full px-3 text-sm border-r bg-primary border-primary-foreground/20">
                            Connect
                        </div>
                        <TooltipProvider>
                            <Tooltip>
                                <TooltipTrigger asChild>
                                    <Button
                                        className="h-full rounded-none border-r border-primary-foreground/20 gap-1 hover:text-primary-foreground px-3 bg-[#0A3B8C] text-white"
                                        onClick={connectBLE}
                                        disabled={isRecordingRef.current}
                                    >
                                        <span className="hidden min-[1230px]:inline ">BLE</span> <Bluetooth size={17}/>
                                    </Button>
                                </TooltipTrigger>
                                <TooltipContent>
                                    <p>Connect via Bluetooth</p>
                                </TooltipContent>
                            </Tooltip>
                        </TooltipProvider>
                        <TooltipProvider>
                            <Tooltip>
                                <TooltipTrigger asChild>
                                    <Button
                                        className="h-full rounded-none gap-1 px-3 bg-[#9E4586] hover:bg-primary/80 hover:text-primary-foreground text-white"
                                        onClick={() => connectToDevice()}
                                        disabled={isRecordingRef.current}
                                    >
                                        <span className="hidden min-[1230px]:inline">Serial</span> <Cable size={17} />
                                    </Button>
                                </TooltipTrigger>
                                <TooltipContent>
                                    <p>Connect via Serial</p>
                                </TooltipContent>
                            </Tooltip>
                        </TooltipProvider>
                    </div>
                )}

                {!isDeviceConnected && (
                    <Tip label="Open the Serial Wizard for any serial device">
                    <Button
                        aria-label="Serial Wizard"
                        className="flex items-center gap-1 h-9 px-3 rounded-lg text-sm font-medium"
                        onClick={() => {
                            localStorage.setItem("autoConnectSerial", "true"); // Auto-connect flag
                            router.push("/serial-plotter");
                        }}
                    >
                        <span className="hidden min-[1230px]:inline">Serial Wizard</span>
                        <Wand2 size={17} className="min-[1230px]:hidden" />
                    </Button>
                    </Tip>
                )}

                {/* App switcher: open any application on the already-connected device */}
                {isDeviceConnected && (() => {
                    const current = VIEWS.find((v) => v.id === currentView) ?? VIEWS[0];
                    const CurrentIcon = current.icon;
                    return (
                        <Popover open={isViewMenuOpen} onOpenChange={setIsViewMenuOpen}>
                            <Tip label="Switch visualizer">
                            <PopoverTrigger asChild>
                                <Button
                                    aria-label={`Switch view: ${current.label}`}
                                    className="flex items-center gap-1.5 rounded-lg"
                                    disabled={reserving || recordingActive || isPauseState}
                                >
                                    <CurrentIcon size={17} />
                                    <span className="hidden min-[1230px]:inline">{current.label}</span>
                                    <ChevronUp size={15} className="opacity-70" />
                                </Button>
                            </PopoverTrigger>
                            </Tip>
                            <PopoverContent className="w-72 p-1.5 mb-2">
                                <div className="flex flex-col gap-0.5">
                                    {VIEWS.filter((view) => !isBand || (view.id !== 'fft' && view.id !== 'ecg')).map((view) => {
                                        const Icon = view.icon;
                                        const isActive = view.id === currentView;
                                        return (
                                            <button
                                                key={view.id}
                                                onClick={() => {
                                                    setIsViewMenuOpen(false);
                                                    if (!isActive) switchToView(view.id);
                                                }}
                                                className={`flex items-center gap-2.5 px-2.5 py-2 rounded-md text-left text-sm hover:bg-accent ${isActive ? "bg-accent" : ""}`}
                                            >
                                                <span className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border ${isActive ? "bg-primary text-primary-foreground border-transparent" : "border-input"}`}>
                                                    <Icon size={16} />
                                                </span>
                                                <span className="flex flex-col flex-1 min-w-0 leading-tight">
                                                    <span className="font-medium">{view.label}</span>
                                                    <span className="text-xs text-muted-foreground">{view.description}</span>
                                                </span>
                                                {isActive && <Check size={16} className="text-primary shrink-0" />}
                                            </button>
                                        );
                                    })}
                                </div>
                            </PopoverContent>
                        </Popover>
                    );
                })()}
                {/* Display (Play/Pause) button with tooltip */}
                {isDeviceConnected && (
                    <div className="stream-playback flex items-center rounded-lg overflow-hidden">
                        <TooltipProvider>
                            <Tooltip>
                                <TooltipTrigger asChild>
                                    <Button
                                        className="rounded-xl rounded-r-none"
                                        aria-label="Previous data window" onClick={handlePrevSnapshot}
                                        disabled={isDisplay || leftArrowClickCount >= enabledClicks}
                                    >
                                        <ArrowLeftToLine size={16} />
                                    </Button>
                                </TooltipTrigger>
                                <TooltipContent>
                                    <p>View Previous Data Window</p>
                                </TooltipContent>
                            </Tooltip>
                        </TooltipProvider>
                        <TooltipProvider>
                            <Tooltip>
                                <TooltipTrigger asChild>
                                    <Button className="rounded-xl rounded-l-none rounded-r-none" aria-label={isDisplay ? "Pause plot" : "Resume plot"} onClick={togglePause} disabled={reserving || recordingActive}>
                                        {isDisplay ? (
                                            <Pause className="h-5 w-5" />
                                        ) : (
                                            <Play className="h-5 w-5" />
                                        )}
                                    </Button>
                                </TooltipTrigger>
                                <TooltipContent>
                                    <p>
                                        {isDisplay ? "Pause Data Display" : "Resume Data Display"}
                                    </p>
                                </TooltipContent>
                            </Tooltip>
                        </TooltipProvider>
                        <TooltipProvider>
                            <Tooltip>
                                <TooltipTrigger asChild>
                                    <Button
                                        className="rounded-xl rounded-l-none"
                                        aria-label="Next data window" onClick={handleNextSnapshot}
                                        disabled={isDisplay || leftArrowClickCount == 0}
                                    >
                                        <ArrowRightToLine size={16} />
                                    </Button>
                                </TooltipTrigger>
                                <TooltipContent>
                                    <p>View Next Data Window</p>
                                </TooltipContent>
                            </Tooltip>
                        </TooltipProvider>
                    </div>
                )}

                {/* Record button with tooltip */}
                {isDeviceConnected && (
                    <TooltipProvider>
                        <Tooltip>
                            <TooltipTrigger asChild>
                                <Button
                                    className="rounded-xl"
                                    aria-label={recordingActive ? 'Stop recording' : 'Start recording'}
                                    onClick={handleRecord}
                                    aria-busy={reserving}
                                    disabled={reserving || (!recordingActive && isPauseState)}
                                >
                                    {recordingActive ? (
                                        <CircleStop />
                                    ) : (
                                        <Circle fill="red" />
                                    )}
                                </Button>
                            </TooltipTrigger>
                            <TooltipContent>
                                <p>
                                    {!recordingActive
                                        ? "Start Recording"
                                        : "Stop Recording"}
                                </p>
                            </TooltipContent>
                        </Tooltip>
                    </TooltipProvider>
                )}

                <RecordingsMenu
                    recording={recordingActive || reserving}
                    list={async () => (await requestRecording('listRecordings'))?.recordings}
                    width={async filename => (await requestRecording('recordingChannels', {filename}))?.channelCount}
                    download={downloadRecording}
                    remove={deleteRecording}
                />
                {isDeviceConnected && !FFTDeviceConnected && (
                    <Popover
                        open={isFilterPopoverOpen}
                        onOpenChange={setIsFilterPopoverOpen}
                    >
                        <Tip label="Filters">
                        <PopoverTrigger asChild>
                            <Button
                                ref={filterTriggerRef}
                                aria-label="Filter" className="flex items-center gap-1 justify-center px-3 py-2 select-none min-w-10 whitespace-nowrap rounded-lg"
                                disabled={isPauseState || isRecordingRef.current}
                            >
                                <FilterIcon size={17} className="min-[1230px]:hidden" />
                                <span className="hidden min-[1230px]:inline">Filter</span>
                            </Button>
                        </PopoverTrigger>
                        </Tip>
                        <PopoverContent ref={filterContentRef} tabIndex={-1} forceMount className="w-50 p-4 mx-4 mb-2 outline-none data-[state=closed]:hidden">
                            {filterHeader}
                            {/* Cross-fades the views and animates the popover to fit the one shown. */}
                            <ViewSwitch active={customMode ? 1 : 0} views={[(
                            <div key="built-in" className="thin-scrollbar flex flex-col gap-3 pr-2 max-h-80 overflow-y-auto">
                                <div className="flex items-center pb-3 border-b border-border">
                                    {/* Filter Name */}
                                    <div className="text-sm font-semibold w-12"><ReplaceAll size={20} /></div>
                                    {/* Buttons */}
                                    <div className="flex space-x-2">
                                        <div className="flex items-center border border-input rounded-xl mx-0 px-0">
                                            <Button
                                                variant="outline"
                                                size="sm"
                                                onClick={() => removeEXGFilterFromAllChannels(Array.from({ length: maxCanvasElementCountRef.current }, (_, i) => i))}
                                                className={`rounded-xl rounded-r-none border-0
                        ${Object.keys(appliedEXGFiltersRef.current).length === 0
                                                        ? "bg-red-700 hover:bg-white-500 hover:text-white text-white" // Disabled background
                                                        : "bg-white-500" // Active background
                                                    }`}
                                            >
                                                <CircleOff size={17} />
                                            </Button>
                                            <Button
                                                variant="outline"
                                                size="sm"
                                                onClick={() => applyEXGFilterToAllChannels(Array.from({ length: maxCanvasElementCountRef.current }, (_, i) => i), 4)}
                                                className={`flex items-center justify-center px-3 py-2 select-none border-0 ${muscleFilterOnly ? "rounded-xl rounded-l-none" : "rounded-none"}
                        ${Object.keys(appliedEXGFiltersRef.current).length === maxCanvasElementCountRef.current && Object.values(appliedEXGFiltersRef.current).every((value) => value === 4)
                                                        ? "bg-green-700 hover:bg-white-500 text-white hover:text-white" // Disabled background
                                                        : "bg-white-500" // Active background
                                                    }`}
                                            >
                                                <BicepsFlexed size={17} />
                                            </Button>
                                            {/* Rep-Forge and the band only offer the muscle (EMG) filter */}
                                            {!muscleFilterOnly && (
                                                <>
                                                    <Button
                                                        variant="outline"
                                                        size="sm"
                                                        onClick={() => applyEXGFilterToAllChannels(Array.from({ length: maxCanvasElementCountRef.current }, (_, i) => i), 3)}
                                                        className={`flex items-center justify-center px-3 py-2 rounded-none select-none border-0
                        ${Object.keys(appliedEXGFiltersRef.current).length === maxCanvasElementCountRef.current && Object.values(appliedEXGFiltersRef.current).every((value) => value === 3)
                                                                ? "bg-green-700 hover:bg-white-500 text-white hover:text-white" // Disabled background
                                                                : "bg-white-500" // Active background
                                                            }`}
                                                    >
                                                        <Brain size={17} />
                                                    </Button>
                                                    <Button
                                                        variant="outline"
                                                        size="sm"
                                                        onClick={() => applyEXGFilterToAllChannels(Array.from({ length: maxCanvasElementCountRef.current }, (_, i) => i), 1)}
                                                        className={`flex items-center justify-center px-3 py-2 rounded-none select-none border-0
                        ${Object.keys(appliedEXGFiltersRef.current).length === maxCanvasElementCountRef.current && Object.values(appliedEXGFiltersRef.current).every((value) => value === 1)
                                                                ? "bg-green-700 hover:bg-white-500 text-white hover:text-white" // Disabled background
                                                                : "bg-white-500" // Active background
                                                            }`}
                                                    >
                                                        <Heart size={17} />
                                                    </Button>
                                                    <Button
                                                        variant="outline"
                                                        size="sm"
                                                        onClick={() => applyEXGFilterToAllChannels(Array.from({ length: maxCanvasElementCountRef.current }, (_, i) => i), 2)}
                                                        className={`rounded-xl rounded-l-none border-0
                        ${Object.keys(appliedEXGFiltersRef.current).length === maxCanvasElementCountRef.current && Object.values(appliedEXGFiltersRef.current).every((value) => value === 2)
                                                                ? "bg-green-700 hover:bg-white-500 text-white hover:text-white" // Disabled background
                                                                : "bg-white-500" // Active background
                                                            }`}
                                                    >
                                                        <Eye size={17} />
                                                    </Button>
                                                </>
                                            )}
                                        </div>
                                        <div className="flex border border-input rounded-xl items-center mx-0 px-0">
                                            <Button
                                                variant="outline"
                                                size="sm"
                                                onClick={() => removeNotchFromAllChannels(Array.from({ length: maxCanvasElementCountRef.current }, (_, i) => i))}
                                                className={`rounded-xl rounded-r-none border-0
                          ${Object.keys(appliedFiltersRef.current).length === 0
                                                        ? "bg-red-700 hover:bg-white-500 hover:text-white text-white" // Disabled background
                                                        : "bg-white-500" // Active background
                                                    }`}
                                            >
                                                <CircleOff size={17} />
                                            </Button>
                                            <Button
                                                variant="outline"
                                                size="sm"
                                                onClick={() => applyFilterToAllChannels(Array.from({ length: maxCanvasElementCountRef.current }, (_, i) => i), 1)}
                                                className={`flex items-center justify-center px-3 py-2 rounded-none select-none border-0
                          ${Object.keys(appliedFiltersRef.current).length === maxCanvasElementCountRef.current && Object.values(appliedFiltersRef.current).every((value) => value === 1)
                                                        ? "bg-green-700 hover:bg-white-500 text-white hover:text-white" // Disabled background
                                                        : "bg-white-500" // Active background
                                                    }`}
                                            >
                                                50Hz
                                            </Button>
                                            <Button
                                                variant="outline"
                                                size="sm"
                                                onClick={() => applyFilterToAllChannels(Array.from({ length: maxCanvasElementCountRef.current }, (_, i) => i), 2)}
                                                className={`rounded-xl rounded-l-none border-0
                          ${Object.keys(appliedFiltersRef.current).length === maxCanvasElementCountRef.current && Object.values(appliedFiltersRef.current).every((value) => value === 2)
                                                        ? "bg-green-700 hover:bg-white-500 text-white hover:text-white" // Disabled background
                                                        : "bg-white-500" // Active background
                                                    }`}
                                            >
                                                60Hz
                                            </Button>
                                        </div>
                                        <div className="flex border border-input rounded-xl items-center mx-0 px-0">
                                            <Button
                                                variant="outline"
                                                size="sm"
                                                aria-label="All channels: high-pass off"
                                                aria-pressed={Object.keys(appliedHPFiltersRef.current).length === 0}
                                                onClick={() => removeHPFFromAllChannels(Array.from({ length: maxCanvasElementCountRef.current }, (_, i) => i))}
                                                className="rounded-xl rounded-r-none border-0 aria-pressed:bg-red-700 aria-pressed:text-white"
                                            >
                                                <CircleOff size={17} />
                                            </Button>
                                            <Button
                                                variant="outline"
                                                size="sm"
                                                title="High-pass filter 0.1 Hz"
                                                aria-label="All channels: high-pass 0.1 Hz"
                                                aria-pressed={Object.keys(appliedHPFiltersRef.current).length === maxCanvasElementCountRef.current && Object.values(appliedHPFiltersRef.current).every((value) => value === 1)}
                                                onClick={() => applyHPFToAllChannels(Array.from({ length: maxCanvasElementCountRef.current }, (_, i) => i), 1)}
                                                className="rounded-xl rounded-l-none border-0 whitespace-nowrap aria-pressed:bg-green-700 aria-pressed:text-white"
                                            >
                                                HPF
                                            </Button>
                                        </div>
                                    </div>
                                </div>
                                {<FilterRows version={filterRowsVersion} render={() => (
                                <div className="flex flex-col space-y-2.5">
                                    {channelNames.map((filterName, index) => (
                                        <div key={filterName} className="flex items-center">
                                            {/* Filter Name */}
                                            <div className="text-sm font-semibold w-12">{filterName}</div>
                                            {/* Buttons */}
                                            <div className="flex space-x-2">
                                                <div className="flex border border-input rounded-xl items-center mx-0 px-0">
                                                    <Button
                                                        variant="outline"
                                                        size="sm"
                                                        onClick={() => removeEXGFilter(index)}
                                                        className={`rounded-xl rounded-r-none border-l-none border-0
                                                        ${appliedEXGFiltersRef.current[index] === undefined
                                                                ? "bg-red-700 hover:bg-white-500 hover:text-white text-white" // Disabled background
                                                                : "bg-white-500" // Active background
                                                            }`}
                                                    >
                                                        <CircleOff size={17} />
                                                    </Button>
                                                    <Button
                                                        variant="outline"
                                                        size="sm"
                                                        onClick={() => handleFrequencySelectionEXG(index, 4)}
                                                        className={`flex items-center justify-center px-3 py-2 select-none border-0 ${muscleFilterOnly ? "rounded-xl rounded-l-none" : "rounded-none"}
                                                        ${appliedEXGFiltersRef.current[index] === 4
                                                                ? "bg-green-700 hover:bg-white-500 text-white hover:text-white" // Disabled background
                                                                : "bg-white-500" // Active background
                                                            }`}
                                                    >
                                                        <BicepsFlexed size={17} />
                                                    </Button>
                                                    {/* Rep-Forge and the band only offer the muscle (EMG) filter */}
                                                    {!muscleFilterOnly && (
                                                        <>
                                                            <Button
                                                                variant="outline"
                                                                size="sm"
                                                                onClick={() => handleFrequencySelectionEXG(index, 3)}
                                                                className={`flex items-center justify-center px-3 py-2 rounded-none select-none border-0
                                                      ${appliedEXGFiltersRef.current[index] === 3
                                                                        ? "bg-green-700 hover:bg-white-500 text-white hover:text-white" // Disabled background
                                                                        : "bg-white-500" // Active background
                                                                    }`}
                                                            >
                                                                <Brain size={17} />
                                                            </Button>
                                                            <Button
                                                                variant="outline"
                                                                size="sm"
                                                                onClick={() => handleFrequencySelectionEXG(index, 1)}
                                                                className={`flex items-center justify-center px-3 py-2 rounded-none select-none border-0
                                                        ${appliedEXGFiltersRef.current[index] === 1
                                                                        ? "bg-green-700 hover:bg-white-500 text-white hover:text-white" // Disabled background
                                                                        : "bg-white-500" // Active background
                                                                    }`}
                                                            >
                                                                <Heart size={17} />
                                                            </Button>
                                                            <Button
                                                                variant="outline"
                                                                size="sm"
                                                                onClick={() => handleFrequencySelectionEXG(index, 2)}
                                                                className={`rounded-xl rounded-l-none border-0
                                                        ${appliedEXGFiltersRef.current[index] === 2
                                                                        ? "bg-green-700 hover:bg-white-500 text-white hover:text-white" // Disabled background
                                                                        : "bg-white-500" // Active background
                                                                    }`}
                                                            >
                                                                <Eye size={17} />
                                                            </Button>
                                                        </>
                                                    )}
                                                </div>
                                                <div className="flex border border-input rounded-xl items-center mx-0 px-0">
                                                    <Button
                                                        variant="outline"
                                                        size="sm"
                                                        onClick={() => removeNotchFilter(index)}
                                                        className={`rounded-xl rounded-r-none border-0
                                                        ${appliedFiltersRef.current[index] === undefined
                                                                ? "bg-red-700 hover:bg-white-500 hover:text-white text-white" // Disabled background
                                                                : "bg-white-500" // Active background
                                                            }`}
                                                    >
                                                        <CircleOff size={17} />
                                                    </Button>
                                                    <Button
                                                        variant="outline"
                                                        size="sm"
                                                        onClick={() => handleFrequencySelection(index, 1)}
                                                        className={`flex items-center justify-center px-3 py-2 rounded-none select-none border-0
                                                        ${appliedFiltersRef.current[index] === 1
                                                                ? "bg-green-700 hover:bg-white-500 text-white hover:text-white" // Disabled background
                                                                : "bg-white-500" // Active background
                                                            }`}
                                                    >
                                                        50Hz
                                                    </Button>
                                                    <Button
                                                        variant="outline"
                                                        size="sm"
                                                        onClick={() => handleFrequencySelection(index, 2)}
                                                        className={
                                                            `rounded-xl rounded-l-none border-0 ${appliedFiltersRef.current[index] === 2
                                                                ? "bg-green-700 hover:bg-white-500 text-white hover:text-white "
                                                                : "bg-white-500 animate-fade-in-right"
                                                            }`
                                                        }
                                                    >
                                                        60Hz
                                                    </Button>
                                                </div>
                                                <div className="flex border border-input rounded-xl items-center mx-0 px-0">
                                                    <Button
                                                        variant="outline"
                                                        size="sm"
                                                        aria-label={`Channel ${index + 1}: high-pass off`}
                                                        aria-pressed={appliedHPFiltersRef.current[index] === undefined}
                                                        onClick={() => removeHPFilter(index)}
                                                        className="rounded-xl rounded-r-none border-0 aria-pressed:bg-red-700 aria-pressed:text-white"
                                                    >
                                                        <CircleOff size={17} />
                                                    </Button>
                                                    <Button
                                                        variant="outline"
                                                        size="sm"
                                                        title="High-pass filter 0.1 Hz"
                                                        aria-label={`Channel ${index + 1}: high-pass 0.1 Hz`}
                                                        aria-pressed={appliedHPFiltersRef.current[index] === 1}
                                                        onClick={() => handleHPFSelection(index, 1)}
                                                        className="rounded-xl rounded-l-none border-0 whitespace-nowrap aria-pressed:bg-green-700 aria-pressed:text-white"
                                                    >
                                                        HPF
                                                    </Button>
                                                </div>
                                            </div>
                                        </div>
                                    ))}
                                </div>
                                )} />}
                            </div>
                            ), customPanel]} />
                        </PopoverContent>
                    </Popover>
                )}

                {FFTDeviceConnected && (
                    <Popover open={isFilterPopoverOpen} onOpenChange={setIsFilterPopoverOpen}>
                        <Tip label="Filters">
                        <PopoverTrigger asChild>
                            <Button
                                ref={filterTriggerRef}
                                aria-label="Filter" className="flex items-center gap-1 justify-center px-3 py-2 select-none min-w-10 whitespace-nowrap rounded-lg"
                                disabled={!isDisplay || isRecordingRef.current}
                            >
                                <FilterIcon size={17} className="min-[1230px]:hidden" />
                                <span className="hidden min-[1230px]:inline">Filter</span>
                            </Button>
                        </PopoverTrigger>
                        </Tip>
                        <PopoverContent ref={filterContentRef} tabIndex={-1} forceMount className="w-50 p-4 mx-4 mb-2 outline-none data-[state=closed]:hidden">
                            {filterHeader}
                            {/* Cross-fades the views and animates the popover to fit the one shown. */}
                            <ViewSwitch active={customMode ? 1 : 0} views={[(
                            <div key="built-in" className="thin-scrollbar flex flex-col gap-3 pr-2 max-h-80 overflow-y-auto">
                                <div className="flex items-center pb-3 border-b border-border">
                                    {/* Filter Name */}
                                    <div className="text-sm font-semibold w-12"><ReplaceAll size={20} /></div>
                                    {/* Buttons */}
                                    <div className="flex space-x-2">
                                        <div className="flex items-center border border-input rounded-xl mx-0 px-0">
                                            <Button
                                                variant="outline"
                                                size="sm"
                                                onClick={() => removeEXGFilterFromAllChannels(Array.from({ length: maxCanvasElementCountRef.current }, (_, i) => i))}
                                                className={`rounded-xl rounded-r-none border-0
                        ${Object.keys(appliedEXGFiltersRef.current).length === 0
                                                        ? "bg-red-700 hover:bg-white-500 hover:text-white text-white" // Disabled background
                                                        : "bg-white-500" // Active background
                                                    }`}
                                            >
                                                <CircleOff size={17} />
                                            </Button>
                                            <Button
                                                variant="outline"
                                                size="sm"
                                                onClick={() => applyEXGFilterToAllChannels(Array.from({ length: maxCanvasElementCountRef.current }, (_, i) => i), 3)}
                                                className={`flex items-center justify-center px-3 py-2 rounded-none select-none border-0
                        ${Object.keys(appliedEXGFiltersRef.current).length === maxCanvasElementCountRef.current && Object.values(appliedEXGFiltersRef.current).every((value) => value === 3)
                                                        ? "bg-green-700 hover:bg-white-500 text-white hover:text-white" // Disabled background
                                                        : "bg-white-500" // Active background
                                                    }`}
                                            >
                                                <Brain size={17} />
                                            </Button>

                                        </div>
                                        <div className="flex border border-input rounded-xl items-center mx-0 px-0">
                                            <Button
                                                variant="outline"
                                                size="sm"
                                                onClick={() => removeNotchFromAllChannels(Array.from({ length: maxCanvasElementCountRef.current }, (_, i) => i))}
                                                className={`rounded-xl rounded-r-none border-0
                          ${Object.keys(appliedFiltersRef.current).length === 0
                                                        ? "bg-red-700 hover:bg-white-500 hover:text-white text-white" // Disabled background
                                                        : "bg-white-500" // Active background
                                                    }`}
                                            >
                                                <CircleOff size={17} />
                                            </Button>
                                            <Button
                                                variant="outline"
                                                size="sm"
                                                onClick={() => applyFilterToAllChannels(Array.from({ length: maxCanvasElementCountRef.current }, (_, i) => i), 1)}
                                                className={`flex items-center justify-center px-3 py-2 rounded-none select-none border-0
                          ${Object.keys(appliedFiltersRef.current).length === maxCanvasElementCountRef.current && Object.values(appliedFiltersRef.current).every((value) => value === 1)
                                                        ? "bg-green-700 hover:bg-white-500 text-white hover:text-white" // Disabled background
                                                        : "bg-white-500" // Active background
                                                    }`}
                                            >
                                                50Hz
                                            </Button>
                                            <Button
                                                variant="outline"
                                                size="sm"
                                                onClick={() => applyFilterToAllChannels(Array.from({ length: maxCanvasElementCountRef.current }, (_, i) => i), 2)}
                                                className={`rounded-xl rounded-l-none border-0
                          ${Object.keys(appliedFiltersRef.current).length === maxCanvasElementCountRef.current && Object.values(appliedFiltersRef.current).every((value) => value === 2)
                                                        ? "bg-green-700 hover:bg-white-500 text-white hover:text-white" // Disabled background
                                                        : "bg-white-500" // Active background
                                                    }`}
                                            >
                                                60Hz
                                            </Button>
                                        </div>
                                        <div className="flex border border-input rounded-xl items-center mx-0 px-0">
                                            <Button
                                                variant="outline"
                                                size="sm"
                                                aria-label="All channels: high-pass off"
                                                aria-pressed={Object.keys(appliedHPFiltersRef.current).length === 0}
                                                onClick={() => removeHPFFromAllChannels(Array.from({ length: maxCanvasElementCountRef.current }, (_, i) => i))}
                                                className="rounded-xl rounded-r-none border-0 aria-pressed:bg-red-700 aria-pressed:text-white"
                                            >
                                                <CircleOff size={17} />
                                            </Button>
                                            <Button
                                                variant="outline"
                                                size="sm"
                                                title="High-pass filter 0.1 Hz"
                                                aria-label="All channels: high-pass 0.1 Hz"
                                                aria-pressed={Object.keys(appliedHPFiltersRef.current).length === maxCanvasElementCountRef.current && Object.values(appliedHPFiltersRef.current).every((value) => value === 1)}
                                                onClick={() => applyHPFToAllChannels(Array.from({ length: maxCanvasElementCountRef.current }, (_, i) => i), 1)}
                                                className="rounded-xl rounded-l-none border-0 whitespace-nowrap aria-pressed:bg-green-700 aria-pressed:text-white"
                                            >
                                                HPF
                                            </Button>
                                        </div>
                                    </div>
                                </div>
                                {<FilterRows version={filterRowsVersion} render={() => (
                                <div className="flex flex-col space-y-2.5">
                                    {channelNames.map((filterName, index) => (
                                        <div key={filterName} className="flex items-center">
                                            {/* Filter Name */}
                                            <div className="text-sm font-semibold w-12">{filterName}</div>
                                            {/* Buttons */}
                                            <div className="flex space-x-2">
                                                <div className="flex border border-input rounded-xl items-center mx-0 px-0">
                                                    <Button
                                                        variant="outline"
                                                        size="sm"
                                                        onClick={() => removeEXGFilter(index)}
                                                        className={`rounded-xl rounded-r-none border-l-none border-0
                                                        ${appliedEXGFiltersRef.current[index] === undefined
                                                                ? "bg-red-700 hover:bg-white-500 hover:text-white text-white" // Disabled background
                                                                : "bg-white-500" // Active background
                                                            }`}
                                                    >
                                                        <CircleOff size={17} />
                                                    </Button>

                                                    <Button
                                                        variant="outline"
                                                        size="sm"
                                                        onClick={() => handleFrequencySelectionEXG(index, 3)}
                                                        className={`flex items-center justify-center px-3 py-2 rounded-none select-none border-0
                                                      ${appliedEXGFiltersRef.current[index] === 3
                                                                ? "bg-green-700 hover:bg-white-500 text-white hover:text-white" // Disabled background
                                                                : "bg-white-500" // Active background
                                                            }`}
                                                    >
                                                        <Brain size={17} />
                                                    </Button>


                                                </div>
                                                <div className="flex border border-input rounded-xl items-center mx-0 px-0">
                                                    <Button
                                                        variant="outline"
                                                        size="sm"
                                                        onClick={() => removeNotchFilter(index)}
                                                        className={`rounded-xl rounded-r-none border-0
                                                        ${appliedFiltersRef.current[index] === undefined
                                                                ? "bg-red-700 hover:bg-white-500 hover:text-white text-white" // Disabled background
                                                                : "bg-white-500" // Active background
                                                            }`}
                                                    >
                                                        <CircleOff size={17} />
                                                    </Button>
                                                    <Button
                                                        variant="outline"
                                                        size="sm"
                                                        onClick={() => handleFrequencySelection(index, 1)}
                                                        className={`flex items-center justify-center px-3 py-2 rounded-none select-none border-0
                                                        ${appliedFiltersRef.current[index] === 1
                                                                ? "bg-green-700 hover:bg-white-500 text-white hover:text-white" // Disabled background
                                                                : "bg-white-500" // Active background
                                                            }`}
                                                    >
                                                        50Hz
                                                    </Button>
                                                    <Button
                                                        variant="outline"
                                                        size="sm"
                                                        onClick={() => handleFrequencySelection(index, 2)}
                                                        className={
                                                            `rounded-xl rounded-l-none border-0 ${appliedFiltersRef.current[index] === 2
                                                                ? "bg-green-700 hover:bg-white-500 text-white hover:text-white "
                                                                : "bg-white-500 animate-fade-in-right"
                                                            }`
                                                        }
                                                    >
                                                        60Hz
                                                    </Button>
                                                </div>
                                                <div className="flex border border-input rounded-xl items-center mx-0 px-0">
                                                    <Button
                                                        variant="outline"
                                                        size="sm"
                                                        aria-label={`Channel ${index + 1}: high-pass off`}
                                                        aria-pressed={appliedHPFiltersRef.current[index] === undefined}
                                                        onClick={() => removeHPFilter(index)}
                                                        className="rounded-xl rounded-r-none border-0 aria-pressed:bg-red-700 aria-pressed:text-white"
                                                    >
                                                        <CircleOff size={17} />
                                                    </Button>
                                                    <Button
                                                        variant="outline"
                                                        size="sm"
                                                        title="High-pass filter 0.1 Hz"
                                                        aria-label={`Channel ${index + 1}: high-pass 0.1 Hz`}
                                                        aria-pressed={appliedHPFiltersRef.current[index] === 1}
                                                        onClick={() => handleHPFSelection(index, 1)}
                                                        className="rounded-xl rounded-l-none border-0 whitespace-nowrap aria-pressed:bg-green-700 aria-pressed:text-white"
                                                    >
                                                        HPF
                                                    </Button>
                                                </div>
                                            </div>
                                        </div>
                                    ))}
                                </div>
                                )} />}
                            </div>
                            ), customPanel]} />
                        </PopoverContent>
                    </Popover>
                )}

                {(FFTDeviceConnected || ECGDeviceConnected) && (
                    <Popover>
                        <TooltipProvider>
                            <Tooltip>
                                <TooltipTrigger asChild>
                                    <PopoverTrigger asChild>
                                        <Button
                                            className="flex items-center justify-center select-none whitespace-nowrap rounded-lg"
                                            disabled={isfftLoading}
                                        >
                                            <Settings size={16} />
                                        </Button>
                                    </PopoverTrigger>
                                </TooltipTrigger>
                                <TooltipContent>
                                    <p>Channel Settings</p>
                                </TooltipContent>
                            </Tooltip>
                        </TooltipProvider>

                        {/* Same layout as the other visualizers' settings popover */}
                        <PopoverContent className="w-[30rem] p-4 rounded-md shadow-md text-sm mx-4 mb-2">
                            <div className={`space-y-6 ${!isDisplay ? "flex justify-center" : ""}`}>
                                {/* Channel selection hidden while paused / recording, like the other visualizers */}
                                {isDisplay && !isRecordingRef.current && (
                                <div className="w-full">
                                    <div className="flex items-center justify-between">
                                        <h3 className="text-xs font-semibold text-gray-500 m-2 ml-0">
                                            <span className="font-bold text-gray-600">Channel:</span> CH{selectedChannel}
                                        </h3>
                                    </div>
                                    <div id="button-container" className="relative space-y-2 rounded-lg">
                                        {Array.from({ length: 2 }).map((_, container) => (
                                            <div key={container} className="grid grid-cols-8 gap-2">
                                                {Array.from({ length: 8 }).map((_, col) => {
                                                    const index = container * 8 + col;
                                                    const isChannelDisabled = index >= maxCanvasElementCountRef.current;
                                                    const isSelected = selectedChannel === index + 1; // Changed to check against single selected channel
                                                    const buttonStyle = isChannelDisabled
                                                        ? isDarkModeEnabled
                                                            ? { backgroundColor: "#030c21", color: "gray" }
                                                            : { backgroundColor: "#e2e8f0", color: "gray" }
                                                        : isSelected
                                                            ? { backgroundColor: getCustomColor(index, activeTheme), color: "white" }
                                                            : { backgroundColor: "white", color: "black" };
                                                    const isFirstInRow = col === 0;
                                                    const isLastInRow = col === 7;
                                                    const isFirstContainer = container === 0;
                                                    const isLastContainer = container === 1;
                                                    const roundedClass = `
                            ${isFirstInRow && isFirstContainer ? "rounded-tl-lg" : ""}
                            ${isLastInRow && isFirstContainer ? "rounded-tr-lg" : ""}
                            ${isFirstInRow && isLastContainer ? "rounded-bl-lg" : ""}
                            ${isLastInRow && isLastContainer ? "rounded-br-lg" : ""}
                        `;

                                                    return (
                                                        <button
                                                            key={index}
                                                            onClick={() => !isChannelDisabled && setSelectedChannel(index + 1)} // Toggle single channel
                                                            disabled={isChannelDisabled}
                                                            style={buttonStyle}
                                                            className={`w-full h-8 text-xs font-medium py-1 border border-gray-300 dark:border-gray-600 transition-colors duration-200 ${roundedClass}`}
                                                        >
                                                            {`CH${index + 1}`}
                                                        </button>
                                                    );
                                                })}
                                            </div>
                                        ))}
                                    </div>
                                </div>
                                )}

                                {viewControls}
                            </div>
                        </PopoverContent>
                    </Popover>
                )}

                {isDeviceConnected && !FFTDeviceConnected && !ECGDeviceConnected && (
                    <Popover>
                        <Tip label="Channel Settings">
                        <PopoverTrigger asChild>
                            <Button aria-label="Channel settings" className="flex items-center justify-center select-none whitespace-nowrap rounded-lg" >
                                <Settings size={16} />
                            </Button>
                        </PopoverTrigger>
                        </Tip>
                        <PopoverContent className="w-[30rem] p-4 rounded-md shadow-md text-sm mx-4 mb-2">
                            <TooltipProvider>
                                <div className={`space-y-6 ${!isDisplay ? "flex justify-center" : ""}`}>
                                    {/* Channel Selection */}
                                    {isDisplay && !isRecordingRef.current && (
                                        <div className="flex items-center justify-center rounded-lg ">
                                            <div className="w-full">
                                                {/* Channels Count & Select All Button */}
                                                <div className="flex items-center justify-between min-h-7 mb-2">
                                                    <h3 className="text-xs font-semibold text-gray-500">
                                                        <span className="font-bold text-gray-600">Channels Count:</span> {selectedChannels.length}
                                                    </h3>
                                                    {!(selectedChannels.length === getMaxSelectableChannels() && manuallySelected) && (
                                                        <button
                                                            onClick={handleSelectAllToggle}
                                                            className={`px-4 py-1 text-xs font-light rounded-lg transition ${isSelectAllDisabled
                                                                ? "text-gray-400 bg-gray-200 dark:bg-gray-700 dark:text-gray-500 cursor-not-allowed"
                                                                : "text-white bg-black hover:bg-gray-700 dark:bg-white dark:text-black dark:border dark:border-gray-500 dark:hover:bg-primary/70"
                                                                }`}
                                                            disabled={isSelectAllDisabled}
                                                        >
                                                            {isAllEnabledChannelSelected ? "RESET" : "Select All"}
                                                        </button>
                                                    )}
                                                </div>
                                                {/* Channel Buttons Grid */}
                                                <div id="button-container" className="relative space-y-2 rounded-lg">
                                                    {Array.from({ length: 2 }).map((_, container) => (
                                                        <div key={container} className="grid grid-cols-8 gap-2">
                                                            {Array.from({ length: 8 }).map((_, col) => {
                                                                const index = container * 8 + col;
                                                                const isSelected = selectedChannels.includes(index + 1);
                                                                const isBeyondDeviceChannels = index >= maxCanvasElementCountRef.current;
                                                                const isAtRepForgeCap = RepForgeDeviceConnected && !isSelected && selectedChannels.length >= MAX_REPFORGE_CHANNELS;
                                                                const isChannelDisabled = isBeyondDeviceChannels || isAtRepForgeCap;
                                                                const buttonStyle = isChannelDisabled
                                                                    ? isDarkModeEnabled
                                                                        ? { backgroundColor: "#030c21", color: "gray" }
                                                                        : { backgroundColor: "#e2e8f0", color: "gray" }
                                                                    : isSelected
                                                                        ? { backgroundColor: getCustomColor(index, activeTheme), color: "white" }
                                                                        : { backgroundColor: "white", color: "black" };
                                                                const isFirstInRow = col === 0;
                                                                const isLastInRow = col === 7;
                                                                const isFirstContainer = container === 0;
                                                                const isLastContainer = container === 1;
                                                                const roundedClass = `
                                                                ${isFirstInRow && isFirstContainer ? "rounded-tl-lg" : ""}
                                                                ${isLastInRow && isFirstContainer ? "rounded-tr-lg" : ""}
                                                                ${isFirstInRow && isLastContainer ? "rounded-bl-lg" : ""}
                                                                ${isLastInRow && isLastContainer ? "rounded-br-lg" : ""}
                                                                     `;

                                                                return (
                                                                    <button
                                                                        key={index}
                                                                        onClick={() => !isChannelDisabled && toggleChannel(index + 1)}
                                                                        disabled={isChannelDisabled}
                                                                        style={buttonStyle}
                                                                        className={`w-full h-8 text-xs font-medium py-1 border border-gray-300 dark:border-gray-600 transition-colors duration-200 ${roundedClass}`}
                                                                    >
                                                                        {`CH${index + 1}`}
                                                                    </button>
                                                                );
                                                            })}
                                                        </div>
                                                    ))}
                                                </div>
                                            </div>
                                        </div>
                                    )}

                                    {viewControls}
                                </div>
                            </TooltipProvider>
                        </PopoverContent>
                    </Popover>
                )}
                {isDeviceConnected && !isSerial && (
                    <Popover>
                        <Tip label={batteryLevel === null ? "Battery level" : `Battery ${batteryLevel}%`}>
                        <PopoverTrigger asChild>
                            <Button
                                aria-label="Battery level"
                                className={
                                    `flex items-center justify-center select-none whitespace-nowrap rounded-lg ${getBatteryColor(batteryLevel)}`
                                }
                            >
                                {getBatteryIcon(batteryLevel)}
                            </Button>
                        </PopoverTrigger>
                        </Tip>
                        <PopoverContent className="w-fit p-2 mb-2 rounded-md shadow-md text-sm">
                            {!isDeviceConnected ? (
                                <div className=" ">
                                    <p className="text-lg font-semibold">Device Not Connected!</p>
                                    <p className="text-sm">Please connect your device to view battery status.</p>
                                </div>
                            ) : (
                                <>
                                    {isOldfirmwareRef.current ? (
                                        <div className="mb-2 p-2">
                                            <p className="text-lg font-semibold">Old Firmware Detected</p>
                                            <p className="text-sm">
                                                Update firmware using <a
                                                    className="font-semibold text-blue-600 hover:underline"
                                                    href="https://upsidedownlabs.github.io/NPG-Lite-Flasher-Web"
                                                    target="_blank"
                                                    rel="noopener noreferrer"
                                                >
                                                    NPG Lite Flasher
                                                </a>.
                                            </p>
                                        </div>
                                    ) : (
                                        <>
                                            {batteryLevel === null ? (
                                                <div className="p-1">
                                                    <p className="text-sm font-semibold">Calibrating...</p>
                                                </div>
                                            ) : (
                                                <div className="flex flex-col space-y-2">
                                                    <div className="flex items-center space-x-2">
                                                        {getBatteryIcon(batteryLevel)}
                                                        <span className="font-semibold">{batteryLevel}%</span>
                                                    </div>

                                                    {batteryLevel < 10 && (
                                                        <span className="text-sm text-red-500 animate-blink">
                                                            Low Battery
                                                        </span>
                                                    )}
                                                </div>
                                            )}
                                        </>
                                    )}
                                </>
                            )}
                        </PopoverContent>
                    </Popover>
                )}
            </div>
            </div>

            <FirmwareUpdateDialog
                key={firmwareDialogKey}
                open={firmwareDialogOpen}
                onOpenChange={setFirmwareDialogOpen}
                usbProductId={firmwarePid}
                beforeFlash={async () => {
                    // The flasher needs the port to itself.
                    const flashPort = portRef.current ?? firmwarePortRef.current;
                    if (portRef.current) await disconnectDevice();
                    return flashPort;
                }}
                onFlashed={() => reconnectAfterFlash()}
            />
        </div>
    );
};

export default Connection;
