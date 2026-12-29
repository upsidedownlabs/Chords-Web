"use client";

import React, { use, useMemo, useState } from "react";
import { browser } from "react-dom";
import Link from "next/link";
import { Check, Copy, Download } from "lucide-react";
import Navbar from "./Navbar";
import CustomFilterForm from "./CustomFilterForm";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Label } from "./ui/label";
import { Tip } from "./ui/tip";
import {
    cutoffs, describe, designProblem, designSOS, frequencyResponse, functionName, generateArduino,
    type FilterSpec, type Section,
} from "@/lib/butterworth";
import { loadCustomSpec, loadGeneratorRate, saveCustomSpec, saveGeneratorRate } from "@/lib/customFilterStore";
import { toast } from "@/lib/toast";

const card = "rounded-xl border bg-card text-card-foreground";

// Gain plot, 0 Hz to Nyquist, clamped to [-80, +5] dB.
function ResponseChart({ sos, rate, spec }: { sos: Section[]; rate: number; spec: FilterSpec }) {
    const W = 640, H = 220, L = 44, R = 12, T = 10, B = 30;
    const MIN = -80, MAX = 5;
    const nyquist = rate / 2;
    const x = (hz: number) => L + (hz / nyquist) * (W - L - R);
    const y = (db: number) => T + ((MAX - Math.min(MAX, Math.max(MIN, db))) / (MAX - MIN)) * (H - T - B);
    const points = frequencyResponse(sos, rate, 400).map((p) => `${x(p.hz).toFixed(1)},${y(p.db).toFixed(1)}`).join(" ");
    const edges = ([] as number[]).concat(cutoffs(spec));
    const ticks = Array.from({ length: 6 }, (_, i) => (nyquist * i) / 5);
    const fmt = (hz: number) => (hz >= 100 ? hz.toFixed(0) : +hz.toFixed(1)).toString();

    return (
        <svg viewBox={`0 0 ${W} ${H}`} className="h-full max-h-full w-full text-muted-foreground" role="img"
            aria-label={`Gain of the ${describe(spec)} filter from 0 to ${nyquist} Hz`}>
            {[0, -20, -40, -60, -80].map((db) => (
                <g key={db}>
                    <line x1={L} x2={W - R} y1={y(db)} y2={y(db)} stroke="currentColor" strokeOpacity={db === 0 ? 0.45 : 0.15} />
                    <text x={L - 6} y={y(db) + 4} textAnchor="end" fontSize="11" fill="currentColor">{db}</text>
                </g>
            ))}
            {ticks.map((hz) => (
                <text key={hz} x={x(hz)} y={H - 10} textAnchor="middle" fontSize="11" fill="currentColor">{fmt(hz)}</text>
            ))}
            <text x={W - R} y={H - 10} textAnchor="end" fontSize="11" fill="currentColor" dy="-14">Hz</text>
            <text x={L - 6} y={T - 1} textAnchor="end" fontSize="11" fill="currentColor" dy="-1">dB</text>
            {edges.map((hz) => (
                <line key={hz} x1={x(hz)} x2={x(hz)} y1={T} y2={H - B} stroke="currentColor" strokeDasharray="4 4" strokeOpacity={0.5} />
            ))}
            <polyline points={points} fill="none" stroke="hsl(var(--primary))" strokeWidth={2} strokeLinejoin="round" />
        </svg>
    );
}

