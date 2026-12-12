// TypeScript filter classes for Chords
// Made with <3 at Upside Down labs
// Author: Aman Maheshwari
//
// Reference:
// https://docs.scipy.org/doc/scipy/reference/generated/scipy.signal.butter.html
// https://courses.ideate.cmu.edu/16-223/f2020/Arduino/FilterDemos/filter_gen.py
//
// Note:
// filter_gen.py provides C/C++ type functions which we have converted to TS

export class HighPassFilter {
    // State variables for the filter
    private z1: number;
    private z2: number;
    private x1: number;
    private currentSamplingRate: number;

    constructor() {
        this.z1 = 0;
        this.z2 = 0;
        this.x1 = 0;
        this.currentSamplingRate = 0;
    }

    // Set the sampling rate (250, 500 or 1000 Hz)
    setSamplingRate(samplingRate: number): void {
        if (this.currentSamplingRate !== samplingRate) {
            // flush history because the biquad coefficients changed
            this.z1 = this.z2 = this.x1 = 0;
        }
        this.currentSamplingRate = samplingRate;
    }

    // Process the input sample through the appropriate high-pass filter.
    // type 0 = off: the raw input is returned, but the filter history keeps
    // running so turning it back on starts from the current baseline.
    process(input: number, type: number): number {
        let output = input;

        switch (this.currentSamplingRate) {
            case 250:
                // High-Pass Butterworth IIR digital filter for 250Hz
                // Sampling rate: 250.0 Hz, frequency: 0.1 Hz.
                {
                    this.x1 = output - (-1.99644570 * this.z1) - (0.99645200 * this.z2);
                    output = (0.99822443 * this.x1) + (-1.99644885 * this.z1) + (0.99822443 * this.z2);
                    this.z2 = this.z1;
                    this.z1 = this.x1;
                }
                break;

            case 500:
                // High-Pass Butterworth IIR digital filter for 500Hz
                // Sampling rate: 500.0 Hz, frequency: 0.1 Hz.
                {
                    this.x1 = output - (-1.99822285 * this.z1) - (0.99822443 * this.z2);
                    output = (0.99911182 * this.x1) + (-1.99822364 * this.z1) + (0.99911182 * this.z2);
                    this.z2 = this.z1;
                    this.z1 = this.x1;
                }
                break;

            case 1000:
                // High-Pass Butterworth IIR digital filter for 1000Hz
                // Sampling rate: 1000.0 Hz, frequency: 0.1 Hz.
                {
                    this.x1 = output - (-1.99911142 * this.z1) - (0.99911182 * this.z2);
                    output = (0.99955581 * this.x1) + (-1.99911162 * this.z1) + (0.99955581 * this.z2);
                    this.z2 = this.z1;
                    this.z1 = this.x1;
                }
                break;

            default:
                if (!type) return input;
                throw new Error(`Unsupported sampling rate: ${this.currentSamplingRate}. Only 250Hz, 500Hz and 1000Hz are supported.`);
        }

        return type ? output : input;
    }
}

//Notch Filter 50Hz/60Hz
export class EXGFilter {
    // Properties to hold the state of the filter
    private z1: number;
    private z2: number;
    private x1: number;
    private x2: number;
    private x3: number;
    private x4: number;
    private bits: string | null;
    private bitsPoints: number;
    private yScale: number;
    private currentSamplingRate: number;


    constructor() {
        // Initialize state variables
        this.z1 = 0;
        this.z2 = 0;
        this.x1 = 0;
        this.x2 = 0;
        this.x3 = 0;
        this.x4 = 0;
        this.bits = null;
        this.bitsPoints = 0;
        this.yScale = 0;
        this.currentSamplingRate = 0;
    }
    //bits-
    //1.500 
    //2.250
    //TYPE-
    //1.ECG
    //2.EOG
    //3.EEG
    //4.EMG
    // function to apply the 
    setbits(bits: string, currentSamplingRate: number): void {
        this.currentSamplingRate = currentSamplingRate;
        this.bits = bits;
        this.bitsPoints = Math.pow(2, parseInt(bits)
        ); // Adjust according to your ADC resolution
        this.yScale = 2 / this.bitsPoints;
    }

