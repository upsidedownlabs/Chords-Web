import JSZip from 'jszip';

const CHUNK_SIZE = 1000;

// Only the worker that committed the reservations can certify the capture.
// A crash loses this capability, not the on-disk export guard.
interface RecordingSession { id: string; files: string[]; failed: boolean }
let active: RecordingSession | undefined;
let finished: RecordingSession | undefined;
let releaseCapture: (() => void) | undefined;
const captureLock = 'ChordsRecordings:capturing';

// Shared across tabs, released automatically when a worker dies. The durable
// marker alone cannot distinguish a crashed recording from a live one.
async function holdCapture() {
    if (!globalThis.navigator?.locks) return;
    await new Promise<void>((resolve, reject) => {
        navigator.locks.request(captureLock, {mode:'shared'}, () => new Promise<void>(release => {
            releaseCapture = release;
            resolve();
        })).catch(reject);
    });
}

async function deleteSaved(db:IDBDatabase, filename?:string) {
    const remove = () => recordingTransaction(db, 'readwrite', async (files, chunks) => {
        if (!globalThis.navigator?.locks) {
            const entries:FileMetadata[] = await resultOf(files.getAll());
            if (entries.some(f => (!filename || f.filename === filename) &&
                f.openRecording && f.stoppedRecording !== f.openRecording))
                throw Error('Cannot verify whether another tab is recording.');
        }
        if (filename) {
            files.delete(filename);
            chunks.delete(IDBKeyRange.bound([filename,0],[filename,Infinity]));
        } else {
            files.clear(); chunks.clear();
        }
    });
    if (!globalThis.navigator?.locks) return remove();
    return navigator.locks.request(captureLock, {mode:'exclusive', ifAvailable:true}, lock => {
        if (!lock) throw Error('Stop recording in other tabs before deleting files.');
        return remove();
    });
}
// Once a client uses the lifecycle, a queued or late batch must never
// silently fall back to the legacy standalone writer.
let lifecycle = false;

// Invalidate only after commit. Never send filenames or sample data across tabs.
function notifyRecordingsChanged(action: string) {
    try {
        const channel = new BroadcastChannel('ChordsRecordings:changed');
        try { channel.postMessage(action); } finally { channel.close(); }
    } catch { /* Focus refresh is the fallback when messaging is unavailable. */ }
}

// Reply exactly once per request, even if opening the database fails. The
// queue orders stop-time writes before rename and subsequent exports.
let messageQueue: Promise<void> = Promise.resolve();
self.onmessage = ({ data: message }) => {
    messageQueue = messageQueue.then(async () => {
        const { action, requestId, filename } = message;
        let db: IDBDatabase | undefined;
        try {
            if (action === 'beginRecording' || action === 'finishRecording') lifecycle = true;
            if (action === 'beginRecording') finished = undefined;
            if (action === 'write' && lifecycle && !active) throw new Error('No active recording.');
            db = await openIndexedDB(action === 'saveRecoveryZip');
            const result = await handleMessage(db, message);
            if (['beginRecording','renameRecording','deleteFile','deleteAll'].includes(action)) {
                notifyRecordingsChanged(action);
            }
            self.postMessage({ requestId, action, filename, success: true, ...result });
        } catch (error) {
            // Includes failures to open the database. Never depend on another
            // successful write (e.g. after quota exhaustion) to mark a gap.
            if (action === 'write' && active) active.failed = true;
            self.postMessage({ requestId, action, filename, success: false,
                error: error instanceof Error ? error.message : String(error) });
        } finally {
            if (action === 'finishRecording') { finished = active; active = undefined; }
            if (!active && releaseCapture) { releaseCapture(); releaseCapture = undefined; }
            db?.close();
        }
    });
};

