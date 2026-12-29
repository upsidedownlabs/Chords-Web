"use client";

import React, { useId, useState } from "react";
import { FILTER_TYPES, FILTER_TYPE_LABEL, MAX_ORDER, isBand, type FilterSpec, type FilterType } from "@/lib/butterworth";
import { Input } from "./ui/input";
import { Label } from "./ui/label";
import { cn } from "@/lib/utils";

type Props = {
    spec: FilterSpec;
    onChange: (spec: FilterSpec) => void;
    /** Tighter spacing for the Filter popover. */
    compact?: boolean;
    disabled?: boolean;
    /** Leave out the type menu when the caller picks the type itself (tabs). */
    hideType?: boolean;
};

// Holds the typed text so "0." or an empty field survives while editing.
// Remount it (change its key) to show a design that changed elsewhere.
export default function CustomFilterForm({ spec, onChange, compact, disabled, hideType }: Props) {
    const id = useId();
    const [order, setOrder] = useState(String(spec.order));
    const [freq, setFreq] = useState(String(spec.freq));
    const [width, setWidth] = useState(String(spec.width));
    const band = isBand(spec.type);
    const field = compact ? "h-8 text-sm" : "h-9";
    const update = (patch: Partial<FilterSpec>) => onChange({ ...spec, ...patch });

    return (
        <fieldset disabled={disabled} className={cn("grid grid-cols-2", compact ? "gap-2" : "gap-3")}>
            <div className={cn("col-span-2 space-y-1", hideType && "hidden")}>
                <Label htmlFor={`${id}-type`} className="text-xs text-muted-foreground">Filter type</Label>
                <select
                    id={`${id}-type`}
                    value={spec.type}
                    onChange={(e) => update({ type: e.target.value as FilterType })}
                    className={cn("w-full rounded-md border border-input bg-background px-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring", field)}
                >
                    {FILTER_TYPES.map((type) => <option key={type} value={type}>{FILTER_TYPE_LABEL[type]}</option>)}
                </select>
            </div>
            <div className={cn("space-y-1", !band && "col-span-2")}>
                <Label htmlFor={`${id}-freq`} className="text-xs text-muted-foreground">
                    {band ? "Centre (Hz)" : "Cutoff (Hz)"}
                </Label>
                <Input
                    id={`${id}-freq`} type="number" inputMode="decimal" min={0} step="any" value={freq}
                    onChange={(e) => { setFreq(e.target.value); update({ freq: parseFloat(e.target.value) }); }}
                    className={field}
                />
            </div>
            {band && (
                <div className="space-y-1">
                    <Label htmlFor={`${id}-width`} className="text-xs text-muted-foreground">Bandwidth (Hz)</Label>
                    <Input
                        id={`${id}-width`} type="number" inputMode="decimal" min={0} step="any" value={width}
                        onChange={(e) => { setWidth(e.target.value); update({ width: parseFloat(e.target.value) }); }}
                        className={field}
                    />
                </div>
            )}
            <div className="col-span-2 space-y-1">
                <Label htmlFor={`${id}-order`} className="text-xs text-muted-foreground">Order (1–{MAX_ORDER})</Label>
                <Input
                    id={`${id}-order`} type="number" inputMode="numeric" min={1} max={MAX_ORDER} step={1} value={order}
                    onChange={(e) => { setOrder(e.target.value); update({ order: Number(e.target.value === "" ? NaN : e.target.value) }); }}
                    className={field}
                />
            </div>
        </fieldset>
    );
}
