"use client";
import React, { useState, useRef, useCallback, useEffect } from "react";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { EXGFilter, Notch, HighPassFilter } from './filters';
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
    Infinity,
    Trash2,
    Download,
    FileArchive,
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
    Filter as FilterIcon
} from "lucide-react";

import { BoardsList } from "./boards";
import FirmwareUpdateDialog from "./FirmwareUpdateDialog";
import { toast } from "@/lib/toast";
import { saveAs } from "file-saver";
import {
    Tooltip,
    TooltipContent,
    TooltipProvider,
    TooltipTrigger,
} from "./ui/tooltip";
import { BitSelection } from "./DataPass";
import { Separator } from "./ui/separator";
import {
    Popover,
    PopoverContent,
    PopoverTrigger,
} from "../components/ui/popover";

interface ConnectionProps {
    onPauseChange: (pause: boolean) => void; // Callback to pass pause state to parent
    datastream: (data: number[]) => void;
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
    setCurrentSamplingRate: React.Dispatch<React.SetStateAction<number>>;
    currentSnapshot: number;
    Zoom: number;
    snapShotRef: React.RefObject<boolean[]>;
    accelstream?: (x: number, y: number, z: number) => void; // NPG Lite Band accelerometer samples (raw int16)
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

const MAX_RECORDING_MS = 24 * 60 * 60 * 1000; // recordings stop after 24 h at the latest

const Connection: React.FC<ConnectionProps> = ({
    onPauseChange,
    datastream,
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
    setCurrentSamplingRate,
    accelstream,
    Accel,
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
    const [isRecordButtonDisabled, setIsRecordButtonDisabled] = useState(false);
    const [isFilterPopoverOpen, setIsFilterPopoverOpen] = useState(false);
    const [manuallySelected, setManuallySelected] = useState(false); // New state to track manual selection

    // Data States
    const [detectedBits, setDetectedBits] = useState<BitSelection | null>(null); // State to store the detected bits
    const detectedBitsRef = React.useRef<BitSelection>(10);
    const [datasets, setDatasets] = useState<any[]>([]);
    const [recordingElapsedTime, setRecordingElapsedTime] = useState<number>(0); // State to store the recording duration
    const [customTimeInput, setCustomTimeInput] = useState<string>(""); // State to store the custom stop time input
    const [leftArrowClickCount, setLeftArrowClickCount] = useState(0); // Track how many times the left arrow is clicked
    const [selectedBitsValue, setSelectedBitsValue] = useState<BitSelection>(10);
    const existingRecordRef = useRef<any | undefined>(undefined);
    const devicenameref = useRef<string>("");
    const [deviceReady, setDeviceReady] = useState(false);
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
    const initialSelectedChannelsRef = useRef<any[]>([1]);

    // Buffer Management
    const buffer: number[] = []; // Buffer to store incoming data
    const NUM_BUFFERS = 4;
    const MAX_BUFFER_SIZE = 500;
    const recordingBuffers = Array(NUM_BUFFERS)
        .fill(null)
        .map(() => [] as number[][]);
    const fillingindex = useRef<number>(0); // Initialize useRef with 0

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
    const batteryCharacteristicRef = useRef<any | null>(null); // Ref for battery characteristic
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
    let activeBufferIndex = 0;
    const togglePause = () => {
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
        if (!deviceReady || !devicenameref.current || maxCanvasElementCountRef.current === undefined) return;

        const enabledChannels = Array.from({ length: maxCanvasElementCountRef.current }, (_, i) => i + 1);

        // Retrieve saved devices from localStorage
        const savedPorts = JSON.parse(localStorage.getItem("savedDevices") || "[]");

        let initialSelectedChannelsRefs: number[] = []; // Default to channel 1


        // Ensure port info is available
        const portInfo = portRef.current?.getInfo();
        if (portInfo) {
            const { usbVendorId, usbProductId } = portInfo;
            const deviceIndex = savedPorts.findIndex(
                (saved: SavedDevice) =>
                    saved.usbVendorId === usbVendorId && saved.usbProductId === usbProductId
            );

            if (deviceIndex !== -1) {
                // Load saved channels from localStorage
                const savedChannels = savedPorts[deviceIndex]?.selectedChannels || [];
                initialSelectedChannelsRefs = savedChannels.length > 0 ? savedChannels : enabledChannels;
            }
        }

        setSelectedChannels(initialSelectedChannelsRefs);

        // Determine "Select All" state
        const allSelected = initialSelectedChannelsRefs.length === enabledChannels.length;
        setIsAllEnabledChannelSelected(allSelected);
        setIsSelectAllDisabled(initialSelectedChannelsRefs.length === enabledChannels.length - 1);

    }, [deviceReady, maxCanvasElementCountRef.current, portRef.current]);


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
                        saved.deviceName === devicenameref.current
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
                        (saved: SavedDevice) => saved.deviceName === devicenameref.current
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
    const initializeWorker = () => {
        if (!workerRef.current) {
            workerRef.current = new Worker(new URL('../../workers/indexedDBWorker.ts', import.meta.url), {
                type: 'module',
            });
        }
    };
    const setCanvasCountInWorker = useCallback((canvasCount: number) => {
        if (!workerRef.current) {
            initializeWorker();
        }
        // Update parent canvasCount only when it differs to avoid unnecessary rerenders
        const newCount = selectedChannels.length;
        if (typeof setCanvasCount === 'function' && newCount !== canvasCount) {
            setCanvasCount(newCount);
        }

        // Send canvasCount independently to the worker
        workerRef.current?.postMessage({ action: 'setCanvasCount', canvasCount: canvasElementCountRef.current });
    }, [selectedChannels, setCanvasCount]);

    // Run the canvas count sync after render (and when selectedChannels change)
    useEffect(() => {
        setCanvasCountInWorker(canvasElementCountRef.current);
    }, [setCanvasCountInWorker]);

    const setSelectedChannelsInWorker = (selectedChannels: number[]) => {
        if (!workerRef.current) {
            initializeWorker();
        }

        // Send selectedChannels independently to the worker
        workerRef.current?.postMessage({
            action: 'setSelectedChannels',
            selectedChannels: selectedChannels,
        });

    };
    useEffect(() => {
        const channels = FFTDeviceConnected || ECGDeviceConnected ? [selectedChannel] : selectedChannels;
        setSelectedChannelsInWorker(channels);
    }, [FFTDeviceConnected, ECGDeviceConnected, selectedChannel, selectedChannels]);

    const processBuffer = async (bufferIndex: number, canvasCount: number, selectChannel: number[]) => {
        if (!workerRef.current) {
            initializeWorker();
        }

        // If the buffer is empty, return early
        if (recordingBuffers[bufferIndex].length === 0) return;

        const data = recordingBuffers[bufferIndex];
        const filename = currentFileNameRef.current;

        if (filename) {
            // The worker's `write` appends to an existing recording itself (it
            // has no 'checkExistence' action: sending one only produced an
            // "Invalid action" reply that other handlers mistook for their error).
            writeToIndexedDB(data, filename, canvasCount, selectChannel);
        }
    };

    const writeToIndexedDB = (data: number[][], filename: string, canvasCount: number, selectChannel: number[]) => {
        workerRef.current?.postMessage({ action: 'write', data, filename, canvasCount, selectChannel });
    };

    const flushAccelBuffer = () => {
        const rows = accelBufferRef.current;
        const filename = accelFileNameRef.current;
        if (rows.length === 0 || !filename) return;
        accelBufferRef.current = [];
        if (!workerRef.current) initializeWorker();
        workerRef.current?.postMessage({ action: 'write', data: rows, filename, columns: ACCEL_COLUMNS });
    };

    // Rename the files of a recording in IndexedDB (they keep one shared
    // collision suffix); resolves with the names they now have. Uses its own
    // listener, not onmessage, so a download or delete started meanwhile
    // (which replaces onmessage) cannot swallow the reply.
    const renameRecording = (base: string, newBase: string, files: string[]) =>
        new Promise<string[]>((resolve) => {
            if (!workerRef.current) initializeWorker();
            const worker = workerRef.current;
            if (!worker) return resolve(files);
            const onReply = (event: MessageEvent) => {
                const reply = event.data;
                if (reply.action !== 'renameRecording' || reply.base !== base) return;
                worker.removeEventListener('message', onReply);
                if (!reply.success) {
                    toast.error(`Could not rename '${base}': ${reply.error}`);
                    resolve(files);
                } else {
                    resolve(reply.renamed);
                }
            };
            worker.addEventListener('message', onReply);
            worker.postMessage({ action: 'renameRecording', base, newBase, files });
        });

    // Keep letters, digits, "-" and "_"; spaces become "_".
    const sanitizeRecordingName = (name: string) =>
        name.trim().replace(/\s+/g, "_").replace(/[^A-Za-z0-9_-]/g, "").slice(0, 50);

    const saveAllDataAsZip = async () => {
        try {
            if (workerRef.current) {
                workerRef.current.postMessage({ action: 'saveAsZip', canvasCount, selectedChannels });

                workerRef.current.onmessage = async (event) => {
                    const { action, blob, error } = event.data;

                    if (action === 'saveAsZip' && blob) {
                        saveAs(blob, 'ChordsWeb.zip');
                        toast.success("Data successfully downloaded as ZIP.");
                    } else if (error) {
                        console.warn(error);
                        toast.error(`Error while creating ZIP: ${error}`);
                    }
                };
            }
        } catch (error) {
            console.warn('Error while saving ZIP file:', error);
        }
    };

    // Function to handle saving data by filename
    const saveDataByFilename = async (filename: string, canvasCount: number, selectChannel: number[]) => {
        if (workerRef.current) {
            workerRef.current.postMessage({ action: "saveDataByFilename", filename, canvasCount, selectChannel });
            workerRef.current.onmessage = (event) => {
                const { blob, error } = event.data;

                if (blob) {
                    saveAs(blob, filename); // FileSaver.js
                    toast.success("File downloaded successfully.");
                } else if (error) {
                    console.warn("Worker error:", error);
                    toast.error(`Error during file download: ${error}`);
                }
            };

            workerRef.current.onerror = (error) => {
                console.warn("Worker error:", error);
                toast.error("An unexpected worker error occurred.");
            };
        } else {
            console.warn("Worker reference is null.");
            toast.error("Worker is not available.");
        }

    };

    const deleteFileByFilename = async (filename: string) => {
        if (!workerRef.current) initializeWorker();

        return new Promise<void>((resolve, reject) => {
            workerRef.current?.postMessage({ action: 'deleteFile', filename });

            workerRef.current!.onmessage = (event) => {
                const { success, action, error } = event.data;

                if (action === 'deleteFile') {
                    if (success) {
                        toast.success(`File '${filename}' deleted successfully.`);

                        setDatasets((prev) => prev.filter((file) => file !== filename)); // Update datasets
                        resolve();
                    } else {
                        console.warn(`Failed to delete file '${filename}': ${error}`);
                        reject(new Error(error));
                    }
                }
            };
        });
    };

    const deleteAllDataFromIndexedDB = async () => {
        if (!workerRef.current) initializeWorker();

        return new Promise<void>((resolve, reject) => {
            workerRef.current?.postMessage({ action: 'deleteAll' });

            workerRef.current!.onmessage = (event) => {
                const { success, action, error } = event.data;

                if (action === 'deleteAll') {
                    if (success) {
                        toast.success(`All files deleted successfully.`);
                        setDatasets([]); // Clear all datasets from state
                        resolve();
                    } else {
                        console.warn('Failed to delete all files:', error);
                        reject(new Error(error));
                    }
                }
            };
        });
    };



    //////////////////////////////////////////

    const handlecustomTimeInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
        // Update custom time input with only numeric values
        setCustomTimeInput(e.target.value.replace(/\D/g, ""));
    };