const handleMessage = async (db: IDBDatabase, message: MessageEvent['data']) => {
    const { action, data, filename, selectedChannels, columns, base, newBase, files } = message;
    switch (action) {
        case 'beginRecording':
            if (active || !Array.isArray(files) || !files.length || new Set(files).size !== files.length ||
                files.some(name => typeof name !== 'string' || !name)) throw new Error('Invalid or active recording.');
            await holdCapture();
            active = await beginRecording(db, files);
            break;
        case 'finishRecording': {
            const session = active;
            if (!session) throw new Error('Incomplete recording. Try the read-only recovery export.');
            let hasRows: boolean;
            try {
                if (session.failed || !Array.isArray(files) || files.length !== session.files.length ||
                    !session.files.every(name => files.includes(name)) || message.interrupted !== false) {
                    throw new Error('Incomplete recording. Try the read-only recovery export.');
                }
                hasRows = await finishRecording(db, session, message.requirePair === true);
            } catch (error) {
                // The queue retires this owner on every explicit finish. Keep
                // the export guard and attest only to reservations it still owns.
                await recordingTransaction(db, 'readwrite', async metadata => {
                    for (const filename of session.files) {
                        const file: FileMetadata | undefined = await resultOf(metadata.get(filename));
                        if (file?.openRecording === session.id) {
                            file.stoppedRecording = session.id;
                            metadata.put(file);
                        }
                    }
                });
                throw error;
            }
            // An empty capture commits the reservation deletion before reporting failure.
            notifyRecordingsChanged(action);
            if (!hasRows && message.cancelEmpty !== true) throw new Error('No recording samples received.');
            break;
        }
        case 'write':
            await writeToIndexedDB(db, data, filename, columns, message.rawADC === true, message.acquisition, message.timing);
            break;
        case 'listRecordings':
            return { recordings: await recordingTransaction(db, 'readonly', async files => {
                const entries: FileMetadata[] = await resultOf(files.getAll());
                return entries.map(({filename,columns,openRecording}) => ({
                    filename, motion: !!columns, incomplete: !!openRecording,
                }));
            }) };
        case 'recordingChannels':
            return { channelCount: await recordingTransaction(db, 'readonly', async (files, chunks) => {
                const file: FileMetadata | undefined = await resultOf(files.get(filename));
                if (!file || file.openRecording || file.columns) throw Error('Signal channels are unavailable for this file.');
                // Read just the first chunk. Legacy recordings have no acquisition
                // descriptor, and timing fields are stored separately from ADC rows.
                const chunk = await resultOf(chunks.get([filename, 0]));
                const count = validateRow(chunk?.data?.[0], filename) - 1;
                if (count > 16) throw Error('Unsupported recording width.');
                return count;
            }) };
        case 'getFileCountFromIndexedDB':
            return { allData: await getFileCountFromIndexedDB(db) };
        case 'saveRecoveryZip':
            return { blob: await saveRecoveryZip(db) };
        case 'saveAsZip':
            return { blob: await saveAllDataAsZip(db, selectedChannels) };
        case 'saveDataByFilename':
            return { blob: await saveDataByFilename(db, filename, selectedChannels) };
        case 'deleteFile':
            if (!filename) throw new Error('Filename is required.');
            await deleteSaved(db, filename);
            break;
        case 'renameRecording': {
            const owner = finished;
            finished = undefined;
            if (lifecycle && (!owner || !Array.isArray(files) || files.some(name => !owner.files.includes(name))))
                throw Error('Recording name was not reserved by this session.');
            return { renamed: await renameRecording(db, base, newBase, files, owner?.id) };
        }
        case 'deleteAll':
            await deleteSaved(db);
            break;
        default:
            throw new Error('Invalid action');
    }
};

// Interface for metadata
interface FileMetadata {
    filename: string;
    // Missing on legacy files, session UUID while open, null once finalized.
    openRecording?: string | null;
    stoppedRecording?: string;
    reservationId?: string;
    totalChunks: number;
    totalRecords: number;
    lastUpdated: Date;
    created: Date;
    // Column names after "Counter" for files that are not channel recordings
    // (e.g. the accelerometer file); channel files leave this unset.
    columns?: string[];
    rawADC?: boolean;
    timed?: boolean;
    acquisition?: Record<string, unknown>;
}