    process(input: number, type: number): number {
        if (!type) return input * this.yScale;
        let output = input;
        let chData = 0;
        switch (this.currentSamplingRate) {
            //bitsrate 500Hz
            case 500:
                switch (type) {
                    case 1: // ECG Sampling rate: 500.0 Hz, frequency: 30.0 Hz.
                        // Filter is order 2, implemented as second-order sections (biquads).
                        this.x1 = output - (-1.47548044 * this.z1) - (0.58691951 * this.z2);
                        output = 0.02785977 * this.x1 + 0.05571953 * this.z1 + 0.02785977 * this.z2;
                        this.z2 = this.z1;
                        this.z1 = this.x1;
                        chData = output * this.yScale;
                        break;
                    case 2: // EOG Sampling rate: 500.0 Hz, frequency: 10.0 Hz.
                        // Filter is order 2, implemented as second-order sections (biquads).
                        this.x2 = output - (-1.82269493 * this.z1) - (0.83718165 * this.z2);
                        output = 0.00362168 * this.x2 + 0.00724336 * this.z1 + 0.00362168 * this.z2;
                        this.z2 = this.z1;
                        this.z1 = this.x2;
                        chData = output * this.yScale;
                        break;
                    case 3: // EEG Sampling rate: 500.0 Hz, frequency: 45.0 Hz.
                        // Filter is order 2, implemented as second-order sections (biquads).
                        this.x3 = output - (-0.51930341 * this.z1) - (0.21965398 * this.z2);
                        output = 0.17508764 * this.x3 + 0.35017529 * this.z1 + 0.17508764 * this.z2;
                        this.z2 = this.z1;
                        this.z1 = this.x3;
                        chData = output * this.yScale;
                        break;
                    case 4: // EMG Sampling rate: 500.0 Hz, frequency: 70.0 Hz.
                        // Filter is order 2, implemented as second-order sections (biquads).
                        this.x4 = output - (-0.82523238 * this.z1) - (0.29463653 * this.z2);
                        output = 0.52996723 * this.x4 + -1.05993445 * this.z1 + 0.52996723 * this.z2;
                        this.z2 = this.z1;
                        this.z1 = this.x4;
                        chData = output * this.yScale;
                        break;
                    default:
                        break;
                }
                break;
            //bitsrate 1000Hz
            case 1000:
                switch (type) {
                    case 1: // ECG Sampling rate: 1000.0 Hz, frequency: 30.0 Hz.
                        this.x1 = output - (-1.73472577 * this.z1) - (0.76600660 * this.z2);
                        output = 0.00782021 * this.x1 + 0.01564042 * this.z1 + 0.00782021 * this.z2;
                        this.z2 = this.z1;
                        this.z1 = this.x1;
                        chData = output * this.yScale;
                        break;
                    case 2: // EOG Sampling rate: 1000.0 Hz, frequency: 10.0 Hz.
                        this.x2 = output - (-1.91119707 * this.z1) - (0.91497583 * this.z2);
                        output = 0.00094469 * this.x2 + 0.00188938 * this.z1 + 0.00094469 * this.z2;
                        this.z2 = this.z1;
                        this.z1 = this.x2;
                        chData = output * this.yScale;
                        break;
                    case 3: // EEG Sampling rate: 1000.0 Hz, frequency: 45.0 Hz.
                        this.x3 = output - (-1.60413018 * this.z1) - (0.67045791 * this.z2);
                        output = 0.01658193 * this.x3 + 0.03316386 * this.z1 + 0.01658193 * this.z2;
                        this.z2 = this.z1;
                        this.z1 = this.x3;
                        chData = output * this.yScale;
                        break;
                    case 4: // EMG Sampling rate: 1000.0 Hz, frequency: 70.0 Hz.
                        this.x4 = output - (-1.39089528 * this.z1) - (0.53719462 * this.z2);
                        output = 0.73202248 * this.x4 + -1.46404495 * this.z1 + 0.73202248 * this.z2;
                        this.z2 = this.z1;
                        this.z1 = this.x4;
                        chData = output * this.yScale;
                        break;
                    default:
                        break;
                }
                break;
            case 250:
                //bitsrate 250Hz
                switch (type) {
                    case 1: // ECG Sampling rate: 250.0 Hz, frequency: 30.0 Hz.
                        // Filter is order 2, implemented as second-order sections (biquads).
                        this.x1 = output - -0.98240579 * this.z1 - 0.34766539 * this.z2;
                        output = 0.09131490 * this.x1 + 0.18262980 * this.z1 + 0.09131490 * this.z2;
                        this.z2 = this.z1;
                        this.z1 = this.x1;
                        chData = output * this.yScale;
                        break;

                    case 2: // EOG Sampling rate: 250.0 Hz, frequency: 10.0 Hz.
                        // Filter is order 2, implemented as second-order sections (biquads).
                        this.x2 = output - -1.64745998 * this.z1 - 0.70089678 * this.z2;
                        output = 0.01335920 * this.x2 + 0.02671840 * this.z1 + 0.01335920 * this.z2;
                        this.z2 = this.z1;
                        this.z1 = this.x2;
                        chData = output * this.yScale;
                        break;

                    case 3: // EEG Sampling rate: 250.0 Hz, frequency: 45.0 Hz.
                        // Filter is order 2, implemented as second-order sections (biquads).
                        this.x3 = output - -0.51930341 * this.z1 - 0.21965398 * this.z2;
                        output = 0.17508764 * this.x3 + 0.35017529 * this.z1 + 0.17508764 * this.z2;
                        this.z2 = this.z1;
                        this.z1 = this.x3;
                        chData = output * this.yScale;
                        break;

                    case 4: // EMG Sampling rate: 250.0 Hz, frequency: 70.0 Hz.
                        // Filter is order 2, implemented as second-order sections (biquads).
                        this.x4 = output - 0.22115344 * this.z1 - 0.18023207 * this.z2;
                        output = 0.23976966 * this.x4 + -0.47953932 * this.z1 + 0.23976966 * this.z2;
                        this.z2 = this.z1;
                        this.z1 = this.x4;
                        chData = output * this.yScale;
                        break;

                    default:
                        break;
                }
                break;
            default:
                break;
        }
        return chData;
    }
}