    const handlecustomTimeInputSet = () => {
        // Parse and validate the custom time input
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
            if (!info?.usbVendorId) {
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
        try {
            if (portRef.current && portRef.current.readable) {
                await disconnectDevice();
            }

            const savedPorts = JSON.parse(localStorage.getItem('savedDevices') || '[]');
            let port: SerialPort | null = knownPort ?? null;
            const ports = await navigator.serial.getPorts();

            if (!port && savedPorts.length > 0) {
                port = ports.find((p) => {
                    const info = p.getInfo();
                    return savedPorts.some(
                        (saved: SavedDevice) => saved.usbProductId === info.usbProductId
                    );
                }) || null;
            }

            let baudRate;
            let serialTimeout;

            if (!port) {
                port = await navigator.serial.requestPort();
                const newPortInfo = await port.getInfo();
                const usbProductId = newPortInfo.usbProductId ?? 0;

                const board = BoardsList.find((b) => b.field_pid === usbProductId);
                baudRate = board ? board.baud_Rate : 0;
                serialTimeout = board ? board.serial_timeout : 0;
                await port.open({ baudRate });
                setIsLoading(true);
            } else {
                setIsLoading(true);
                const info = port.getInfo();
                const savedDevice = savedPorts.find(
                    (saved: SavedDevice) => saved.usbProductId === info.usbProductId
                );

                const deviceIndex = savedPorts.findIndex(
                    (saved: SavedDevice) => saved.usbProductId === info.usbProductId
                );

                if (deviceIndex !== -1) {
                    const savedChannels = savedPorts[deviceIndex].selectedChannels;
                }

                // Not saved yet (e.g. a just-flashed board): use its board config.
                const pidBoard = BoardsList.find((b) => b.field_pid === info.usbProductId);
                baudRate = savedDevice?.baudRate || pidBoard?.baud_Rate || 230400;
                serialTimeout = savedDevice?.serialTimeout || pidBoard?.serial_timeout || 2000;

                await port.open({ baudRate });
            }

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

                    // WHORU is the source of truth. The USB PID is only a fallback
                    // for firmware that doesn't answer WHORU correctly.
                    const whoruBoard = whoruName
                        ? BoardsList.find((b) => b.chords_id.toLowerCase() === whoruName.toLowerCase())
                        : undefined;
                    const pidBoard = BoardsList.find((b) => b.field_pid === usbProductId);
                    const board = whoruBoard ?? pidBoard;
                    const isOutdatedFirmware = !whoruBoard && !!pidBoard;

                    if (isOutdatedFirmware) {
                        // No (valid) firmware: don't start streaming or open the
                        // visualiser. Release the port for the flasher and go
                        // straight to the update popup.
                        try { await readerRef.current?.cancel(); } catch { }
                        readerRef.current?.releaseLock();
                        readerRef.current = null;
                        writerRef.current?.releaseLock();
                        writerRef.current = null;
                        await port.close().catch(() => { });
                        firmwarePortRef.current = port;
                        setFirmwarePid(usbProductId);
                        setFirmwareDialogKey((k) => k + 1);
                        setFirmwareDialogOpen(true);
                        setIsLoading(false);
                        return;
                    }

                    const extractedName = whoruBoard?.chords_id ?? pidBoard?.chords_id ?? (whoruName || "Unknown Device");
                    devicenameref.current = extractedName;

                    if (whoruBoard && pidBoard && !BoardsList.some((b) => b.chords_id === whoruBoard.chords_id && b.field_pid === usbProductId)) {
                        console.warn(`WHORU reported ${whoruBoard.chords_id} but USB PID ${usbProductId} doesn't match it; using WHORU.`);
                    }

                    // Match on name AND USB ID: boards can share a name
                    // (UNO R4 Minima and WiFi are both "UNO-R4").
                    const existingDeviceIndex = savedPorts.findIndex(
                        (saved: SavedDevice) =>
                            saved.deviceName === extractedName &&
                            saved.usbProductId === (currentPortInfo.usbProductId ?? 0)
                    );

                    if (existingDeviceIndex !== -1) {
                        const lastSelectedChannels = savedPorts?.selectedChannels || [1];
                        setSelectedChannels(lastSelectedChannels);
                    } else {
                        savedPorts.push({
                            deviceName: extractedName,
                            usbProductId: currentPortInfo.usbProductId ?? 0,
                            baudRate,
                            serialTimeout,
                            selectedChannels,
                        });
                        const lastSelectedChannels = savedPorts?.selectedChannels || [1];
                        setSelectedChannels(lastSelectedChannels);
                    }

                    localStorage.setItem('savedDevices', JSON.stringify(savedPorts));

                    const { formattedInfo, adcResolution, channelCount, baudRate: extractedBaudRate, serialTimeout: extractedSerialTimeout } = formatPortInfo(currentPortInfo, extractedName, board);

                    // Update maxCanvasElementCountRef when connecting a new device
                    if (channelCount) {
                        maxCanvasElementCountRef.current = channelCount; // Ensure the new device’s channel count is applied
                    }

                    const allSelected = initialSelectedChannelsRef.current.length == channelCount;
                    setIsAllEnabledChannelSelected(!allSelected);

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
                    console.warn("Writable stream not available");
                }
            } else {
                console.warn("Readable stream not available");
            }
            setIsSerial(true);

            setSelectedChannels(initialSelectedChannelsRef.current);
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

            const data = await getFileCountFromIndexedDB();
            setDatasets(data);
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

    const getFileCountFromIndexedDB = async (): Promise<any[]> => {
        if (!workerRef.current) {
            initializeWorker();
        }

        return new Promise((resolve, reject) => {
            if (workerRef.current) {
                workerRef.current.postMessage({ action: 'getFileCountFromIndexedDB' });

                workerRef.current.onmessage = (event) => {
                    // Only this request's reply: e.g. 'writeComplete' messages
                    // from an ongoing recording arrive here too.
                    if (event.data.action !== 'getFileCountFromIndexedDB' && !event.data.error) return;
                    if (event.data.allData) {
                        resolve(event.data.allData);
                    } else if (event.data.error) {
                        reject(event.data.error);
                    }
                };

                workerRef.current.onerror = (error) => {
                    reject(`Error in worker: ${error.message}`);
                };
            } else {
                reject('Worker is not initialized');
            }
        });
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
            const deadline = Date.now() + 15000;
            while (Date.now() < deadline) {
                const ports = await navigator.serial.getPorts();
                const flashedPort = ports.find((p) => pid == null || p.getInfo().usbProductId === pid);
                if (flashedPort) {
                    // Give the new firmware a moment to boot before sending WHORU.
                    await new Promise((r) => setTimeout(r, 1000));
                    await connectToDevice(flashedPort); // clears isLoading when done
                    return;
                }
                await new Promise((r) => setTimeout(r, 500));
            }
            toast.error("Couldn't reconnect after the update", {
                description: "Press RESET on the board, then connect again.",
            });
        } catch (error) {
            console.warn("Reconnect after flashing failed:", error);
        }
        setIsLoading(false);
    };