// Function to open IndexedDB
const openIndexedDB = async (existingOnly = false): Promise<IDBDatabase> => {
    return new Promise((resolve, reject) => {
        const request = indexedDB.open("ChordsRecordings", existingOnly ? undefined : 3);

        request.onupgradeneeded = (event) => {
            if (existingOnly) {
                request.transaction?.abort();
                reject(new Error('No recording database to recover.'));
                return;
            }
            const db = (event.target as IDBOpenDBRequest).result;

            // Create metadata store
            if (!db.objectStoreNames.contains("FileMetadata")) {
                const metadataStore = db.createObjectStore("FileMetadata", { keyPath: "filename" });
                metadataStore.createIndex("filename", "filename", { unique: true });
            }

            // Create data chunks store with composite key
            if (!db.objectStoreNames.contains("DataChunks")) {
                const chunksStore = db.createObjectStore("DataChunks", {
                    keyPath: ["filename", "chunkIndex"]
                });
                chunksStore.createIndex("byFilename", "filename", { unique: false });
            }
        };

        request.onblocked = () => {
            request.onsuccess = () => request.result.close();
            reject(new Error('Close other tabs using the recording database and try again.'));
        };
        request.onsuccess = () => resolve(request.result);
        request.onerror = (event) => reject((event.target as IDBOpenDBRequest).error);
    });
};

// Helper function for IndexedDB transactions
const performIndexDBTransaction = async <T>(
    db: IDBDatabase,
    storeName: string,
    mode: IDBTransactionMode,
    callback: (store: IDBObjectStore) => Promise<T>
): Promise<T> => {
    const tx = db.transaction(storeName, mode);
    const store = tx.objectStore(storeName);

    try {
        return await callback(store);
    } catch (error) {
        throw new Error(`Transaction failed: ${error}`);
    }
};

const resultOf = <T>(request: IDBRequest<T>) => new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
});

// Request success is provisional. Keep metadata and chunks in one transaction
// and acknowledge the operation only after IndexedDB commits both stores.
const recordingTransaction = async <T>(db: IDBDatabase, mode: 'readonly' | 'readwrite',
    operation: (files: IDBObjectStore, chunks: IDBObjectStore) => Promise<T>
): Promise<T> => {
    const tx = db.transaction(['FileMetadata', 'DataChunks'], mode);
    const committed = new Promise<void>((resolve, reject) => {
        tx.oncomplete = () => resolve();
        tx.onabort = () => reject(tx.error ?? new Error('Recording transaction aborted.'));
    });
    try {
        const result = await operation(tx.objectStore('FileMetadata'), tx.objectStore('DataChunks'));
        await committed;
        return result;
    } catch (error) {
        try { tx.abort(); } catch { /* Already aborted by IndexedDB. */ }
        await committed.catch(() => {});
        throw error;
    }
};

const beginRecording = (db: IDBDatabase, files: string[]) =>
    recordingTransaction(db, 'readwrite', async (metadata, chunks) => {
        const id = crypto.randomUUID();
        const now = new Date();
        for (const filename of files) {
            if (await resultOf(metadata.getKey(filename)) || await resultOf(chunks.index('byFilename').count(filename))) {
                throw new Error(`Recording '${filename}' already exists.`);
            }
            metadata.put({ filename, reservationId: id, openRecording: id, totalRecords: 0, totalChunks: 0, created: now, lastUpdated: now });
        }
        return { id, files, failed: false };
    });

