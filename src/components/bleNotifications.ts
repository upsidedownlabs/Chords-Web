interface Characteristic extends EventTarget {
    startNotifications(): Promise<unknown>;
    stopNotifications(): Promise<unknown>;
}

const change = 'characteristicvaluechanged';

export class BleNotifications {
    private readonly listeners = new Map<Characteristic, EventListener>();
    private closed = false;
    private closing?: Promise<void>;

    constructor(private readonly server: { connected: boolean; disconnect(): void }) {}

    async subscribeIMU(lookup: () => Promise<Characteristic>, handler: EventListener) {
        let imu: Characteristic;
        try {
            imu = await lookup();
        } catch (error) {
            // Only discovery can establish that this device has no IMU.
            if (error instanceof DOMException && error.name === 'NotFoundError') return null;
            throw error;
        }
        await this.subscribe(imu, handler);
        return imu;
    }

    async subscribe(char: Characteristic, handler: EventListener) {
        if (this.closed) throw new Error('BLE connection closed');
        this.listeners.set(char, handler);
        await char.startNotifications();
        if (this.closed) throw new Error('BLE connection closed');
        char.addEventListener(change, handler);
    }

    close(): Promise<void> {
        this.closed = true;
        return this.closing ??= this.teardown();
    }

    private async teardown() {
        // Detach synchronously, even when the device has already dropped.
        for (const [char, handler] of this.listeners) char.removeEventListener(change, handler);
        // GATT operations must run serially. One failure must not skip the rest.
        for (const char of this.listeners.keys()) {
            if (!this.server.connected) break;
            let timer: ReturnType<typeof setTimeout> | undefined;
            try {
                // A stuck START write can block the whole GATT queue. Do not
                // hold the connection lock indefinitely when leaving the page.
                const stopped = await Promise.race([
                    char.stopNotifications().then(() => true),
                    new Promise<boolean>(resolve => { timer = setTimeout(() => resolve(false), 750); }),
                ]);
                if (!stopped) break;
            } catch {
                // Disconnect below also shuts down any remaining subscriptions.
            } finally { clearTimeout(timer); }
        }
        this.listeners.clear();
        if (this.server.connected) this.server.disconnect();
    }
}