    const disconnectDevice = async (): Promise<void> => {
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
                if (portRef.current.readable) {
                    await portRef.current.close();
                }
                portRef.current = null;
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
            isRecordingRef.current = false;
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
    const IMU_SAMPLE_SIZE = 7;
    // The characteristic and the listener added to it (kept so the same
    // function can be removed on disconnect, from a later render).
    const imuCharRef = useRef<{ char: any; handler: (event: Event) => void } | null>(null);
    // Rates the filters have coefficients for. The band streams at 500 or
    // 1000 sps; the rate is measured after connecting and snapped to one of these.
    const BLE_RATES = [250, 500, 1000];
    const measuredRateRef = useRef<number>(0);

    let prevSampleCounter: number | null = null;
    const samplesReceivedRef = useRef(0);
    let channelData: number[] = [];
    interface BluetoothRemoteGATTCharacteristicExtended extends EventTarget {
        value?: DataView;
    }
    // Add these to your component's refs
    const notchFiltersRef = useRef<Notch[]>([]);
    const onehighRef = useRef<HighPassFilter[]>([]);
    const EXGFiltersRef = useRef<EXGFilter[]>([]);
    const connectedDeviceRef = useRef<any | null>(null); // UseRef for device tracking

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
    const processSample = useCallback((dataView: DataView): void => {
        const config = deviceConfigRef.current;

        if (dataView.byteLength !== config.sampleLength) {
            console.log("Unexpected sample length: " + dataView.byteLength);
            return;
        }

        const sampleCounter = dataView.getUint8(0);

        if (prevSampleCounter === null) {
            prevSampleCounter = sampleCounter;
        } else {
            const expected = (prevSampleCounter + 1) % 256;
            if (sampleCounter !== expected) {
                console.log(`Missing sample: expected ${expected}, got ${sampleCounter}`);
            }
            prevSampleCounter = sampleCounter;
        }

        channelData.push(sampleCounter);

        for (let channel = 0; channel < config.maxChannels; channel++) {
            const sample = dataView.getInt16(1 + (channel * 2), false);
            channelData.push(
                notchFiltersRef.current[channel].process(
                    EXGFiltersRef.current[channel].process(
                        onehighRef.current[channel].process(sample, appliedHPFiltersRef.current[channel] || 0),
                        appliedEXGFiltersRef.current[channel] || 0
                    ),
                    appliedFiltersRef.current[channel] || 0
                )
            );
        }

        datastream(channelData);

        if (isRecordingRef.current) {
            const channeldatavalues = channelData
                .slice(0, config.maxChannels + 1)
                .map((value) => (value !== undefined ? value : null))
                .filter((value): value is number => value !== null);

            recordingBuffers[activeBufferIndex][fillingindex.current] = channeldatavalues;

            if (fillingindex.current >= MAX_BUFFER_SIZE - 1) {
                processBuffer(activeBufferIndex, config.maxChannels, selectedChannels);
                activeBufferIndex = (activeBufferIndex + 1) % NUM_BUFFERS;
            }

            fillingindex.current = (fillingindex.current + 1) % MAX_BUFFER_SIZE;

            const elapsedTime = Date.now() - recordingStartTimeRef.current;
            setRecordingElapsedTime(() => checkRecordingLimit(elapsedTime));
        }

        channelData = [];
        samplesReceivedRef.current += 1;
    }, [
        canvasElementCountRef.current, selectedChannels, timeBase
    ]);
    function handleNotification(event: Event): void {
        const target = event.target as BluetoothRemoteGATTCharacteristicExtended;
        if (!target.value) {
            console.log("Received event with no value.");
            return;
        }

        const config = deviceConfigRef.current;
        const value = target.value;

        // NPG Lite sends 10 samples per notification, the NPG Lite Band 20:
        // accept any whole number of samples.
        if (value.byteLength > 0 && value.byteLength % config.sampleLength === 0) {
            for (let i = 0; i < value.byteLength; i += config.sampleLength) {
                processSample(new DataView(value.buffer, value.byteOffset + i, config.sampleLength));
            }
        } else {
            console.log("Unexpected packet length: " + value.byteLength);
        }
    }

    function handleIMUNotification(event: Event): void {
        const target = event.target as BluetoothRemoteGATTCharacteristicExtended;
        const value = target.value;
        if (!value) return;
        const recording = isRecordingRef.current && accelFileNameRef.current !== "";
        const count = Math.floor(value.byteLength / IMU_SAMPLE_SIZE);
        for (let s = 0; s < count; s++) {
            const b = s * IMU_SAMPLE_SIZE;
            const x = value.getInt16(b + 1, false);
            const y = value.getInt16(b + 3, false);
            const z = value.getInt16(b + 5, false);
            accelstream?.(x, y, z);
            if (recording) accelBufferRef.current.push([value.getUint8(b), x, y, z]);
        }
        if (recording && accelBufferRef.current.length >= ACCEL_FLUSH_SIZE) flushAccelBuffer();
    }

    // (Re)build the BLE filters for a sampling rate. New instances, so no
    // state computed with the old coefficients carries over.
    function setupBleFilters(channelCount: number, rate: number): void {
        notchFiltersRef.current = Array.from({ length: channelCount }, () => new Notch());
        EXGFiltersRef.current = Array.from({ length: channelCount }, () => new EXGFilter());
        onehighRef.current = Array.from({ length: channelCount }, () => new HighPassFilter());
        onehighRef.current.forEach(filter => filter.setSamplingRate(rate));
        notchFiltersRef.current.forEach(filter => filter.setbits(rate));
        EXGFiltersRef.current.forEach(filter => filter.setbits("12", rate));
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
        try {
            setIsfftLoading(true);
            const nav = navigator as any;
            if (!nav.bluetooth) {
                console.log("Web Bluetooth API is not available in this browser.");
                setIsfftLoading(false);
                return;
            }

            const device = await nav.bluetooth.requestDevice({
                filters: [{ namePrefix: "NPG" }],
                optionalServices: [SERVICE_UUID, BATTERY_CHAR_UUID ? BATTERY_CHAR_UUID : ""].filter(Boolean),
            });

            // Update configuration based on device name
            updateDeviceConfiguration(device.name || "");

            const server = await device.gatt?.connect();
            if (!server) {
                setIsfftLoading(false);
                return;
            }

            connectedDeviceRef.current = device;

            // IMPORTANT: Wait for state updates to complete
            await new Promise(resolve => setTimeout(resolve, 100));

            // Initialize filters with new channel count - use the updated value
            const channelCount = deviceConfigRef.current.maxChannels;
            console.log("Initializing filters for", channelCount, "channels");

            // Start at 500 sps; the real rate is measured once samples arrive.
            setupBleFilters(channelCount, 500);

            const service = await server.getPrimaryService(SERVICE_UUID);
            const controlChar = await service.getCharacteristic(CONTROL_CHAR_UUID);
            const dataChar = await service.getCharacteristic(DATA_CHAR_UUID);

            // Try to get battery characteristic if device supports it
            if (deviceConfigRef.current.hasBattery && BATTERY_CHAR_UUID) {
                try {
                    const batteryChar = await service.getCharacteristic(BATTERY_CHAR_UUID);
                    batteryCharacteristicRef.current = batteryChar;
                    await batteryChar.startNotifications();

                    batteryChar.addEventListener("characteristicvaluechanged", (event: any) => {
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

            // NPG Lite Band: stream the accelerometer too, if the device has one.
            await releaseIMU(); // a subscription left from an earlier attempt
            let hasAccel = false;
            try {
                const imuChar = await service.getCharacteristic(IMU_CHAR_UUID);
                await imuChar.startNotifications();
                imuChar.addEventListener("characteristicvaluechanged", handleIMUNotification);
                imuCharRef.current = { char: imuChar, handler: handleIMUNotification };
                hasAccel = true;
            } catch {
                imuCharRef.current = null; // NPG Lite (no accelerometer)
            }

            const encoder = new TextEncoder();
            await controlChar.writeValue(encoder.encode("START"));
            await dataChar.startNotifications();
            dataChar.addEventListener("characteristicvaluechanged", handleNotification);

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
            setIsfftLoading(false);
            setSelectedBitsValue(12);
            setSelectedBits(12);
            detectedBitsRef.current = 12;
            setSelectedChannel(1);
            setCurrentSamplingRate(500);
            samplingrateref.current = 500;
            measuredRateRef.current = 0;
            Accel?.(hasAccel);
            setIsBand(hasAccel);

            // Clear any existing interval
            if (disconnectIntervalRef.current) {
                clearInterval(disconnectIntervalRef.current);
                disconnectIntervalRef.current = null;
            }
            // Create new interval for monitoring samples
            disconnectIntervalRef.current = setInterval(() => {
                if (samplesReceivedRef.current === 0) {
                    console.log("No samples received in 1 second, disconnecting...");
                    disconnect();
                    // Clear the interval before calling disconnect
                    if (disconnectIntervalRef.current) {
                        clearInterval(disconnectIntervalRef.current);
                        disconnectIntervalRef.current = null;
                    }
                } else {
                    // Measure the stream rate (the band runs at 500 or 1000 sps).
                    // Switch only when two windows in a row agree, so one
                    // short or bursty window never changes the filters.
                    const perSec = samplesReceivedRef.current;
                    const rate = BLE_RATES.reduce((best, r) =>
                        Math.abs(Math.log(r / perSec)) < Math.abs(Math.log(best / perSec)) ? r : best);
                    if (rate === measuredRateRef.current && rate !== samplingrateref.current) {
                        samplingrateref.current = rate;
                        setupBleFilters(deviceConfigRef.current.maxChannels, rate);
                        setCurrentSamplingRate(rate);
                        console.log(`BLE stream runs at ${rate} sps: filters set to ${rate} Hz`);
                    }
                    measuredRateRef.current = rate;
                }
                samplesReceivedRef.current = 0;
            }, 1000);

            console.log("Connected with", channelCount, "channels");

        } catch (error) {
            console.log("Error: " + (error instanceof Error ? error.message : error));
            await releaseIMU(); // setup failed after subscribing to the accelerometer
            setIsfftLoading(false);
        }
    }

    // Remove the accelerometer listener and stop its notifications.
    async function releaseIMU(): Promise<void> {
        const imu = imuCharRef.current;
        if (!imu) return;
        imuCharRef.current = null;
        try {
            imu.char.removeEventListener("characteristicvaluechanged", imu.handler);
            await imu.char.stopNotifications();
        } catch (error) {
            console.log("Error stopping accelerometer notifications:", error);
        }
    }

    // Add the BATTERY_CHAR_UUID constant with your other UUIDs
    const BATTERY_CHAR_UUID = "f633d0ec-46b4-43c1-a39f-1ca06d0602e1"; // Battery characteristic UUID

    // Update the disconnect function to handle battery characteristic
    async function disconnect(): Promise<void> {
        try {
            console.log("helo");
            setIsDeviceConnected(false); // Update connection state
            setFFTDeviceConnected(false);
            setRepForgeDeviceConnected(false);
            FFT(false);
            RepForge(false);
            ECG(false);
            setECGDeviceConnected(false);
            Connection(false);

            // Reset recording and pause/rewind state — this runs whether the
            // user clicked Disconnect or the device dropped out physically
            // (detected via the no-samples-received watchdog), and either
            // way stale state shouldn't carry into the next connection.
            isRecordingRef.current = false;
            flushAccelBuffer(); // keep the accelerometer rows not yet written
            accelFileNameRef.current = "";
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

            const server = connectedDeviceRef.current.gatt;
            if (!server || !server.connected) {
                connectedDeviceRef.current = null;
                return;
            }

            const service = await server.getPrimaryService(SERVICE_UUID);

            // Stop data notifications
            const dataChar = await service.getCharacteristic(DATA_CHAR_UUID);
            await dataChar.stopNotifications();
            dataChar.removeEventListener("characteristicvaluechanged", handleNotification);

            // Stop accelerometer notifications if they exist
            await releaseIMU();

            // Stop battery notifications if they exist
            if (batteryCharacteristicRef.current) {
                try {
                    await batteryCharacteristicRef.current.stopNotifications();
                    batteryCharacteristicRef.current = null;
                } catch (error) {
                    console.log("Error stopping battery notifications:", error);
                }
            }

            server.disconnect(); // Disconnect the device
            toast.message("Disconnected from device", {
                action: {
                    label: "Reconnect",
                    onClick: () => connectBLE(),
                },
            });


            connectedDeviceRef.current = null; // Clear the global reference
        } catch (error) {
            console.log("Error during disconnection: " + (error instanceof Error ? error.message : error));
        }
    }

    // Add cleanup on unmount
    useEffect(() => {
        return () => {
            if (disconnectIntervalRef.current) {
                clearInterval(disconnectIntervalRef.current);
                disconnectIntervalRef.current = null;
            }
            if (connectedDeviceRef.current) {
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
    // Band: start with the muscle filter on every channel when it connects.
    useEffect(() => {
        if (!isBand) return;
        for (let i = 0; i < maxCanvasElementCountRef.current; i++) appliedEXGFiltersRef.current[i] = 4;
    }, [isBand]);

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
    // High-pass filter is on for every channel by default when a device connects.
    useEffect(() => {
        if (!isDeviceConnected) return;
        for (let i = 0; i < maxCanvasElementCountRef.current; i++) appliedHPFiltersRef.current[i] = 1;
    }, [isDeviceConnected]);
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
    const prevSampleCounterRef = useRef<number | null>(null); // Variable to store the previous counter value for loss detection

    // Function to read data from a connected device and process it
    const readData = async (): Promise<void> => {
        const HEADER_LENGTH = 3; // Length of the packet header
        const NUM_CHANNELS = maxCanvasElementCountRef.current; // Number of channels in the data packet
        const PACKET_LENGTH = NUM_CHANNELS * 2 + HEADER_LENGTH + 1; // Total length of each packet
        const SYNC_BYTE1 = 0xc7; // First synchronization byte to identify the start of a packet
        const SYNC_BYTE2 = 0x7c; // Second synchronization byte
        const END_BYTE = 0x01; // End byte to signify the end of a packet
        const notchFilters = Array.from({ length: maxCanvasElementCountRef.current }, () => new Notch());
        const EXGFilters = Array.from({ length: maxCanvasElementCountRef.current }, () => new EXGFilter());
        const pointoneFilter = Array.from({ length: maxCanvasElementCountRef.current }, () => new HighPassFilter());
        notchFilters.forEach((filter) => {
            filter.setbits(samplingrateref.current); // Set the bits value for all instances
        });
        pointoneFilter.forEach((filter) => {
            filter.setSamplingRate(samplingrateref.current); // Set the bits value for all instances
        });
        EXGFilters.forEach((filter) => {
            filter.setbits(detectedBitsRef.current.toString(), samplingrateref.current); // Set the bits value for all instances
        });
        try {
            while (isDeviceConnectedRef.current) {
                const streamData = await readerRef.current?.read(); // Read data from the device
                if (streamData?.done) {
                    // Check if the data stream has ended
                    console.log("Thank you for using our app!"); // Log a message when the stream ends
                    break; // Exit the loop if the stream is done
                }
                if (streamData) {
                    const { value } = streamData; // Destructure the stream data to get its value
                    buffer.push(...value); // Add the incoming data to the buffer
                }

                // Process packets while the buffer contains at least one full packet
                while (buffer.length >= PACKET_LENGTH) {
                    // Find the index of the synchronization bytes in the buffer
                    const syncIndex = buffer.findIndex(
                        (byte, index) =>
                            byte === SYNC_BYTE1 && buffer[index + 1] === SYNC_BYTE2
                    );

                    if (syncIndex === -1) {
                        // If no sync bytes are found, clear the buffer and continue
                        buffer.length = 0; // Clear the buffer
                        continue;
                    }

                    if (syncIndex + PACKET_LENGTH <= buffer.length) {
                        // Check if a full packet is available in the buffer
                        const endByteIndex = syncIndex + PACKET_LENGTH - 1; // Calculate the index of the end byte

                        if (
                            buffer[syncIndex] === SYNC_BYTE1 &&
                            buffer[syncIndex + 1] === SYNC_BYTE2 &&
                            buffer[endByteIndex] === END_BYTE
                        ) {
                            // Validate the packet by checking the sync and end bytes
                            const packet = buffer.slice(syncIndex, syncIndex + PACKET_LENGTH); // Extract the packet from the buffer
                            const channelData: number[] = []; // Array to store the extracted channel data
                            const counter = packet[2]; // Extract the counter value from the packet
                            channelData.push(counter); // Add the counter to the channel data
                            for (let channel = 0; channel < NUM_CHANNELS; channel++) {
                                const highByte = packet[channel * 2 + HEADER_LENGTH];
                                const lowByte = packet[channel * 2 + HEADER_LENGTH + 1];
                                const value = (highByte << 8) | lowByte;

                                channelData.push(
                                    notchFilters[channel].process(
                                        EXGFilters[channel].process(
                                            pointoneFilter[channel].process(value, appliedHPFiltersRef.current[channel] || 0),
                                            appliedEXGFiltersRef.current[channel]
                                        ),
                                        appliedFiltersRef.current[channel]
                                    )
                                );

                            }
                            datastream(channelData); // Pass the channel data to the LineData function for further processing
                            if (isRecordingRef.current) {
                                // Keep every device channel in the recorded row (counter +
                                // NUM_CHANNELS), not just the first `canvasElementCountRef.current`
                                // (= number of *selected* channels) — slicing by selection count
                                // silently dropped any selected channel whose number is higher
                                // than how many are selected (e.g. channel 5 with only 3
                                // selected). Column filtering by the actual selected channel
                                // numbers happens later, at export time.
                                const channeldatavalues = channelData
                                    .slice(0, NUM_CHANNELS + 1)
                                    .map((value) => (value !== undefined ? value : null))
                                    .filter((value): value is number => value !== null); // Filter out null values
                                // Check if recording is enabled
                                recordingBuffers[activeBufferIndex][fillingindex.current] = channeldatavalues;

                                if (fillingindex.current >= MAX_BUFFER_SIZE - 1) {
                                    processBuffer(activeBufferIndex, canvasElementCountRef.current, selectedChannels);
                                    activeBufferIndex = (activeBufferIndex + 1) % NUM_BUFFERS;
                                }
                                fillingindex.current = (fillingindex.current + 1) % MAX_BUFFER_SIZE;
                                const elapsedTime = Date.now() - recordingStartTimeRef.current;
                                setRecordingElapsedTime(() => checkRecordingLimit(elapsedTime));

                            }

                            if (prevSampleCounterRef.current !== null) {
                                // If there was a previous counter value, check for data loss
                                const expectedCounter: number = (prevSampleCounterRef.current + 1) % 256; // Calculate the expected counter value
                                if (counter !== expectedCounter) {
                                    // Check for data loss by comparing the current counter with the expected counter
                                    console.warn(
                                        `Data loss detected! Previous counter: ${prevSampleCounterRef.current}, Current counter: ${counter}`
                                    );
                                }
                            }
                            prevSampleCounterRef.current = counter; // Update the previous counter with the current counter
                            buffer.splice(0, endByteIndex + 1); // Remove the processed packet from the buffer
                        } else {
                            buffer.splice(0, syncIndex + 1); // If packet is incomplete, remove bytes up to the sync byte
                        }
                    } else {
                        break; // If a full packet is not available, exit the loop and wait for more data
                    }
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
        if (isRecordingRef.current) {
            // Stop the recording if it is currently active
            stopRecording();

        } else {
            // Start a new recording session
            isRecordingRef.current = true;
            const now = new Date();
            recordingStartTimeRef.current = Date.now();
            recordingStoppedRef.current = false;
            setRecordingElapsedTime(Date.now());
            setIsRecordButtonDisabled(true);

            const base = `ChordsWeb-${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}-` +
                `${String(now.getHours()).padStart(2, '0')}${String(now.getMinutes()).padStart(2, '0')}${String(now.getSeconds()).padStart(2, '0')}`;

            currentFileNameRef.current = `${base}.csv`;
            // The band's accelerometer goes to its own file.
            accelBufferRef.current = [];
            accelFileNameRef.current = imuCharRef.current ? `${base}-Accel.csv` : "";
        }
    };

    // Stops the recording at the chosen end time, or at 24 h at the latest.
    const recordingStoppedRef = useRef(false);
    const checkRecordingLimit = (elapsedTime: number): number => {
        const limit = endTimeRef.current ?? MAX_RECORDING_MS;
        if (elapsedTime < limit) return elapsedTime;
        if (!recordingStoppedRef.current) {
            recordingStoppedRef.current = true;
            if (endTimeRef.current === null) toast.warning("Recording stopped: the maximum recording time is 24 hours.");
            stopRecording();
        }
        return limit;
    };

    const stopRecording = async () => {
        if (!recordingStartTimeRef) {
            toast.error("Recording start time was not captured.");
            return;
        }
        isRecordingRef.current = false;
        setRecordingElapsedTime(0);
        setIsRecordButtonDisabled(false);
        setIsDisplay(true);

        recordingStartTimeRef.current = 0;
        existingRecordRef.current = undefined;

        flushAccelBuffer();
        const files = [currentFileNameRef.current, accelFileNameRef.current].filter(Boolean);
        const base = currentFileNameRef.current.replace(/\.csv$/i, "");
        accelFileNameRef.current = "";

        // Name typed during the recording: it replaces the "ChordsWeb" prefix,
        // the date and time stay (e.g. "Arm_test-20261211-154530.csv").
        const name = sanitizeRecordingName(recordingNameRef.current);
        recordingNameRef.current = "";
        setRecordingName("");

        // Re-fetch datasets from IndexedDB after recording stops
        const fetchData = async () => {
            if (name && base) {
                await renameRecording(base, base.replace(/^ChordsWeb/, name), files);
            }
            const data = await getFileCountFromIndexedDB();
            setDatasets(data); // Update datasets with the latest data
        };
        // Call fetchData after stopping the recording
        fetchData();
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
                <p className="text-xs justify-start font-semibold text-gray-500 ">
                    <span className="font-bold text-gray-600">Zoom Level:</span> {Zoom}x
                </p>
                <div className="relative w-[28rem] flex items-center rounded-lg py-2 border border-gray-300 dark:border-gray-600 mb-4">
                    {/* Button for setting Zoom to 1 */}
                    <button
                        className="text-gray-700 dark:text-gray-400 mx-1 px-2 py-1 border rounded hover:bg-gray-200 dark:hover:bg-gray-700"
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
                        className="text-gray-700 dark:text-gray-400 mx-2 px-2 py-1 border rounded hover:bg-gray-200 dark:hover:bg-gray-700"
                        onClick={() => SetZoom(10)}
                    >
                        10
                    </button>
                </div>
            </div>

            {/* Time-Base Selection */}
            {isDisplay && (
                <div className="relative w-full flex flex-col items-start  text-sm">
                    <p className="text-xs font-semibold text-gray-500 ">
                        <span className="font-bold text-gray-600">Time Base:</span> {timeBase} Seconds
                    </p>
                    <div className="relative w-[28rem] flex items-center rounded-lg py-2 border border-gray-300 dark:border-gray-600">
                        {/* Buttons & Slider */}
                        <button
                            className="text-gray-700 dark:text-gray-400 mx-1 px-2 py-1 border rounded hover:bg-gray-200 dark:hover:bg-gray-700"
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
                            className="text-gray-700 dark:text-gray-400 mx-2 px-2 py-1 border rounded hover:bg-gray-200 dark:hover:bg-gray-700"
                            onClick={() => setTimeBase(10)}
                        >
                            10
                        </button>
                    </div>
                </div>
            )}
        </>
    );

    return (
        <div className="flex-none items-center justify-center pb-4 bg-g min-w-0">
            {/* Left-aligned section */}
            <div className="absolute left-4 flex items-center mx-0 px-0 space-x-1">
                {isRecordingRef.current && (
                    <div className="flex items-center space-x-1 w-min">
                        <button className="flex items-center justify-center px-1 py-2   select-none min-w-20 bg-primary text-destructive whitespace-nowrap rounded-xl"
                        >
                            {formatTime(recordingElapsedTime)}
                        </button>
                        <Separator orientation="vertical" className="bg-primary h-9 " />
                        <div>
                            <Popover
                                open={isEndTimePopoverOpen}
                                onOpenChange={setIsEndTimePopoverOpen}
                            >
                                <PopoverTrigger asChild>
                                    <Button
                                        className="flex items-center justify-center px-1 py-2   select-none min-w-10  text-destructive whitespace-nowrap rounded-xl"
                                        variant="destructive"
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
                                <PopoverContent className="w-64 p-4 mx-4">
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
                            </Popover>
                        </div>
                        <TooltipProvider>
                            <Tooltip>
                                <TooltipTrigger asChild>
                                    <Input
                                        type="text"
                                        placeholder="File name"
                                        aria-label="Recording file name (optional)"
                                        value={recordingName}
                                        maxLength={50}
                                        onChange={(e) => {
                                            setRecordingName(e.target.value);
                                            recordingNameRef.current = e.target.value;
                                        }}
                                        onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
                                        className="h-9 w-36 rounded-xl"
                                    />
                                </TooltipTrigger>
                                <TooltipContent>
                                    <p>Optional: the recording is saved under this name when it stops</p>
                                </TooltipContent>
                            </Tooltip>
                        </TooltipProvider>
                    </div>
                )}
            </div>

            {/* Center-aligned buttons */}
            <div className="flex flex-wrap gap-3 items-center justify-center min-w-0 px-4">
                {/* Connection controls */}
                {isDeviceConnected || isLoading || isfftLoading ? (
                    <TooltipProvider>
                        <Tooltip>
                            <TooltipTrigger asChild>
                                <Button
                                    className="flex items-center gap-1 py-2 px-4 rounded-xl font-semibold"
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
                    <div className="flex items-center h-10 rounded-xl overflow-hidden text-primary-foreground font-semibold">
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
                    <Button
                        className="flex items-center gap-1 py-2 px-4 rounded-xl font-semibold"
                        onClick={() => {
                            localStorage.setItem("autoConnectSerial", "true"); // Auto-connect flag
                            router.push("/serial-plotter");
                        }}
                    >
                        <span className="hidden min-[1230px]:inline">Serial Wizard</span>
                        <Wand2 size={17} className="min-[1230px]:hidden" />
                    </Button>
                )}

                {/* App switcher: open any application on the already-connected device */}
                {isDeviceConnected && (() => {
                    const current = VIEWS.find((v) => v.id === currentView) ?? VIEWS[0];
                    const CurrentIcon = current.icon;
                    return (
                        <Popover open={isViewMenuOpen} onOpenChange={setIsViewMenuOpen}>
                            <PopoverTrigger asChild>
                                <Button
                                    className="flex items-center gap-1.5 rounded-xl"
                                    disabled={isRecordingRef.current || isPauseState}
                                >
                                    <CurrentIcon size={17} />
                                    <span className="hidden min-[1230px]:inline">{current.label}</span>
                                    <ChevronUp size={15} className="opacity-70" />
                                </Button>
                            </PopoverTrigger>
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
                    <div className="flex items-center gap-0.5 mx-0 px-0">
                        <TooltipProvider>
                            <Tooltip>
                                <TooltipTrigger asChild>
                                    <Button
                                        className="rounded-xl rounded-r-none"
                                        onClick={handlePrevSnapshot}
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
                                    <Button className="rounded-xl rounded-l-none rounded-r-none" onClick={togglePause} disabled={isRecordingRef.current}>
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
                                        onClick={handleNextSnapshot}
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
                                    onClick={handleRecord}
                                    disabled={isPauseState}
                                >
                                    {isRecordingRef.current ? (
                                        <CircleStop />
                                    ) : (
                                        <Circle fill="red" />
                                    )}
                                </Button>
                            </TooltipTrigger>
                            <TooltipContent>
                                <p>
                                    {!isRecordingRef.current
                                        ? "Start Recording"
                                        : "Stop Recording"}
                                </p>
                            </TooltipContent>
                        </Tooltip>
                    </TooltipProvider>
                )}

                {/* Save/Delete data buttons with tooltip */}
                {isDeviceConnected && (
                    <TooltipProvider>
                        <div className="flex">
                            <Popover>
                                <PopoverTrigger asChild>
                                    <Button className="rounded-xl p-4">
                                        <FileArchive size={16} />
                                    </Button>
                                </PopoverTrigger>
                                <PopoverContent className="p-4 text-base shadow-lg rounded-xl w-full mx-4 mb-2">
                                    <div className="space-y-4">
                                        {/* List each file with download and delete actions. Scrolls
                                            on its own so every recording is reachable however many
                                            there are; the buttons below stay visible. */}
                                        <div className="max-h-[min(60vh,24rem)] overflow-y-auto space-y-4 pr-1 [scrollbar-width:thin] [scrollbar-color:hsl(var(--muted-foreground)/0.4)_transparent] [&::-webkit-scrollbar]:w-1.5 [&::-webkit-scrollbar-thumb]:rounded-full [&::-webkit-scrollbar-thumb]:bg-muted-foreground/40 [&::-webkit-scrollbar-track]:bg-transparent">
                                        {datasets.length > 0 ? (
                                            datasets.map((dataset) => (
                                                <div key={dataset} className="flex justify-between items-center">
                                                    {/* Display the filename directly */}
                                                    <span className=" mr-4">
                                                        {dataset}
                                                    </span>

                                                    <div className="flex space-x-2">
                                                        {/* Save file by filename */}
                                                        <Button
                                                            onClick={() => saveDataByFilename(dataset, canvasCount, selectedChannels)}
                                                            className="rounded-xl px-4"
                                                        >
                                                            <Download size={16} />
                                                        </Button>

                                                        {/* Delete file by filename */}
                                                        <Button
                                                            onClick={() => {
                                                                deleteFileByFilename(dataset);
                                                            }}
                                                            className="rounded-xl px-4"
                                                        >
                                                            <Trash2 size={16} />
                                                        </Button>

                                                    </div>
                                                </div>
                                            ))
                                        ) : (
                                            <p className="text-base ">No datasets available</p>
                                        )}
                                        </div>
                                        {/* Download all as ZIP and delete all options */}
                                        {datasets.length > 0 && (
                                            <div className="flex justify-between mt-4">
                                                <Button
                                                    onClick={saveAllDataAsZip}
                                                    className="rounded-xl p-2 w-full mr-2"
                                                >
                                                    Download All as Zip
                                                </Button>
                                                <Button
                                                    onClick={deleteAllDataFromIndexedDB}
                                                    className="rounded-xl p-2 w-full"
                                                >
                                                    Delete All
                                                </Button>
                                            </div>
                                        )}
                                    </div>
                                </PopoverContent>
                            </Popover>
                        </div>
                    </TooltipProvider>
                )}
                {isDeviceConnected && !FFTDeviceConnected && (
                    <Popover
                        open={isFilterPopoverOpen}
                        onOpenChange={setIsFilterPopoverOpen}
                    >
                        <PopoverTrigger asChild>
                            <Button
                                className="flex items-center gap-1 justify-center px-3 py-2 select-none min-w-12 whitespace-nowrap rounded-xl"
                                disabled={isPauseState || isRecordingRef.current}
                            >
                                <FilterIcon size={17} className="min-[1230px]:hidden" />
                                <span className="hidden min-[1230px]:inline">Filter</span>
                            </Button>
                        </PopoverTrigger>
                        <PopoverContent className="w-50 p-4 mx-4 mb-2">
                            <div className="flex flex-col max-h-80 overflow-y-auto">
                                <div className="flex items-center pb-2 ">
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
                                                onClick={() => removeHPFFromAllChannels(Array.from({ length: maxCanvasElementCountRef.current }, (_, i) => i))}
                                                className={`rounded-xl rounded-r-none border-0
                                          ${Object.keys(appliedHPFiltersRef.current).length === 0
                                                        ? "bg-red-700 hover:bg-white-500 hover:text-white text-white" // Disabled background
                                                        : "bg-white-500" // Active background
                                                    }`}
                                            >
                                                <CircleOff size={17} />
                                            </Button>
                                            <Button
                                                variant="outline"
                                                size="sm"
                                                title="High-pass filter 0.1 Hz"
                                                onClick={() => applyHPFToAllChannels(Array.from({ length: maxCanvasElementCountRef.current }, (_, i) => i), 1)}
                                                className={`rounded-xl rounded-l-none border-0 whitespace-nowrap
                                          ${Object.keys(appliedHPFiltersRef.current).length === maxCanvasElementCountRef.current && Object.values(appliedHPFiltersRef.current).every((value) => value === 1)
                                                        ? "bg-green-700 hover:bg-white-500 text-white hover:text-white" // Disabled background
                                                        : "bg-white-500" // Active background
                                                    }`}
                                            >
                                                HPF
                                            </Button>
                                        </div>
                                    </div>
                                </div>
                                <div className="flex flex-col space-y-2">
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
                                                        onClick={() => removeHPFilter(index)}
                                                        className={`rounded-xl rounded-r-none border-0
                                                        ${appliedHPFiltersRef.current[index] === undefined
                                                                ? "bg-red-700 hover:bg-white-500 hover:text-white text-white" // Disabled background
                                                                : "bg-white-500" // Active background
                                                            }`}
                                                    >
                                                        <CircleOff size={17} />
                                                    </Button>
                                                    <Button
                                                        variant="outline"
                                                        size="sm"
                                                        title="High-pass filter 0.1 Hz"
                                                        onClick={() => handleHPFSelection(index, 1)}
                                                        className={`rounded-xl rounded-l-none border-0 whitespace-nowrap
                                                        ${appliedHPFiltersRef.current[index] === 1
                                                                ? "bg-green-700 hover:bg-white-500 text-white hover:text-white" // Disabled background
                                                                : "bg-white-500" // Active background
                                                            }`}
                                                    >
                                                        HPF
                                                    </Button>
                                                </div>
                                            </div>
                                        </div>
                                    ))}
                                </div>
                            </div>
                        </PopoverContent>
                    </Popover>
                )}

                {FFTDeviceConnected && (
                    <Popover open={isFilterPopoverOpen} onOpenChange={setIsFilterPopoverOpen}>
                        <PopoverTrigger asChild>
                            <Button
                                className="flex items-center gap-1 justify-center px-3 py-2 select-none min-w-12 whitespace-nowrap rounded-xl"
                                disabled={!isDisplay || isRecordingRef.current}
                            >
                                <FilterIcon size={17} className="min-[1230px]:hidden" />
                                <span className="hidden min-[1230px]:inline">Filter</span>
                            </Button>
                        </PopoverTrigger>
                        <PopoverContent className="w-50 p-4 mx-4 mb-2">
                            <div className="flex flex-col max-h-80 overflow-y-auto">
                                <div className="flex items-center pb-2 ">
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
                                                onClick={() => removeHPFFromAllChannels(Array.from({ length: maxCanvasElementCountRef.current }, (_, i) => i))}
                                                className={`rounded-xl rounded-r-none border-0
                                          ${Object.keys(appliedHPFiltersRef.current).length === 0
                                                        ? "bg-red-700 hover:bg-white-500 hover:text-white text-white" // Disabled background
                                                        : "bg-white-500" // Active background
                                                    }`}
                                            >
                                                <CircleOff size={17} />
                                            </Button>
                                            <Button
                                                variant="outline"
                                                size="sm"
                                                title="High-pass filter 0.1 Hz"
                                                onClick={() => applyHPFToAllChannels(Array.from({ length: maxCanvasElementCountRef.current }, (_, i) => i), 1)}
                                                className={`rounded-xl rounded-l-none border-0 whitespace-nowrap
                                          ${Object.keys(appliedHPFiltersRef.current).length === maxCanvasElementCountRef.current && Object.values(appliedHPFiltersRef.current).every((value) => value === 1)
                                                        ? "bg-green-700 hover:bg-white-500 text-white hover:text-white" // Disabled background
                                                        : "bg-white-500" // Active background
                                                    }`}
                                            >
                                                HPF
                                            </Button>
                                        </div>
                                    </div>
                                </div>
                                <div className="flex flex-col space-y-2">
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
                                                        onClick={() => removeHPFilter(index)}
                                                        className={`rounded-xl rounded-r-none border-0
                                                        ${appliedHPFiltersRef.current[index] === undefined
                                                                ? "bg-red-700 hover:bg-white-500 hover:text-white text-white" // Disabled background
                                                                : "bg-white-500" // Active background
                                                            }`}
                                                    >
                                                        <CircleOff size={17} />
                                                    </Button>
                                                    <Button
                                                        variant="outline"
                                                        size="sm"
                                                        title="High-pass filter 0.1 Hz"
                                                        onClick={() => handleHPFSelection(index, 1)}
                                                        className={`rounded-xl rounded-l-none border-0 whitespace-nowrap
                                                        ${appliedHPFiltersRef.current[index] === 1
                                                                ? "bg-green-700 hover:bg-white-500 text-white hover:text-white" // Disabled background
                                                                : "bg-white-500" // Active background
                                                            }`}
                                                    >
                                                        HPF
                                                    </Button>
                                                </div>
                                            </div>
                                        </div>
                                    ))}
                                </div>
                            </div>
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
                        <PopoverTrigger asChild>
                            <Button className="flex items-center justify-center select-none whitespace-nowrap rounded-lg" >
                                <Settings size={16} />
                            </Button>
                        </PopoverTrigger>
                        <PopoverContent className="w-[30rem] p-4 rounded-md shadow-md text-sm mx-4 mb-2">
                            <TooltipProvider>
                                <div className={`space-y-6 ${!isDisplay ? "flex justify-center" : ""}`}>
                                    {/* Channel Selection */}
                                    {isDisplay && !isRecordingRef.current && (
                                        <div className="flex items-center justify-center rounded-lg ">
                                            <div className="w-full">
                                                {/* Channels Count & Select All Button */}
                                                <div className="flex items-center justify-between " >
                                                    <h3 className="text-xs font-semibold text-gray-500">
                                                        <span className="font-bold text-gray-600">Channels Count:</span> {selectedChannels.length}
                                                    </h3>
                                                    {!(selectedChannels.length === getMaxSelectableChannels() && manuallySelected) && (
                                                        <button
                                                            onClick={handleSelectAllToggle}
                                                            className={`px-4 py-1 text-xs font-light rounded-lg transition m-2 ${isSelectAllDisabled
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
                        <PopoverTrigger asChild>
                            <Button
                                className={
                                    `flex items-center justify-center select-none whitespace-nowrap rounded-lg ${getBatteryColor(batteryLevel)}`
                                }
                            >
                                {getBatteryIcon(batteryLevel)}
                            </Button>
                        </PopoverTrigger>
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