const finishRecording = async (db: IDBDatabase, session: RecordingSession, requirePair: boolean) => {
    if (requirePair && session.files.length !== 2) throw Error("Incomplete recording: missing stream.");
    return recordingTransaction(db, 'readwrite', async metadata => {
        let hasRows = false;
        for (const filename of session.files) {
            const file: FileMetadata = await resultOf(metadata.get(filename));
            if (file?.openRecording !== session.id) throw new Error(`Incomplete recording '${filename}'.`);
            if (!file.totalRecords) {
                if (requirePair) throw Error("Incomplete recording: empty stream. Use recovery export.");
                metadata.delete(filename);
            } else {
                hasRows = true;
                file.openRecording = null;
                metadata.put(file);
            }
        }
        return hasRows;
    });
};

const writeToIndexedDB = (db: IDBDatabase, data: number[][], filename: string, columns?: string[], rawADC = false, acquisition?: FileMetadata['acquisition'], timing?: number[][]) =>
    recordingTransaction(db, 'readwrite', async (files, chunks) => {
        const metadata: FileMetadata = await resultOf(files.get(filename)) ?? {
            filename, totalChunks: 0, totalRecords: 0, created: new Date(), columns, rawADC, acquisition,
        };
        if (metadata.openRecording !== active?.id) throw new Error(`Missing or foreign recording for '${filename}'.`);
        validateTiming(timing, data.length, filename, metadata.totalRecords ? !!metadata.timed : undefined);
        if (!metadata.totalRecords && data.length) Object.assign(metadata, { columns, rawADC, acquisition, timed: timing !== undefined });
        let offset = 0;
        while (offset < data.length) {
            const chunkIndex = Math.floor(metadata.totalRecords / CHUNK_SIZE);
            const used = metadata.totalRecords % CHUNK_SIZE;
            const count = Math.min(CHUNK_SIZE - used, data.length - offset);
            const rows = data.slice(offset, offset + count);
            const times = timing?.slice(offset, offset + count);
            if (used) {
                const chunk = await resultOf(chunks.get([filename, chunkIndex]));
                if (chunk?.data?.length !== used) throw new Error(`Inconsistent chunk for '${filename}'.`);
                validateTiming(chunk.timing, used, filename, !!metadata.timed);
                chunk.data.push(...rows);
                if (times) chunk.timing.push(...times);
                chunks.put(chunk);
            } else {
                chunks.add({ filename, chunkIndex, data: rows, timing: times });
            }
            offset += count;
            metadata.totalRecords += count;
        }
        metadata.totalChunks = Math.ceil(metadata.totalRecords / CHUNK_SIZE);
        metadata.lastUpdated = new Date();
        files.put(metadata);
    });

const timingColumns = ['Sequence', 'Device_us', 'Flags'];

const validateTiming = (timing: number[][] | undefined, count: number, filename: string, timed = timing !== undefined) => {
    if (!timed && timing === undefined) return;
    const invalid = () => new Error(`Missing or inconsistent timing in '${filename}'.`);
    if (!timed || !Array.isArray(timing) || timing.length !== count) throw invalid();
    for (const tuple of timing) {
        if (!Array.isArray(tuple) || tuple.length !== timingColumns.length) throw invalid();
        for (const value of tuple) {
            if (!Number.isInteger(value) || value < 0 || value > 0xffffffff) throw invalid();
        }
    }
};

const validateRow = (row: number[], filename: string, width?: number) => {
    if (!Array.isArray(row) || row.length < 2 || (width !== undefined && width !== row.length)) {
        throw new Error(`Invalid row or inconsistent columns in '${filename}'.`);
    }
    for (const value of row) {
        if (!Number.isFinite(value)) throw new Error(`Invalid sample in '${filename}'.`);
    }
    return row.length;
};

