// Keep one processor per signal. A render or zoom change must not erase the
// input ring, fractional hop phase, or the moving average of spectra.
export class Spectrum {
    readonly size: number;
    private readonly processor: FFT;
    private readonly samples: Float64Array;
    private readonly sums: Float64Array;
    private readonly history: Float32Array[] = [];
    private readonly frames: number;
    private cursor = 0;
    private filled = 0;
    private phase = 0;

    static sizeFor(rate: number) {
        // Two seconds rounded up to radix-2, bounded for high-rate devices.
        return 2 ** Math.min(16, Math.max(2, Math.ceil(Math.log2(rate * 2))));
    }

    constructor(private readonly rate: number) {
        this.size = Spectrum.sizeFor(rate);
        this.processor = new FFT(this.size);
        this.samples = new Float64Array(this.size);
        this.sums = new Float64Array(this.size / 2);
        this.frames = Math.max(1, Math.round(Math.min(rate, 10) * 2));
    }

    reset() {
        // The next window overwrites every sample before computing a frame.
        this.cursor = this.filled = this.phase = 0;
        this.history.length = 0;
        this.sums.fill(0);
    }

    push(value: number): number[] | null {
        this.samples[this.cursor] = value;
        this.cursor = (this.cursor + 1) % this.size;
        if (this.filled < this.size) {
            if (++this.filled < this.size) return null;
        } else {
            // Ten updates/sec, at most one per sample. Keep the remainder
            // rather than testing divisibility by a fractional sample count.
            this.phase += Math.min(10, this.rate);
            if (this.phase < this.rate) return null;
            this.phase -= this.rate;
        }

        const mean = this.samples.reduce((sum, x) => sum + x, 0) / this.size;
        const input = new Float32Array(this.size);
        for (let i = 0; i < this.size; i++) input[i] = this.samples[(this.cursor + i) % this.size] - mean;
        const bins = this.processor.computeMagnitudes(input);
        const oldest = this.history.length === this.frames ? this.history.shift() : undefined;
        this.history.push(bins);
        return Array.from(bins, (bin, i) => {
            this.sums[i] += bin - (oldest?.[i] ?? 0);
            return this.sums[i] / this.history.length;
        });
    }
}

class FFT {
    private size: number;
    private cosTable: Float32Array;
    private sinTable: Float32Array;

    constructor(size: number) {
        this.size = size;
        this.cosTable = new Float32Array(size / 2);
        this.sinTable = new Float32Array(size / 2);
        for (let i = 0; i < size / 2; i++) {
            this.cosTable[i] = Math.cos(-2 * Math.PI * i / size);
            this.sinTable[i] = Math.sin(-2 * Math.PI * i / size);
        }
    }

    computeMagnitudes(input: Float32Array): Float32Array {
        const real = new Float32Array(this.size);
        const imag = new Float32Array(this.size);
        for (let i = 0; i < input.length && i < this.size; i++) {
            real[i] = input[i];
        }
        this.fft(real, imag);
        const mags = new Float32Array(this.size / 2);
        for (let i = 0; i < this.size / 2; i++) {
            mags[i] = Math.sqrt(real[i] * real[i] + imag[i] * imag[i]) / (this.size / 2);
        }
        return mags;
    }

    private fft(real: Float32Array, imag: Float32Array): void {
        const n = this.size;
        let j = 0;
        for (let i = 0; i < n - 1; i++) {
            if (i < j) {
                [real[i], real[j]] = [real[j], real[i]];
                [imag[i], imag[j]] = [imag[j], imag[i]];
            }
            let k = n / 2;
            while (k <= j) { j -= k; k /= 2; }
            j += k;
        }
        for (let l = 2; l <= n; l *= 2) {
            const le2 = l / 2;
            for (let k = 0; k < le2; k++) {
                const kth = k * (n / l);
                const c = this.cosTable[kth], s = this.sinTable[kth];
                for (let i = k; i < n; i += l) {
                    const i2 = i + le2;
                    const tr = c * real[i2] - s * imag[i2];
                    const ti = c * imag[i2] + s * real[i2];
                    real[i2] = real[i] - tr;
                    imag[i2] = imag[i] - ti;
                    real[i] += tr;
                    imag[i] += ti;
                }
            }
        }
    }
}