export default function FilterGenerator() {
    use(browser("The filter design is stored in localStorage."));
    const [spec, setSpecState] = useState<FilterSpec>(loadCustomSpec);
    const [rateText, setRateText] = useState(() => String(loadGeneratorRate()));
    const [name, setName] = useState("");
    const [copied, setCopied] = useState(false);
    const rate = parseFloat(rateText);

    const setSpec = (next: FilterSpec) => {
        setSpecState(next);
        saveCustomSpec(next);
    };

    const problem = designProblem(spec, rate);
    const sos = useMemo(() => designSOS(spec, rate), [spec, rate]);
    const fn = functionName(name, spec.type);
    const code = sos ? generateArduino(spec, rate, sos, name) : "";

    const copy = async () => {
        try {
            await navigator.clipboard.writeText(code);
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
        } catch {
            toast.error("Could not copy. Select the code and copy it instead.");
        }
    };

    const download = () => {
        const url = URL.createObjectURL(new Blob([code], { type: "text/plain" }));
        const a = document.createElement("a");
        a.href = url;
        a.download = `${fn}.ino`;
        a.click();
        URL.revokeObjectURL(url);
    };

    return (
        // Large screens: exactly one screen tall, nothing scrolls the page.
        <div className="flex min-h-screen flex-col lg:h-screen lg:overflow-hidden">
            <Navbar />
            <main className="flex w-full flex-1 flex-col gap-3 p-3 md:p-4 lg:min-h-0">
                <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                    <h1 className="text-xl font-semibold tracking-tight">Filter generator</h1>
                    <p className="text-sm text-muted-foreground">
                        Butterworth IIR filters with Arduino code. Coefficients match
                        {" "}<code className="text-xs">scipy.signal.butter(..., output=&apos;sos&apos;)</code>, as in filter_gen.py.
                        This design is also the <strong>Custom</strong> filter in the visualizer&apos;s Filter menu.
                    </p>
                </div>

                <div className="grid flex-1 gap-3 lg:min-h-0 lg:grid-cols-[260px_minmax(0,1fr)_minmax(0,1fr)]">
                    <section className={`${card} space-y-3 self-start p-4`} aria-label="Filter design">
                        <div className="space-y-1">
                            <Label htmlFor="fg-rate" className="text-xs text-muted-foreground">Sampling rate (Hz)</Label>
                            <Input
                                id="fg-rate" type="number" inputMode="decimal" min={0} step="any" value={rateText} className="h-9"
                                onChange={(e) => { setRateText(e.target.value); saveGeneratorRate(parseFloat(e.target.value)); }}
                            />
                        </div>
                        <CustomFilterForm spec={spec} onChange={setSpec} />
                        <div className="space-y-1">
                            <Label htmlFor="fg-name" className="text-xs text-muted-foreground">Function name (optional)</Label>
                            <Input id="fg-name" value={name} placeholder={spec.type} maxLength={40} className="h-9 font-mono"
                                onChange={(e) => setName(e.target.value)} />
                        </div>
                        {problem && <p role="alert" className="text-sm text-destructive">{problem}</p>}
                        <p className="border-t pt-3 text-xs text-muted-foreground">
                            To filter a live signal, open the <Link href="/stream" className="text-primary underline underline-offset-2">visualizer</Link>,
                            then choose <strong>Custom</strong> in the Filter menu. It uses the device&apos;s own sampling rate.
                        </p>
                    </section>

                    <div className="flex min-w-0 flex-col gap-3 lg:min-h-0">
                        <section className={`${card} flex flex-col p-4 lg:min-h-0 lg:flex-1`} aria-label="Frequency response">
                            <h2 className="mb-2 text-sm font-medium">Frequency response</h2>
                            <div className="flex min-h-0 flex-1 items-center justify-center">
                                {sos ? <ResponseChart sos={sos} rate={rate} spec={spec} /> :
                                    <p className="py-10 text-center text-sm text-muted-foreground">Fix the design to see its response.</p>}
                            </div>
                        </section>

                    </div>

                    <section className={`${card} flex min-w-0 flex-col overflow-hidden lg:min-h-0`} aria-label="Arduino code">
                        <div className="flex items-center justify-between gap-2 border-b px-4 py-2">
                            <span className="truncate font-mono text-xs text-muted-foreground">
                                {fn}.ino{sos && ` · ${sos.length} section${sos.length === 1 ? "" : "s"}`}
                            </span>
                            <div className="flex gap-2">
                                <Tip label="Copy the code">
                                    <Button size="sm" variant="outline" className="h-8" disabled={!sos} onClick={copy}>
                                        {copied ? <Check size={15} /> : <Copy size={15} />}<span className="ml-1.5">{copied ? "Copied" : "Copy"}</span>
                                    </Button>
                                </Tip>
                                <Tip label={`Download ${fn}.ino`}>
                                    <Button size="sm" className="h-8" disabled={!sos} onClick={download}>
                                        <Download size={15} /><span className="ml-1.5">Download</span>
                                    </Button>
                                </Tip>
                            </div>
                        </div>
                        {/* Wraps long lines; scrolls only for very high orders that can't fit. */}
                        <pre className="min-h-0 flex-1 overflow-auto whitespace-pre-wrap break-all p-4 font-mono text-xs leading-relaxed">
                            {code || "// Fix the design to generate code"}
                        </pre>
                    </section>
                </div>
            </main>
        </div>
    );
}