// Only a deliberate export selection projects signal rows. The current
// device/view cannot describe earlier sessions or accelerometer files.
const readCSV = async (chunks: IDBObjectStore, metadata: FileMetadata, selectedChannels?: number[]) => {
    const { filename, columns, totalChunks, totalRecords } = metadata;
    if (metadata.openRecording) throw new Error(`Incomplete recording '${filename}'. Try the read-only recovery export.`);
    // Checking every expected key alone misses a trailing legacy write.
    if (!Number.isSafeInteger(totalRecords) || totalRecords < 1 ||
        await resultOf(chunks.index('byFilename').count(filename)) !== totalChunks) {
        throw new Error(`Inconsistent recording '${filename}'. Try the read-only recovery export.`);
    }
    const selection = columns ? undefined : selectedChannels;
    const parts: string[] = [];
    let count = 0;
    let width = columns ? columns.length + 1 : undefined;
    for (let i = 0; i < totalChunks; i++) {
        const chunk = await resultOf(chunks.get([filename, i]));
        if (!Array.isArray(chunk?.data) || !chunk.data.length) throw new Error(`Incomplete data for '${filename}'.`);
        validateTiming(chunk.timing, chunk.data.length, filename, !!metadata.timed);
        const rows: string[] = [];
        for (const [index, row] of chunk.data.entries()) {
            width = validateRow(row, filename, width);
            if (!count) {
                if (selection && (!selection.length || selection.some(n => !Number.isInteger(n) || n < 1 || n >= row.length))) {
                    throw new Error(`Selected channels unavailable in '${filename}'. Download all channels instead.`);
                }
                const header = columns ?? (selection ?? Array.from({ length: width - 1 }, (_, j) => j + 1))
                    .map(n => `Channel${n}${metadata.rawADC ? '_ADC_counts' : ''}`);
                parts.push(['Counter', ...(metadata.timed ? timingColumns : []), ...header].join(','));
            }
            // Channel numbers always address the original signal row, never timing fields.
            const values = selection ? selection.map(n => row[n]) : row.slice(1);
            rows.push([row[0], ...(chunk.timing?.[index] ?? []), ...values].join(','));
            count++;
        }
        if (rows.length) parts.push('\n' + rows.join('\n'));
    }
    if (count !== totalRecords) throw new Error(`Incomplete data for '${filename}'.`);
    return new Blob(parts, {type: 'text/csv;charset=utf-8'});
};

// Folder a recording file goes in: its name without ".csv" and without the
// "-Accel" suffix of the accelerometer file. A renamed pair shares one "-N"
// collision suffix ("X-1.csv", "X-1-Accel.csv"); older names had it after
// "-Accel" ("X-Accel-1.csv"), which still maps to "X-1".
const recordingFolderName = (filename: string) =>
    filename.replace(/\.csv$/i, "").replace(/-Accel(?=(-\d+)?$)/, "");

// Recovery is a separate, opt-in raw snapshot. Do not join across gaps,
// assume an orphan's schema, or use stored filenames as archive paths.
interface SkippedRow { rowIndex: number; error: string }
interface RecoveryChunk {
    filename: string;
    chunkIndex: number;
    skippedRows?: SkippedRow[];
}
const errorMessage = (error: unknown) => error instanceof Error ? error.message : String(error);

// A damaged timing array has its own indices. Keep those indices even if
// signal rows are skipped or the timing count differs from the row count.
const inspectRecoveryTiming = (timing: number[][] | undefined, count: number, filename: string) => {
    try {
        validateTiming(timing, count, filename);
        return { aligned: timing };
    } catch (error) {
        const timingError = errorMessage(error);
        if (!Array.isArray(timing)) return { timingError };
        const recoveredTiming: { timingIndex: number; values: number[] }[] = [];
        const skippedTimingIndices: number[] = [];
        for (const [timingIndex, values] of timing.entries()) {
            if (Array.isArray(values) && Array.from(values).every(Number.isFinite)) {
                recoveredTiming.push({ timingIndex, values });
            } else {
                skippedTimingIndices.push(timingIndex);
            }
        }
        if (!skippedTimingIndices.length) return { timingError, unalignedTiming: timing };
        return { timingError, recoveredTiming, skippedTimingIndices };
    }
};

