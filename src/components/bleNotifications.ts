export interface StreamCharacteristic extends Characteristic {
    readValue(): Promise<DataView>;
    writeValue(data: Uint8Array): Promise<void>;
}
export interface StreamService {
    getCharacteristic(uuid: string): Promise<StreamCharacteristic>;
}
interface Characteristic extends EventTarget {
    startNotifications(): Promise<unknown>;
    stopNotifications(): Promise<unknown>;
}

const change = 'characteristicvaluechanged';
// The browser can return the same GATT object on a later picker attempt.
const owners = new WeakMap<object, BleNotifications>();

export class BleNotifications {
    private readonly listeners = new Map<Characteristic, EventListener>();
    private closed = false;
    private closing?: Promise<void>;

    private readonly cancelled = new AbortController();
    private removeDisconnectListener?: () => void;

    constructor(private readonly server: { connected: boolean; disconnect(): void }) {}

    async connect(device: EventTarget, open: () => Promise<unknown>, onLost: () => void) {
        owners.set(this.server, this);
        const lost = () => {
            if (this.closed || this.server.connected) return;
            this.cancelled.abort();
            onLost();
        };
        device.addEventListener?.('gattserverdisconnected', lost);
        this.removeDisconnectListener = () => device.removeEventListener?.('gattserverdisconnected', lost);
        const pending = open();
        try {
            await this.wait(pending, 10000, true);
            if (this.closed || !this.server.connected) throw Error('Bluetooth connection closed');
        } catch (error) {
            // Retire late connects, but never disconnect a newer session.
            void pending.then(() => {
                if (owners.get(this.server) === this && this.server.connected) this.server.disconnect();
            }).catch(() => {});
            throw error;
        }
    }

    // A GATT operation may never settle after power loss. Bound setup for
    // both protocol generations; the browser's device picker has no timer.
    async wait<T>(operation: Promise<T>, timeout = 8000, connecting = false): Promise<T> {
        const signal = this.cancelled.signal;
        let timer: ReturnType<typeof setTimeout> | undefined;
        let cancel: () => void = () => {};
        try {
            return await Promise.race([operation, new Promise<never>((_, reject) => {
                cancel = () => reject(Error('Bluetooth disconnected during setup'));
                if (signal.aborted || (!connecting && !this.server.connected)) return cancel();
                signal.addEventListener('abort', cancel, {once: true});
                timer = setTimeout(() => reject(Error('Bluetooth setup timed out')), timeout);
            })]);
        } finally {
            clearTimeout(timer);
            signal.removeEventListener('abort', cancel);
        }
    }

    async subscribeIMU(lookup: () => Promise<Characteristic>, handler: EventListener) {
        let imu: Characteristic;
        try {
            imu = await this.wait(lookup());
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
        // Clear a notification session left over from a link that dropped
        // (e.g. the device was switched off). The browser refuses
        // stopNotifications() once the link is down, so it keeps that session,
        // and startNotifications() alone would not re-enable notifications on
        // the restarted device: the new connection would get no data.
        // Nothing to clear is fine, so a failure here is ignored.
        await this.wait(char.stopNotifications(), 2000).catch(() => {});
        if (this.closed) throw new Error('BLE connection closed');
        await this.wait(char.startNotifications());
        if (this.closed) throw new Error('BLE connection closed');
        char.addEventListener(change, handler);
    }

    close(): Promise<void> {
        this.closed = true;
        this.removeDisconnectListener?.();
        this.cancelled.abort();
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
