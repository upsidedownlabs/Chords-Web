import React from "react";
import { frequencyResponse, type Section } from "@/lib/butterworth";

// Gain plot, 0 Hz to Nyquist, clamped to [-80, +5] dB. Dashed lines mark the
// cutoffs. `small` suits a narrow panel: fewer ticks, larger relative text.
type Props = {
    sos: Section[];
    rate: number;
    edges: number[];
    label: string;
    small?: boolean;
};

// Redraws only when the filter changes: callers pass new arrays on every render.
export const ResponseChart = React.memo(function ResponseChart({ sos, rate, edges, label, small = false }: Props) {
    // The small chart is scaled down to fit, so its font is larger in chart units.
    const [W, H, L, R, T, B, font] = small ? [300, 160, 36, 8, 10, 26, 15] : [640, 220, 44, 12, 10, 30, 11];
    const MIN = -80, MAX = 5;
    const nyquist = rate / 2;
    const x = (hz: number) => L + (hz / nyquist) * (W - L - R);
    const y = (db: number) => T + ((MAX - Math.min(MAX, Math.max(MIN, db))) / (MAX - MIN)) * (H - T - B);
    const points = frequencyResponse(sos, rate, small ? 240 : 400).map((p) => `${x(p.hz).toFixed(1)},${y(p.db).toFixed(1)}`).join(" ");
    const tickCount = small ? 4 : 6;
    const ticks = Array.from({ length: tickCount }, (_, i) => (nyquist * i) / (tickCount - 1));
    const levels = small ? [0, -40, -80] : [0, -20, -40, -60, -80];
    const fmt = (hz: number) => (hz >= 100 ? hz.toFixed(0) : +hz.toFixed(1)).toString();

    return (
        <svg viewBox={`0 0 ${W} ${H}`} className="h-full max-h-full w-full text-muted-foreground" role="img" aria-label={label}>
            {levels.map((db) => (
                <g key={db}>
                    <line x1={L} x2={W - R} y1={y(db)} y2={y(db)} stroke="hsl(var(--control-border))" strokeOpacity={db === 0 ? 1 : 0.4} />
                    <text x={L - 6} y={y(db) + 4} textAnchor="end" fontSize={font} fill="currentColor">{db}</text>
                </g>
            ))}
            {ticks.map((hz, i) => (
                <text key={i} x={x(hz)} y={H - (small ? 6 : 10)} fontSize={font} fill="currentColor"
                    textAnchor={small && i === 0 ? "start" : small && i === ticks.length - 1 ? "end" : "middle"}>
                    {fmt(hz)}{small && i === ticks.length - 1 ? " Hz" : ""}
                </text>
            ))}
            {!small && <text x={W - R} y={H - 10} textAnchor="end" fontSize={font} fill="currentColor" dy="-14">Hz</text>}
            <text x={L - 6} y={T - 1} textAnchor="end" fontSize={font} fill="currentColor" dy="-1">{small ? "" : "dB"}</text>
            {edges.map((hz, i) => (
                <line key={i} x1={x(hz)} x2={x(hz)} y1={T} y2={H - B} stroke="hsl(var(--control-border))" strokeDasharray="4 4" />
            ))}
            <polyline points={points} fill="none" stroke="hsl(var(--primary))" strokeWidth={2} strokeLinejoin="round" />
        </svg>
    );
}, (a, b) =>
    a.rate === b.rate && a.label === b.label && a.small === b.small &&
    a.edges.join() === b.edges.join() && JSON.stringify(a.sos) === JSON.stringify(b.sos));