const saveRecoveryZip = async (db: IDBDatabase) => {
    const zip = new JSZip();
    await recordingTransaction(db, 'readonly', async (files, chunks) => {
        const metadata: FileMetadata[] = await resultOf(files.getAll());
        const keys = await resultOf(chunks.getAllKeys());
        if (!keys.length) throw new Error('No stored chunks to recover.');
        // JSZip writes classic ZIP (one entry per chunk plus the manifest).
        if (keys.length >= 65534) throw new Error('Too many chunks for one recovery ZIP.');
        const entries: (RecoveryChunk & { rows: number; path: string })[] = [];
        const skippedChunks: (RecoveryChunk & { error: string })[] = [];
        for (const key of keys) {
            const [filename, chunkIndex] = key as [string, number];
            let chunk;
            try {
                const request = chunks.get(key);
                // A failed get normally aborts the snapshot, including later reads.
                request.addEventListener('error', event => event.preventDefault());
                chunk = await resultOf(request);
            } catch (error) {
                skippedChunks.push({ filename, chunkIndex, error: errorMessage(error) });
                continue;
            }
            if (!Array.isArray(chunk?.data) || !chunk.data.length) {
                skippedChunks.push({ filename, chunkIndex, error: 'Missing or empty row array.' });
                continue;
            }
            const { data, timing } = chunk;
            const rows: string[] = [];
            const skippedRows: SkippedRow[] = [];
            let width: number | undefined;
            const { aligned, ...timingReport } = inspectRecoveryTiming(timing, data.length, filename);
            for (const [index, row] of data.entries()) {
                try {
                    width = validateRow(row, filename, width);
                } catch (error) {
                    skippedRows.push({ rowIndex: index, error: errorMessage(error) });
                    continue;
                }
                rows.push(aligned ? [row[0], ...aligned[index], ...row.slice(1)].join(',') : row.join(','));
            }
            if (width === undefined) {
                skippedChunks.push({ filename, chunkIndex, skippedRows, ...timingReport, error: 'No readable signal rows.' });
                continue;
            }
            const path = `chunk-${entries.length + 1}.csv`;
            const header = Array.from({ length: width }, (_, i) => i ? `Value${i}` : 'Counter');
            if (aligned) header.splice(1, 0, ...timingColumns);
            zip.file(path, [header.join(','), ...rows].join('\n'));
            entries.push({ filename, chunkIndex, rows: rows.length, path, ...timingReport,
                skippedRows: skippedRows.length ? skippedRows : undefined });
        }
        zip.file('RECOVERY.json', JSON.stringify({
            warning: 'Read-only recovery. Rows may be incomplete. Metadata is unverified. Row and timing indices are zero-based within each stored chunk.',
            metadata, chunks: entries, skippedChunks,
        }, null, 2));
    });
    return zip.generateAsync({ type: 'blob' });
};

// Function to save all data as a ZIP file
const saveAllDataAsZip = async (db: IDBDatabase, selectedChannels?: number[]): Promise<Blob> => {
    const zip = new JSZip();
    let csvBytes = 0;
    // The file list and every entry must share a snapshot, even across tabs.
    await recordingTransaction(db, 'readonly', async (files, chunks) => {
        const entries: FileMetadata[] = await resultOf(files.getAll());
        for (const entry of entries) {
            const csv = await readCSV(chunks, entry, selectedChannels);
            // Never build an engine-sized string. JSZip still buffers the final
            // archive; offer individual chunk-backed CSVs before memory pressure.
            csvBytes += csv.size;
            if (csvBytes > 256 * 1024 * 1024) throw Error('Archive too large. Download each recording as CSV instead.');
            zip.folder(recordingFolderName(entry.filename))!.file(entry.filename, csv.arrayBuffer(), {binary:true});
            // Preserve CSV compatibility and never infer metadata for old files.
            if (entry.acquisition) zip.folder(recordingFolderName(entry.filename))!
                .file(entry.filename.replace(/\.csv$/i, '') + '.json', JSON.stringify(entry.acquisition, null, 2));
        }
        // Once each named file passes its own count and key checks, the
        // whole-store count also rules out recordings with no metadata.
        if (await resultOf(chunks.count()) !== entries.reduce((sum, file) => sum + file.totalChunks, 0)) {
            throw new Error('Recording chunks do not match the file list. Try the read-only recovery export.');
        }
        if (!entries.length) throw new Error("No data available to download.");
    });
    return zip.generateAsync({ type: "blob" });
};

