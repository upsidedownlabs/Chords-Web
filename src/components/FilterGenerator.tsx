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
import { ResponseChart } from "./ResponseChart";
import {
    cutoffs, describe, designProblem, designSOS, functionName, generateJavaScript, stabilityProblem,
    type FilterSpec,
} from "@/lib/butterworth";
import { loadCustomSpec, loadGeneratorRate, saveCustomSpec, saveGeneratorRate } from "@/lib/customFilterStore";
import { toast } from "@/lib/toast";

const card = "stream-surface text-card-foreground"; // same panels as the visualizer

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

    const sos = useMemo(() => designSOS(spec, rate), [spec, rate]);
    // JavaScript runs in 64-bit float, the same as the live filter and the chart,
    // so a valid, stable design exports as is.
    const problem = designProblem(spec, rate) ?? (sos && stabilityProblem(sos));
    const fn = functionName(name, spec.type);
    const code = sos && !problem ? generateJavaScript(spec, rate, sos, name) : "";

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
        const url = URL.createObjectURL(new Blob([code], { type: "text/javascript" }));
        const a = document.createElement("a");
        a.href = url;
        a.download = `${fn}.js`;
        a.click();
        URL.revokeObjectURL(url);
    };

    return (
        // Like the visualizer: one screen tall (dvh) from tablets up, with the
        // workspace inset (12px, 8px on phones). Phones stack and scroll.
        <div className="stream-workspace flex min-h-dvh flex-col bg-g md:h-dvh md:overflow-hidden">
            <div className="bg-highlight">
                <Navbar />
            </div>
            <main className="flex w-full flex-1 flex-col gap-[var(--stream-gap)] p-[var(--stream-gap)] md:min-h-0">
                <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                    <h1 className="text-xl font-semibold tracking-tight">Filter generator</h1>
                    <p className="text-sm text-muted-foreground">
                        Butterworth IIR filters as ready-to-use JavaScript. Coefficients match
                        {" "}<code className="text-xs">scipy.signal.butter(..., output=&apos;sos&apos;)</code>.
                    </p>
                </div>

                {/* Tablet/laptop: design on the left, response above code. Wide: three columns. */}
                <div className="grid flex-1 gap-[var(--stream-gap)] md:min-h-0 md:grid-cols-[minmax(220px,260px)_minmax(0,1fr)] md:grid-rows-[minmax(0,1fr)_minmax(0,1fr)] xl:grid-cols-[260px_minmax(0,1fr)_minmax(0,1fr)] xl:grid-rows-[minmax(0,1fr)]">
                    <section className={`${card} thin-scrollbar space-y-3 self-start p-4 md:row-span-2 md:max-h-full md:overflow-y-auto xl:row-span-1`} aria-label="Filter design">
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
                            then switch on <strong>Custom</strong> in the Filter menu and set each channel&apos;s filters there.
                            They are separate from this design and use the device&apos;s own sampling rate.
                        </p>
                    </section>

                    <div className="flex min-h-[260px] min-w-0 flex-col md:min-h-0">
                        <section className={`${card} flex flex-col p-4 md:min-h-0 md:flex-1 max-md:flex-1`} aria-label="Frequency response">
                            <h2 className="mb-2 text-sm font-medium">Frequency response</h2>
                            <div className="flex min-h-0 flex-1 items-center justify-center">
                                {sos ? <ResponseChart sos={sos} rate={rate} edges={([] as number[]).concat(cutoffs(spec))}
                                    label={`Gain of the ${describe(spec)} filter from 0 to ${rate / 2} Hz`} /> :
                                    <p className="py-10 text-center text-sm text-muted-foreground">Fix the design to see its response.</p>}
                            </div>
                        </section>

                    </div>

                    <section className={`${card} flex min-h-[260px] min-w-0 flex-col overflow-hidden md:min-h-0`} aria-label="JavaScript code">
                        <div className="flex items-center justify-between gap-2 border-b px-4 py-2">
                            <span className="truncate font-mono text-xs text-muted-foreground">
                                {fn}.js{sos && ` · ${sos.length} section${sos.length === 1 ? "" : "s"}`}
                            </span>
                            <div className="flex gap-2">
                                <Tip label="Copy the code">
                                    <Button size="sm" variant="outline" className="h-8" disabled={!code} onClick={copy}>
                                        {copied ? <Check size={15} /> : <Copy size={15} />}<span className="ml-1.5">{copied ? "Copied" : "Copy"}</span>
                                    </Button>
                                </Tip>
                                <Tip label={`Download ${fn}.js`}>
                                    <Button size="sm" className="h-8" disabled={!code} onClick={download}>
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
