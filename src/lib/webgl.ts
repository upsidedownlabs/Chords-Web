import { WebglPlot } from "webgl-plot";
import { toast } from "@/lib/toast";

// The plots draw with WebGL. With the browser's hardware (graphics) acceleration
// off, or the GPU blocked, the browser gives no WebGL context, and webgl-plot
// doesn't check: its constructor throws ("Cannot read properties of null").
// Build plots through this instead: it returns null when WebGL is unavailable
// and says why once per page load, so callers can skip drawing.

let warned = false;

export const NO_WEBGL_MESSAGE =
    "The plot can't be drawn because WebGL is unavailable. Turn on hardware (graphics) acceleration in your browser settings, then reload the page.";

let available: boolean | undefined;

// Whether this browser can draw the plots, tested once on a throwaway canvas.
// Connecting is refused without it: data would stream with nothing to show.
export function webglAvailable(): boolean {
    if (available === undefined) {
        const gl = document.createElement("canvas").getContext("webgl");
        available = gl !== null;
        gl?.getExtension("WEBGL_lose_context")?.loseContext(); // free it right away
    }
    return available;
}

// Call before connecting: false (with the toast) when the plots can't be drawn.
export function canPlot(): boolean {
    if (webglAvailable()) return true;
    toast.error(NO_WEBGL_MESSAGE.replace("The plot can't be drawn", "Can't connect"));
    return false;
}

export function createWebglPlot(canvas: HTMLCanvasElement): WebglPlot | null {
    try {
        return new WebglPlot(canvas);
    } catch (error) {
        console.warn("WebGL plot unavailable:", error);
        if (!warned) {
            warned = true;
            toast.error(NO_WEBGL_MESSAGE);
        }
        return null;
    }
}