const saveDataByFilename = async (db: IDBDatabase, filename: string, selectedChannels?: number[]) => {
    const csv = await recordingTransaction(db, 'readonly', async (files, chunks) => {
        const metadata = await resultOf(files.get(filename));
        if (!metadata) throw new Error(`No data found for '${filename}'.`);
        return readCSV(chunks, metadata, selectedChannels);
    });
    return csv;
};

// Rename the files of one recording ("<base>.csv", "<base>-Accel.csv", ...)
// to start with newBase instead of base. If any of the new names is taken,
// "-1", "-2", ... is added to newBase for all of them, so the files stay a
// pair (same ZIP folder). Files that were never written are skipped.
// Returns the names the files now have, in the order given.
const renameRecording = async (
    db: IDBDatabase,
    base: string,
    newBase: string,
    files: string[],
    owner?: string
): Promise<string[]> => {
    if (!base || !newBase || !Array.isArray(files)) throw new Error('The old and the new recording name are required.');
    if (base === newBase) return files;

    return recordingTransaction(db, 'readwrite', async (metadata, chunks) => {
        const existing = new Map<string, FileMetadata>();
        for (const filename of files) {
            if (!filename.startsWith(base)) throw new Error(`Invalid file for '${base}'.`);
            const file = await resultOf(metadata.get(filename));
            if (file && (file.reservationId !== owner || (file.openRecording && file.openRecording !== owner)))
                throw Error('Recording ownership changed. The original file was not renamed.');
            if (file) existing.set(filename, file);
        }
        if (!existing.size) throw new Error(`No recording named '${base}'.`);

        // Reserve both names even if just one stream received samples.
        let stem = newBase;
        for (let n = 1; await resultOf(metadata.getKey(`${stem}.csv`)) ||
            await resultOf(metadata.getKey(`${stem}-Accel.csv`)); n++) {
            stem = `${newBase}-${n}`;
        }
        const target = (filename: string) => stem + filename.slice(base.length);
        for (const [filename, file] of existing) {
            const renamed = target(filename);
            metadata.put({ ...file, filename: renamed });
            metadata.delete(filename);
            const request = chunks.index('byFilename').openCursor(IDBKeyRange.only(filename));
            request.onsuccess = () => {
                const cursor = request.result;
                if (!cursor) return;
                chunks.add({ ...cursor.value, filename: renamed });
                cursor.delete();
                cursor.continue();
            };
        }
        return files.map(filename => existing.has(filename) ? target(filename) : filename);
    });
};

// Function to get file count from IndexedDB
const getFileCountFromIndexedDB = async (db: IDBDatabase): Promise<string[]> => {
    return performIndexDBTransaction(db, "FileMetadata", "readonly", (store) => {
        return new Promise<string[]>((resolve, reject) => {
            const filenames: string[] = [];
            const cursorRequest = store.openCursor();

            cursorRequest.onsuccess = (event) => {
                const cursor = (event.target as IDBRequest).result as IDBCursorWithValue | null;
                if (cursor) {
                    filenames.push(cursor.value.filename);
                    cursor.continue();
                } else {
                    resolve(filenames);
                }
            };

            cursorRequest.onerror = (event) => {
                const error = (event.target as IDBRequest).error;
                console.warn("Error retrieving filenames from IndexedDB:", error);
                reject(error);
            };
        });
    });
};
