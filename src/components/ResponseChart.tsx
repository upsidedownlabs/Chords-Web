import React, { useId } from "react";
import { frequencyResponse, type Section } from "@/lib/butterworth";

// Gain plot: the filters' gain in dB (0 dB = passed unchanged, -40 dB = 1/100 of
// the amplitude, -80 dB = 1/10 000) from 0 Hz to Nyquist, clamped to [-80, +5] dB.
// The curve has a soft fill below it; dashed lines mark the cutoffs. The axis
// titles are "Hz" centred below the plot and "dB" written up the left side.
// `small` suits a narrow panel: fewer labels, and the chart spans the full width
// (the dB title at the left edge, the plot ending at the right) to line up with
// the controls above it. `color` draws the curve, fill and cutoffs (default: the
// theme's primary colour).
type Props = {
    sos: Section[];
    rate: number;
    edges: number[];
    label: string;
    small?: boolean;
    color?: string;
};

// Round frequency ticks (0, 50, 100 …), at most `count` steps to Nyquist, then
// Nyquist itself at the right end. A round tick too close to Nyquist is left out
// so their labels don't collide.
function frequencyTicks(nyquist: number, count: number): number[] {
    const steps = [0.5, 1, 2, 5, 10, 20, 25, 50, 100, 200, 250, 500, 1000, 2000, 2500, 5000];
    const step = steps.find((s) => nyquist / s <= count) ?? nyquist;
    const ticks: number[] = [];
    for (let hz = 0; hz < nyquist - step * 0.4; hz += step) ticks.push(hz);
    return [...ticks, nyquist];
}

// Redraws only when the filter changes: callers pass new arrays on every render.
export const ResponseChart = React.memo(function ResponseChart({ sos, rate, edges, label, small = false, color }: Props) {
    const fillId = `response-fill-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`; // safe inside url(#…)
    // The small chart is scaled down to fit, so its font is larger in chart units.
    const [W, H, L, R, T, B, font] = small ? [300, 164, 42, 2, 8, 36, 12] : [640, 240, 54, 12, 10, 42, 11];
    const MIN = -80, MAX = 5;
    const nyquist = rate / 2;
    const stroke = color ?? "hsl(var(--primary))";
    const x = (hz: number) => L + (hz / nyquist) * (W - L - R);
    const y = (db: number) => T + ((MAX - Math.min(MAX, Math.max(MIN, db))) / (MAX - MIN)) * (H - T - B);
    const points = frequencyResponse(sos, rate, small ? 240 : 400).map((p) => `${x(p.hz).toFixed(1)},${y(p.db).toFixed(1)}`).join(" ");
    // The fill closes the curve along the -80 dB floor.
    const area = `${x(0).toFixed(1)},${y(MIN)} ${points} ${x(nyquist).toFixed(1)},${y(MIN)}`;
    const ticks = frequencyTicks(nyquist, small ? 3 : 5);
    const grid = [0, -20, -40, -60, -80];
    const labelled = small ? [0, -40, -80] : grid;
    const fmt = (hz: number) => (hz >= 100 ? hz.toFixed(0) : +hz.toFixed(1)).toString();
    const baseline = font * 0.35; // centres a label on its line

    return (
        <svg viewBox={`0 0 ${W} ${H}`} className="h-full max-h-full w-full text-muted-foreground [font-variant-numeric:tabular-nums]" role="img" aria-label={label}>
            <defs>
                <linearGradient id={fillId} x1="0" x2="0" y1="0" y2="1">
                    <stop offset="0%" stopColor={stroke} stopOpacity={0.22} />
                    <stop offset="100%" stopColor={stroke} stopOpacity={0} />
                </linearGradient>
            </defs>
            {grid.map((db) => (
                <line key={db} x1={L} x2={W - R} y1={y(db)} y2={y(db)}
                    stroke="hsl(var(--control-border))" strokeOpacity={db === 0 || db === MIN ? 0.9 : 0.35} />
            ))}
            {labelled.map((db) => (
                <text key={db} x={L - 6} y={y(db) + baseline} textAnchor="end" fontSize={font} fill="currentColor">{db}</text>
            ))}
            {ticks.map((hz, i) => (
                <text key={i} x={x(hz)} y={y(MIN) + font + 4} fontSize={font} fill="currentColor"
                    textAnchor={i === 0 ? "start" : i === ticks.length - 1 ? "end" : "middle"}>
                    {fmt(hz)}
                </text>
            ))}
            {/* Axis titles: Hz centred under the plot, dB up the left side. */}
            <text x={(x(0) + x(nyquist)) / 2} y={H - 3} textAnchor="middle" fontSize={font} fill="currentColor" fontWeight={500}>Hz</text>
            <text transform={`translate(${font * 0.85} ${(y(MAX) + y(MIN)) / 2}) rotate(-90)`} textAnchor="middle" fontSize={font} fill="currentColor" fontWeight={500}>dB</text>
            {edges.map((hz, i) => (
                <line key={i} x1={x(hz)} x2={x(hz)} y1={T} y2={y(MIN)} stroke={stroke} strokeOpacity={0.45} strokeDasharray="3 3" />
            ))}
            <polygon points={area} fill={`url(#${fillId})`} />
            <polyline points={points} fill="none" stroke={stroke} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
        </svg>
    );
}, (a, b) =>
    a.rate === b.rate && a.label === b.label && a.small === b.small && a.color === b.color &&
    a.edges.join() === b.edges.join() && JSON.stringify(a.sos) === JSON.stringify(b.sos));
