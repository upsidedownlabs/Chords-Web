import JSZip from 'jszip';

const CHUNK_SIZE = 1000;

// Reply exactly once per request, even if opening the database fails. The
// queue orders stop-time writes before rename and subsequent exports.
let messageQueue: Promise<void> = Promise.resolve();
self.onmessage = ({ data: message }) => {
    messageQueue = messageQueue.then(async () => {
        const { action, requestId, filename } = message;
        let db: IDBDatabase | undefined;
        try {
            db = await openIndexedDB(action === 'saveRecoveryZip');
            const result = await handleMessage(db, message);
            self.postMessage({ requestId, action, filename, success: true, ...result });
        } catch (error) {
            self.postMessage({ requestId, action, filename, success: false,
                error: error instanceof Error ? error.message : String(error) });
        } finally {
            db?.close();
        }
    });
};

const handleMessage = async (db: IDBDatabase, message: MessageEvent['data']) => {
    const { action, data, filename, selectedChannels, columns, base, newBase, files } = message;
    switch (action) {
        case 'write':
            await writeToIndexedDB(db, data, filename, columns, message.rawADC === true);
            break;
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
            await recordingTransaction(db, 'readwrite', async (files, chunks) => {
                files.delete(filename);
                chunks.delete(IDBKeyRange.bound([filename, 0], [filename, Infinity]));
            });
            break;
        case 'renameRecording':
            return { renamed: await renameRecording(db, base, newBase, files) };
        case 'deleteAll':
            await recordingTransaction(db, 'readwrite', async (files, chunks) => {
                files.clear();
                chunks.clear();
            });
            break;
        default:
            throw new Error('Invalid action');
    }
};

// Interface for metadata
interface FileMetadata {
    filename: string;
    totalChunks: number;
    totalRecords: number;
    lastUpdated: Date;
    created: Date;
    // Column names after "Counter" for files that are not channel recordings
    // (e.g. the accelerometer file); channel files leave this unset.
    columns?: string[];
    rawADC?: boolean;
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

const writeToIndexedDB = (db: IDBDatabase, data: number[][], filename: string, columns?: string[], rawADC = false) =>
    recordingTransaction(db, 'readwrite', async (files, chunks) => {
        const metadata: FileMetadata = await resultOf(files.get(filename)) ?? {
            filename, totalChunks: 0, totalRecords: 0, created: new Date(), columns, rawADC,
        };
        let offset = 0;
        while (offset < data.length) {
            const chunkIndex = Math.floor(metadata.totalRecords / CHUNK_SIZE);
            const used = metadata.totalRecords % CHUNK_SIZE;
            const count = Math.min(CHUNK_SIZE - used, data.length - offset);
            const rows = data.slice(offset, offset + count);
            if (used) {
                const chunk = await resultOf(chunks.get([filename, chunkIndex]));
                if (chunk?.data?.length !== used) throw new Error(`Inconsistent chunk for '${filename}'.`);
                chunk.data.push(...rows);
                chunks.put(chunk);
            } else {
                chunks.add({ filename, chunkIndex, data: rows });
            }
            offset += count;
            metadata.totalRecords += count;
        }
        metadata.totalChunks = Math.ceil(metadata.totalRecords / CHUNK_SIZE);
        metadata.lastUpdated = new Date();
        files.put(metadata);
    });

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
        const rows: string[] = [];
        for (const row of chunk.data) {
            width = validateRow(row, filename, width);
            if (!count) {
                if (selection && (!selection.length || selection.some(n => !Number.isInteger(n) || n < 1 || n >= row.length))) {
                    throw new Error(`Selected channels unavailable in '${filename}'. Download all channels instead.`);
                }
                const header = columns ?? (selection ?? Array.from({ length: width - 1 }, (_, j) => j + 1))
                    .map(n => `Channel${n}${metadata.rawADC ? '_ADC_counts' : ''}`);
                parts.push(['Counter', ...header].join(','));
            }
            rows.push(selection ? [row[0], ...selection.map(n => row[n])].join(',') : row.join(','));
            count++;
        }
        if (rows.length) parts.push(rows.join('\n'));
    }
    if (count !== totalRecords) throw new Error(`Incomplete data for '${filename}'.`);
    return parts.join('\n');
};

// Folder a recording file goes in: its name without ".csv" and without the
// "-Accel" suffix of the accelerometer file. A renamed pair shares one "-N"
// collision suffix ("X-1.csv", "X-1-Accel.csv"); older names had it after
// "-Accel" ("X-Accel-1.csv"), which still maps to "X-1".
const recordingFolderName = (filename: string) =>
    filename.replace(/\.csv$/i, "").replace(/-Accel(?=(-\d+)?$)/, "");

// Recovery is a separate, opt-in raw snapshot. Do not join across gaps,
// assume an orphan's schema, or use stored filenames as archive paths.
const saveRecoveryZip = async (db: IDBDatabase) => {
    const zip = new JSZip();
    await recordingTransaction(db, 'readonly', async (files, chunks) => {
        const metadata: FileMetadata[] = await resultOf(files.getAll());
        const keys = await resultOf(chunks.getAllKeys());
        if (!keys.length) throw new Error('No stored chunks to recover.');
        // JSZip writes classic ZIP (one entry per chunk plus the manifest).
        if (keys.length >= 65534) throw new Error('Too many chunks for one recovery ZIP.');
        const entries: { filename: string; chunkIndex: number; rows: number; path: string }[] = [];
        for (const key of keys) {
            const { filename, chunkIndex, data } = await resultOf(chunks.get(key));
            if (!Array.isArray(data) || !data.length) throw new Error(`Unreadable chunk in '${filename}'.`);
            const path = `chunk-${entries.length + 1}.csv`;
            const rows = [];
            let width: number | undefined;
            for (const row of data) {
                width = validateRow(row, filename, width);
                rows.push(row.join(','));
            }
            const header = Array.from({ length: data[0].length }, (_, i) => i ? `Value${i}` : 'Counter');
            zip.file(path, [header.join(','), ...rows].join('\n'));
            entries.push({ filename, chunkIndex, rows: rows.length, path });
        }
        zip.file('RECOVERY.json', JSON.stringify({
            warning: 'Read-only recovery. Rows may be incomplete. Metadata is unverified; values are in stored order.',
            metadata, chunks: entries,
        }, null, 2));
    });
    return zip.generateAsync({ type: 'blob' });
};

// Function to save all data as a ZIP file
const saveAllDataAsZip = async (db: IDBDatabase, selectedChannels?: number[]): Promise<Blob> => {
    const zip = new JSZip();
    // The file list and every entry must share a snapshot, even across tabs.
    await recordingTransaction(db, 'readonly', async (files, chunks) => {
        const entries: FileMetadata[] = await resultOf(files.getAll());
        for (const entry of entries) {
            const csv = await readCSV(chunks, entry, selectedChannels);
            zip.folder(recordingFolderName(entry.filename))!.file(entry.filename, csv);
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
    return new Blob([csv], { type: "text/csv;charset=utf-8" });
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
    files: string[]
): Promise<string[]> => {
    if (!base || !newBase || !Array.isArray(files)) throw new Error('The old and the new recording name are required.');
    if (base === newBase) return files;

    return recordingTransaction(db, 'readwrite', async (metadata, chunks) => {
        const existing = new Map<string, FileMetadata>();
        for (const filename of files) {
            if (!filename.startsWith(base)) throw new Error(`Invalid file for '${base}'.`);
            const file = await resultOf(metadata.get(filename));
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