export class Notch {
    // Properties to hold the state of the filter sections
    private z1_1: number;
    private z2_1: number;
    private z1_2: number;
    private z2_2: number;
    private x_1: number;
    private x_2: number;
    private currentSamplingRate: number;


    constructor() {
        // Initialize state variables for both filter sections
        this.z1_1 = 0;
        this.z2_1 = 0;
        this.z1_2 = 0;
        this.z2_2 = 0;
        this.x_1 = 0;
        this.x_2 = 0;
        this.currentSamplingRate = 0;

    }

    setbits(currentSamplingRate: number): void {
        this.currentSamplingRate = currentSamplingRate;
    }

    // Method to apply the filter
    process(input: number, type: number): number {
        if (!type) return input;
        let output = input;
        switch (this.currentSamplingRate) {
            case 500:   // 500Hz
                switch (type) {
                    case 1: // Notch Sampling rate: 500.0 Hz, frequency: [48.0, 52.0] Hz.
                        this.x_1 = output - (-1.56858163 * this.z1_1) - (0.96424138 * this.z2_1);
                        output = 0.96508099 * this.x_1 + -1.56202714 * this.z1_1 + 0.96508099 * this.z2_1;
                        this.z2_1 = this.z1_1;
                        this.z1_1 = this.x_1;
                        // Second filter section
                        this.x_2 = output - (-1.61100358 * this.z1_2) - (0.96592171 * this.z2_2);
                        output = 1.0 * this.x_2 + -1.61854514 * this.z1_2 + 1.0 * this.z2_2;
                        this.z2_2 = this.z1_2;
                        this.z1_2 = this.x_2;
                        break;
                    case 2: // Notch Sampling rate: 500.0 Hz, frequency: [58.0, 62.0] Hz.
                        this.x_1 = output - (-1.40810535 * this.z1_1) - (0.96443153 * this.z2_1);
                        output = 0.96508099 * this.x_1 + (-1.40747202 * this.z1_1) + (0.96508099 * this.z2_1);
                        this.z2_1 = this.z1_1;
                        this.z1_1 = this.x_1;
                        // Second filter section
                        this.x_2 = output - (-1.45687509 * this.z1_2) - (0.96573127 * this.z2_2);
                        output = 1.00000000 * this.x_2 + (-1.45839783 * this.z1_2) + (1.00000000 * this.z2_2);
                        this.z2_2 = this.z1_2;
                        this.z1_2 = this.x_2;
                        break;
                    default:
                        break;
                }
                break;

            case 1000: // 1000Hz
                switch (type) {
                    case 1: // Notch Sampling rate: 1000.0 Hz, frequency: [48.0, 52.0] Hz.
                        this.x_1 = output - (-1.87946376 * this.z1_1) - (0.98190767 * this.z2_1);
                        output = 0.98238544 * this.x_1 + (-1.86875569 * this.z1_1) + 0.98238544 * this.z2_1;
                        this.z2_1 = this.z1_1;
                        this.z1_1 = this.x_1;
                        // Second filter section
                        this.x_2 = output - (-1.89126003 * this.z1_2) - (0.98286346 * this.z2_2);
                        output = 1.00000000 * this.x_2 + (-1.90226323 * this.z1_2) + 1.00000000 * this.z2_2;
                        this.z2_2 = this.z1_2;
                        this.z1_2 = this.x_2;
                        break;
                    case 2: // Notch Sampling rate: 1000.0 Hz, frequency: [58.0, 62.0] Hz.
                        this.x_1 = output - (-1.83632723 * this.z1_1) - (0.98199344 * this.z2_1);
                        output = 0.98238544 * this.x_1 + (-1.82694201 * this.z1_1) + 0.98238544 * this.z2_1;
                        this.z2_1 = this.z1_1;
                        this.z1_1 = this.x_1;
                        // Second filter section
                        this.x_2 = output - (-1.85002606 * this.z1_2) - (0.98277762 * this.z2_2);
                        output = 1.00000000 * this.x_2 + (-1.85969981 * this.z1_2) + 1.00000000 * this.z2_2;
                        this.z2_2 = this.z1_2;
                        this.z1_2 = this.x_2;
                        break;
                    default:
                        break;
                }
                break;

            case 250: // 250Hz
                switch (type) {
                    case 1: // Notch Sampling rate: 250.0 Hz, frequency: [48.0, 52.0] Hz.
                        this.x_1 = output - (-0.53127491 * this.z1_1) - (0.93061518 * this.z2_1);
                        output = 0.93137886 * this.x_1 + (-0.57635175 * this.z1_1) + 0.93137886 * this.z2_1;
                        this.z2_1 = this.z1_1;
                        this.z1_1 = this.x_1;

                        // Second filter section
                        this.x_2 = output - (-0.66243374 * this.z1_2) - (0.93214913 * this.z2_2);
                        output = 1.00000000 * this.x_2 + (-0.61881558 * this.z1_2) + 1.00000000 * this.z2_2;
                        this.z2_2 = this.z1_2;
                        this.z1_2 = this.x_2;
                        break;

                    case 2: // Notch Sampling rate: 250.0 Hz, frequency: [58.0, 62.0] Hz.
                        this.x_1 = output - (-0.05269865 * this.z1_1) - (0.93123336 * this.z2_1);
                        output = 0.93137886 * this.x_1 + (-0.11711144 * this.z1_1) + 0.93137886 * this.z2_1;
                        this.z2_1 = this.z1_1;
                        this.z1_1 = this.x_1;

                        // Second filter section
                        this.x_2 = output - (-0.18985625 * this.z1_2) - (0.93153034 * this.z2_2);
                        output = 1.00000000 * this.x_2 + (-0.12573985 * this.z1_2) + 1.00000000 * this.z2_2;
                        this.z2_2 = this.z1_2;
                        this.z1_2 = this.x_2;
                        break;

                    default:
                        break;
                }
                break;

            default:
                break;
        }

        return output;
    }
}