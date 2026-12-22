![Chords Default](public/assets/dark/chords.png)

Chords is a browser app for visualizing and recording biopotential signals (ECG, EMG, EOG and EEG). Connect a [compatible board](#supported-hardware) over USB (Web Serial) or Bluetooth (Web Bluetooth) and Chords plots its channels in real time, filters them, and records them to CSV. Nothing to install: everything runs and is stored in your browser.

> [!NOTE]
> USB boards need the [Chords Arduino Firmware](https://github.com/upsidedownlabs/Chords-Arduino-Firmware). If a supported board has no valid firmware, Chords offers to flash it for you (see [Firmware update](#firmware-update)).

## Features

- **One-click connection**: connect over **Serial** (USB) or **BLE** (Bluetooth). Chords detects the board, its channel count, ADC resolution and sampling rate automatically.
- **Real-time plotting**: WebGL plots of up to 16 channels, color-coded per channel, with adjustable **zoom** (1–10x) and **time base** (1–10 s per window).
- **Four visualizers** on the same connection, switchable from the app switcher:
  - **Chords Visualizer**: raw multi-channel waveforms.
  - **FFT Visualizer**: spectrum of one channel plus EEG band power (Delta, Theta, Alpha, Beta, Gamma), shown as bars or as the *Beta Candle* focus indicator.
  - **Rep-Forge**: EMG waveform with its envelope and a muscle-activity bar per channel (up to 6 channels).
  - **ECG Visualizer**: heart rate (BPM) with R-peaks marked on the trace.
- **Pause and step back**: freeze the plot and step back through the last five complete windows.
- **Filters**: per-channel or all-channel 0.1 Hz high-pass, EMG / ECG / EOG / EEG filters, and a 50 Hz or 60 Hz notch.
- **Recording**: record to CSV with an optional custom name and an optional end time (up to 24 hours).
- **Recordings manager**: download a single CSV, chosen channels only, or everything as a ZIP; delete one or all files; recover incomplete recordings.
- **NPG Lite EMG Band support**: 3- or 6-channel EMG over Bluetooth with a synced accelerometer (XYZ) panel, recorded alongside the EMG, and a battery indicator.
- **Firmware update**: flash the latest Chords firmware to supported boards straight from the browser.
- **Serial Wizard**: a general serial plotter and monitor for any device.
- Light and dark themes.

## Requirements

- A desktop browser with Web Serial / Web Bluetooth: **Google Chrome**, **Microsoft Edge** or **Opera**. Firefox, Safari and mobile browsers are not supported.
- A [supported board](#supported-hardware) and a BioAmp sensor (for example [BioAmp EXG Pill](https://docs.upsidedownlabs.tech/hardware/bioamp/bioamp-exg-pill/index.html)).

> [!WARNING]
> Keep electrode leads disconnected while the board is connected to a laptop on charge or being programmed over USB. Use battery power for on-body recordings.

## Supported hardware

### USB (Serial)

| Board | ADC | Channels | Sampling rate |
|---|---|---|---|
| Arduino UNO R3, Genuino UNO, Maker UNO / UNO clones | 10-bit | 6 | 250 SPS |
| Arduino Nano Classic / Nano clones | 10-bit | 8 | 250 SPS |
| Arduino MEGA 2560 R3 / clones | 10-bit | 16 | 250 SPS |
| Arduino UNO R4 Minima, UNO R4 WiFi | 14-bit | 6 | 500 SPS |
| Arduino GIGA R1 | 16-bit | 6 | 500 SPS |
| Raspberry Pi Pico (RP2040) | 12-bit | 3 | 500 SPS |
| STM32G4 Core Board | 12-bit | 16 | 250 SPS |
| STM32F4 Black Pill | 12-bit | 8 | 500 SPS |
| ESP32-S3 | 12-bit | 16 | 250 SPS |
| NPG Lite (3 or 6 channels) | 12-bit | 3 / 6 | 500 SPS |

### Bluetooth (BLE)

| Device | Channels | Extras |
|---|---|---|
| NPG Lite | 3 | Battery level |
| NPG Lite EMG Band | 3 / 6 | Accelerometer (XYZ), battery level |

Chords measures the BLE sample rate from the incoming stream; live filters wait until the rate is known. For details on the Band's BLE protocol, timing and recording limits, see [NPG Lite EMG Band acquisition](BAND-PROTOCOL.md).

## How to use

1. Open Chords in Chrome, Edge or Opera and click **Visualize Now**.
2. Click **Serial** for a USB board or **BLE** for a Bluetooth device, then pick it in the browser's device list.
3. Data starts plotting in the **Chords Visualizer**. Use the app switcher to open the **FFT**, **Rep-Forge** or **ECG** visualizer on the same connection.
4. Open **Channel Settings** (gear icon) to choose which channels to show, or use **Select All**. The **Zoom** and **Time Base** sliders are there too.
5. Click **Filter** to set filters per channel, or use the top row to apply one to all channels (see [Filters](#filters)).
6. Click **Pause** to freeze the plot, then use the arrow buttons to step back through the last five windows. Click **Resume** to continue.
7. Optionally type a name in the **File name** box, then click **Record**. While recording, click the end-time button (∞) to stop automatically after 1, 10, 20, 30 or a custom number of minutes. Click **Stop** to finish.
8. Open **Recordings** to download or delete your files (see [Recordings](#recordings)).
9. On a BLE device, click the battery icon to see the battery level.
10. Click **Disconnect** to stop streaming and release the device.

The view switcher and filters are locked while recording or paused, so the recorded data stays consistent.

## Filters

| Filter | What it does |
|---|---|
| High-pass 0.1 Hz | Removes DC offset and slow baseline drift. On by default; can be turned off per channel or for all channels. |
| EMG (muscle) | 70 Hz high-pass. |
| ECG (heart) | 30 Hz low-pass. |
| EOG (eye) | 10 Hz low-pass. |
| EEG (brain) | 45 Hz low-pass. |
| Notch 50 / 60 Hz | Removes mains interference. Pick the frequency of your local power supply. |

- If the sampling rate is too low for a selected filter, that filter is bypassed and Chords tells you so.
- Rep-Forge and the NPG Lite EMG Band offer only the EMG filter, and the Band applies it by default.
- The FFT Visualizer applies the EEG filter to its channel.

## Recordings

Recordings are stored in your browser (IndexedDB) until you delete them. They stay on your computer and are not uploaded anywhere.

- **File names**: `ChordsWeb-YYYYMMDD-HHMMSS.csv`. If you typed a name, it replaces `ChordsWeb`, for example `Arm_test-20261211-154530.csv`. If the name is taken, `-1`, `-2`, … is added.
- **CSV format**: a `Counter` column followed by one column per channel. The format is compatible with [Chords Python](https://github.com/upsidedownlabs/Chords-Python).
- **Accelerometer**: with the NPG Lite EMG Band, the XYZ data goes to a separate `…-Accel.csv` file (`AccelX`, `AccelY`, `AccelZ`, raw sensor values).
- **Band timing**: with firmware that supports it, Band recordings store the device's raw ADC values before any filtering and add `Sequence`, `Device_us` and `Flags` columns. Chords shows "Recording unfiltered signal" when this is the case. See [BAND-PROTOCOL.md](BAND-PROTOCOL.md).
- **Downloads**:
  - **Full CSV** downloads one recording.
  - **Choose channels** downloads a CSV with only the channels you select.
  - **Download all (ZIP)** puts each recording in its own folder, with its accelerometer file and acquisition settings (JSON) where available. The ZIP is limited to 256 MiB of CSV data; download larger recordings as individual CSVs.
- **Recover incomplete recordings**: if a recording was interrupted (for example, the tab closed or the device dropped), **Download recovery ZIP** exports whatever was saved. Some samples may be missing, so don't treat these as complete recordings.

To check for dropped samples, the `Counter` column should increase by 1 on every row (wrapping from 255 to 0), and the number of rows should match the sampling rate × the duration.

## Firmware update

When you connect a supported USB board that has no valid Chords firmware, Chords opens a **firmware update** dialog. It downloads the latest release of [Chords Arduino Firmware](https://github.com/upsidedownlabs/Chords-Arduino-Firmware/releases/latest), flashes the board from the browser (Web Serial / WebUSB), and reconnects.

Supported for: Arduino UNO R3 / Genuino UNO / UNO clones, Nano Classic / Nano clones, MEGA 2560 / clones, UNO R4 Minima and WiFi, GIGA R1, Raspberry Pi Pico, STM32G4 Core Board, STM32F4 Black Pill (F401CC / F411CE), ESP32-S3 and NPG Lite (ESP32-C6). The dialog shows board-specific steps, such as putting the board in bootloader mode. On Windows, some bootloaders need the WinUSB driver, and the dialog links to the driver tool when needed.

If an NPG Lite connected over BLE runs old firmware, the battery menu links to the [NPG Lite Flasher](https://upsidedownlabs.github.io/NPG-Lite-Flasher-Web).

## Serial Wizard

A general-purpose serial tool for any device. Open it with the **Serial Wizard** button, shown when no device is connected.

- **Plotter**, **Monitor**, or both side by side.
- Baud rates from 9600 to 921600.
- Send text commands to the device.
- The plot scales automatically to the incoming data.

## Development

Requires Node.js (CI uses Node 26).

```bash
npm install
npm run dev        # start the dev server at http://localhost:3000
npm test           # run the test suite
npm run lint
npm run build      # production build (static export)
```

## Technologies Used

- [Next.js](https://nextjs.org/): React framework.
- [TypeScript](https://www.typescriptlang.org/): statically typed superset of JavaScript.
- [Tailwind CSS](https://tailwindcss.com/): utility-first CSS framework.
- [shadcn/ui](https://ui.shadcn.com/): reusable components built on Radix UI.
- [WebGL Plot](https://webgl-plot.vercel.app/): real-time plotting library.
- [IndexedDB](https://developer.mozilla.org/en-US/docs/Web/API/IndexedDB_API) (in a Web Worker): browser database for recordings.
- [Web Serial](https://developer.mozilla.org/en-US/docs/Web/API/Web_Serial_API), [Web Bluetooth](https://developer.mozilla.org/en-US/docs/Web/API/Web_Bluetooth_API) and [WebUSB](https://developer.mozilla.org/en-US/docs/Web/API/WebUSB_API): device connection and firmware flashing.
- [JSZip](https://stuk.github.io/jszip/): ZIP export.

## Icons Used

- [Lucide React](https://lucide.dev/guide/packages/lucide-react)

## Contributors

Thank you for contributing to our project! Your support is invaluable in creating & enhancing Chords-Web and making it even better. 😊

<center>
<a href="https://github.com/upsidedownlabs/Chords-Web/graphs/contributors">
  <img src="https://contrib.rocks/image?repo=upsidedownlabs/Chords-Web" />
</a>
</center>
