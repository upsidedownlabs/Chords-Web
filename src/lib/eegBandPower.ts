export type FrequencyRange = readonly [number, number];

export const EEG_BAND_RANGES = {
  delta: [0.5, 4],
  theta: [4, 8],
  alpha: [8, 13],
  beta: [13, 30],
  gamma: [30, 45],
} as const satisfies Record<string, FrequencyRange>;

export interface RelativeBandPowers {
  delta: number;
  theta: number;
  alpha: number;
  beta: number;
  gamma: number;
}

export const ZERO_BAND_POWERS: RelativeBandPowers = {
  delta: 0,
  theta: 0,
  alpha: 0,
  beta: 0,
  gamma: 0,
};

/**
 * Calculates raw power within a half-open frequency range [startHz, endHz)
 * from a one-sided FFT magnitude array, excluding the DC bin.
 */
export function calculateBandPower(
  fftMagnitudes: readonly number[],
  freqRange: FrequencyRange,
  samplingRate: number
): number {
  if (fftMagnitudes.length === 0 || samplingRate <= 0) {
    return 0;
  }

  const [startHz, endHz] = freqRange;
  // computeMagnitudes() returns fftSize / 2 values
  const fftSize = fftMagnitudes.length * 2;
  const freqResolution = samplingRate / fftSize;

  // Treat ranges as half-open: [startHz, endHz), excluding the DC bin (index 0)
  const startIndex = Math.max(1, Math.ceil(startHz / freqResolution));
  const endIndex = Math.min(
    Math.ceil(endHz / freqResolution) - 1,
    fftMagnitudes.length - 1
  );

  let power = 0;
  for (let i = startIndex; i <= endIndex; i++) {
    power += fftMagnitudes[i] * fftMagnitudes[i];
  }
  return power;
}

/**
 * Calculates normalized (0–100%) relative band powers across all standard EEG bands.
 */
export function calculateRelativeBandPowers(
  fftMagnitudes: readonly number[],
  samplingRate: number
): RelativeBandPowers {
  const deltaPower = calculateBandPower(fftMagnitudes, EEG_BAND_RANGES.delta, samplingRate);
  const thetaPower = calculateBandPower(fftMagnitudes, EEG_BAND_RANGES.theta, samplingRate);
  const alphaPower = calculateBandPower(fftMagnitudes, EEG_BAND_RANGES.alpha, samplingRate);
  const betaPower = calculateBandPower(fftMagnitudes, EEG_BAND_RANGES.beta, samplingRate);
  const gammaPower = calculateBandPower(fftMagnitudes, EEG_BAND_RANGES.gamma, samplingRate);

  const total = deltaPower + thetaPower + alphaPower + betaPower + gammaPower;
  if (!Number.isFinite(total) || total <= 0) {
    return { ...ZERO_BAND_POWERS };
  }

  return {
    delta: (deltaPower / total) * 100,
    theta: (thetaPower / total) * 100,
    alpha: (alphaPower / total) * 100,
    beta: (betaPower / total) * 100,
    gamma: (gammaPower / total) * 100,
  };
}