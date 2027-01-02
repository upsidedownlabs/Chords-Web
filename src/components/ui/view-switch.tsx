"use client";

import React, { useLayoutEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";

/**
 * Shows one of several views. Switching cross-fades them and animates the
 * size from the old view's to the new one's, so the box always fits the view
 * that is showing.
 */
export function ViewSwitch({ active, views, className }: {
    active: number;
    views: React.ReactNode[];
    className?: string;
}) {
    const refs = useRef<(HTMLDivElement | null)[]>([]);
    const [size, setSize] = useState<{ width: number; height: number } | null>(null);

    useLayoutEffect(() => {
        const view = refs.current[active];
        if (!view) return;
        // Follow the shown view as its content changes too (rows mounting, a field appearing).
        // A hidden view measures 0 x 0; keep the last size until it shows again.
        // Exact (fractional) border-box size, rounded up: offsetWidth rounds to whole
        // pixels and could clip the view's last fraction of a pixel, hiding a right
        // or bottom border. The observer reports it on observe too, and transforms
        // (the popover's open zoom) don't affect it.
        const observer = new ResizeObserver(([entry]) => {
            const box = entry.borderBoxSize?.[0];
            const width = box ? box.inlineSize : view.offsetWidth;
            const height = box ? box.blockSize : view.offsetHeight;
            if (width || height) setSize({ width: Math.ceil(width), height: Math.ceil(height) });
        });
        observer.observe(view);
        return () => observer.disconnect();
    }, [active]);

    return (
        <div
            className={cn("relative overflow-hidden transition-[width,height] duration-200 ease-out", className)}
            style={size ?? undefined}
        >
            {views.map((view, i) => (
                <div
                    key={i}
                    ref={(element) => { refs.current[i] = element; }}
                    inert={i !== active}
                    className={cn(
                        // Intrinsic size, so measuring isn't limited by the box mid-animation.
                        "w-max transition-[opacity,transform,visibility] duration-200 ease-out",
                        i === active
                            ? "relative visible translate-x-0 opacity-100"
                            : cn("absolute left-0 top-0 invisible opacity-0", i < active ? "-translate-x-2" : "translate-x-2"),
                    )}
                >
                    {view}
                </div>
            ))}
        </div>
    );
}
