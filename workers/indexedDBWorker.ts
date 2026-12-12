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
            db = await openIndexedDB();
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
            await writeToIndexedDB(db, data, filename, columns);
            break;
        case 'getFileCountFromIndexedDB':
            return { allData: await getFileCountFromIndexedDB(db) };
        case 'saveAsZip':
            return { blob: await saveAllDataAsZip(db, selectedChannels) };
        case 'saveDataByFilename':
            return { blob: await saveDataByFilename(db, filename, selectedChannels) };
        case 'deleteFile':
            if (!filename) throw new Error('Filename is required.');
            await deleteFilesByFilename(filename);
            break;
        case 'renameRecording':
            return { renamed: await renameRecording(db, base, newBase, files) };
        case 'deleteAll':
            await deleteAllDataFromIndexedDB();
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
}

// Function to open IndexedDB
const openIndexedDB = async (): Promise<IDBDatabase> => {
    return new Promise((resolve, reject) => {
        const request = indexedDB.open("ChordsRecordings", 3); // Version bump

        request.onupgradeneeded = (event) => {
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

// Function to get or create file metadata
const getFileMetadata = async (db: IDBDatabase, filename: string): Promise<FileMetadata> => {
    return performIndexDBTransaction(db, "FileMetadata", "readonly", (store) => {
        return new Promise<FileMetadata>((resolve, reject) => {
            const request = store.get(filename);
            request.onsuccess = () => {
                if (request.result) {
                    resolve(request.result);
                } else {
                    // Create default metadata
                    resolve({
                        filename,
                        totalChunks: 0,
                        totalRecords: 0,
                        lastUpdated: new Date(),
                        created: new Date()
                    });
                }
            };
            request.onerror = () => reject(request.error);
        });
    });
};

// Function to update file metadata
const updateFileMetadata = async (db: IDBDatabase, metadata: FileMetadata): Promise<void> => {
    return performIndexDBTransaction(db, "FileMetadata", "readwrite", (store) => {
        return new Promise<void>((resolve, reject) => {
            const request = store.put(metadata);
            request.onsuccess = () => resolve();
            request.onerror = () => reject(request.error);
        });
    });
};

// Function to write data to IndexedDB (optimized with chunking)
const writeToIndexedDB = async (
    db: IDBDatabase,
    data: number[][],
    filename: string,
    columns?: string[]
): Promise<boolean> => {
    try {
        // Get or create metadata
        const metadata = await getFileMetadata(db, filename);
        if (columns && !metadata.columns) metadata.columns = columns;

        // Calculate which chunks we need to write
        const startIndex = metadata.totalRecords;
        const endIndex = startIndex + data.length;
        const startChunk = Math.floor(startIndex / CHUNK_SIZE);
        const endChunk = Math.floor((endIndex - 1) / CHUNK_SIZE);

        // Process each chunk
        for (let chunkIndex = startChunk; chunkIndex <= endChunk; chunkIndex++) {
            const chunkStart = chunkIndex * CHUNK_SIZE;
            const chunkEnd = chunkStart + CHUNK_SIZE;

            // Calculate what portion of data goes into this chunk
            const dataStart = Math.max(0, chunkStart - startIndex);
            const dataEnd = Math.min(data.length, chunkEnd - startIndex);

            if (dataStart >= dataEnd) continue;

            const chunkData = data.slice(dataStart, dataEnd);

            // Get existing chunk or create new
            const existingChunk = await performIndexDBTransaction(
                db,
                "DataChunks",
                "readwrite",
                (store) => {
                    return new Promise<any>((resolve, reject) => {
                        const key = [filename, chunkIndex];
                        const request = store.get(key);
                        request.onsuccess = () => resolve(request.result);
                        request.onerror = () => reject(request.error);
                    });
                }
            );

            if (existingChunk) {
                // Append to existing chunk
                existingChunk.data.push(...chunkData);

                await performIndexDBTransaction(
                    db,
                    "DataChunks",
                    "readwrite",
                    (store) => {
                        return new Promise<void>((resolve, reject) => {
                            const request = store.put(existingChunk);
                            request.onsuccess = () => resolve();
                            request.onerror = () => reject(request.error);
                        });
                    }
                );
            } else {
                // Create new chunk
                const newChunk = {
                    filename,
                    chunkIndex,
                    data: chunkData
                };

                await performIndexDBTransaction(
                    db,
                    "DataChunks",
                    "readwrite",
                    (store) => {
                        return new Promise<void>((resolve, reject) => {
                            const request = store.put(newChunk);
                            request.onsuccess = () => resolve();
                            request.onerror = () => reject(request.error);
                        });
                    }
                );
            }
        }

        // Update metadata
        metadata.totalRecords += data.length;
        metadata.totalChunks = Math.ceil(metadata.totalRecords / CHUNK_SIZE);
        metadata.lastUpdated = new Date();

        await updateFileMetadata(db, metadata);

        return true;
    } catch (error) {
        throw error;
    }
};

// Function to read all data for a file
// Helper: merge two data arrays
const mergeArrays = (a: number[][], b: number[][]): number[][] => {
    if (!a || a.length === 0) return b || [];
    if (!b || b.length === 0) return a || [];
    return [...a, ...b];
};

// Function to read all data for a file (tree-style merging)
const readFileData = async (
    db: IDBDatabase,
    filename: string
): Promise<number[][]> => {
    const metadata = await getFileMetadata(db, filename);

    if (!metadata || metadata.totalChunks === 0) {
        return [];
    }

    // Step 1: Load all chunks into an array
    let chunkBuffers: number[][][] = [];

    for (let chunkIndex = 0; chunkIndex < metadata.totalChunks; chunkIndex++) {
        const chunk = await performIndexDBTransaction(
            db,
            "DataChunks",
            "readonly",
            (store) => {
                return new Promise<any>((resolve, reject) => {
                    const key = [filename, chunkIndex];
                    const request = store.get(key);
                    request.onsuccess = () => resolve(request.result);
                    request.onerror = () => reject(request.error);
                });
            }
        );

        if (chunk && Array.isArray(chunk.data)) {
            chunkBuffers.push(chunk.data);
        }
    }

    // Step 2: Tree-style pairwise merge
    while (chunkBuffers.length > 1) {
        const nextLevel: number[][][] = [];

        for (let i = 0; i < chunkBuffers.length; i += 2) {
            if (i + 1 < chunkBuffers.length) {
                // merge pairs
                const merged = mergeArrays(chunkBuffers[i], chunkBuffers[i + 1]);
                nextLevel.push(merged);
            } else {
                // odd chunk, carry forward
                nextLevel.push(chunkBuffers[i]);
            }
        }

        chunkBuffers = nextLevel;
    }

    // Final merged result
    return chunkBuffers[0] || [];
};

// Function to convert data to CSV
const convertToCSV = (data: any[], selectedChannels: number[], columns?: string[]): string => {
    if (!Array.isArray(data) || data.length === 0) return "";

    // Files with their own columns (accelerometer) are stored row by row as
    // written: Counter followed by those columns.
    if (columns) {
        const lines = data
            .filter((item) => Array.isArray(item) && item.length > 0)
            .map((item: number[]) => item.join(","));
        return [["Counter", ...columns].join(","), ...lines].join("\n");
    }

    // Generate the header dynamically for the selected channels
    const header = ["Counter", ...selectedChannels.map((channel) => `Channel${channel}`)];

    const rows = data
        .filter((item, index) => {
            if (!item || !Array.isArray(item) || item.length === 0) {
                console.warn(`Skipping invalid data at index ${index}:`, item);
                return false;
            }
            return true;
        })
        .map((item, index) => {
            const filteredRow = [
                item[0], // Counter
                // Each recorded row stores every device channel in order
                // (item[1] = channel 1, item[2] = channel 2, ...), regardless
                // of which channels were selected. Index by the actual
                // channel number here, not by position in selectedChannels —
                // otherwise a non-contiguous or reordered selection (e.g.
                // channels [2, 4]) pulls data from the wrong columns.
                ...selectedChannels.map((channel, i) => {
                    if (channel && item[channel] !== undefined) {
                        return item[channel];
                    } else {
                        console.warn(`Missing data for channel ${channel} in item ${index}:`, item);
                        return "";
                    }
                }),
            ];

            return filteredRow
                .map((field) => (field !== undefined && field !== null ? JSON.stringify(field) : ""))
                .join(",");
        });

    const csvContent = [header.join(","), ...rows].join("\n");
    return csvContent;
};

// Folder a recording file goes in: its name without ".csv" and without the
// "-Accel" suffix of the accelerometer file. A renamed pair shares one "-N"
// collision suffix ("X-1.csv", "X-1-Accel.csv"); older names had it after
// "-Accel" ("X-Accel-1.csv"), which still maps to "X-1".
const recordingFolderName = (filename: string) =>
    filename.replace(/\.csv$/i, "").replace(/-Accel(?=(-\d+)?$)/, "");

// Function to save all data as a ZIP file
const saveAllDataAsZip = async (db: IDBDatabase, selectedChannels: number[]): Promise<Blob> => {
    const files = await getFileCountFromIndexedDB(db);
    if (!files.length) throw new Error("No data available to download.");
    const zip = new JSZip();
    for (const filename of files) {
        // Never report a successful archive if a file could not be read.
        const csv = await readCSV(db, filename, selectedChannels);
        zip.folder(recordingFolderName(filename))!.file(filename, csv);
    }
    return zip.generateAsync({ type: "blob" });
};

const readCSV = async (db: IDBDatabase, filename: string, selectedChannels: number[]) => {
    const metadata = await getFileMetadata(db, filename);
    if (!metadata.totalRecords) throw new Error(`No data found for '${filename}'.`);
    const content = await readFileData(db, filename);
    if (content.length !== metadata.totalRecords) throw new Error(`Incomplete data for '${filename}'.`);
    return convertToCSV(content, selectedChannels, metadata.columns);
};

const saveDataByFilename = async (db: IDBDatabase, filename: string, selectedChannels: number[]) => {
    const csv = await readCSV(db, filename, selectedChannels);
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

    const getMetadata = (name: string) =>
        performIndexDBTransaction(db, "FileMetadata", "readonly", (store) =>
            new Promise<FileMetadata | undefined>((resolve, reject) => {
                const request = store.get(name);
                request.onsuccess = () => resolve(request.result);
                request.onerror = () => reject(request.error);
            })
        );

    const existing: { filename: string; suffix: string; metadata: FileMetadata }[] = [];
    for (const filename of files) {
        if (!filename.startsWith(base)) throw new Error(`'${filename}' is not part of recording '${base}'.`);
        const metadata = await getMetadata(filename);
        if (metadata) existing.push({ filename, suffix: filename.slice(base.length), metadata });
    }
    if (existing.length === 0) throw new Error(`No recording named '${base}'.`);

    // One stem for the whole recording, free for every file.
    let stem = newBase;
    for (let n = 1; ; n++) {
        let taken = false;
        for (const { suffix } of existing) {
            if (await getMetadata(`${stem}${suffix}`)) { taken = true; break; }
        }
        if (!taken) break;
        stem = `${newBase}-${n}`;
    }

    const renamed = new Map<string, string>();
    for (const { filename, suffix, metadata } of existing) {
        const target = `${stem}${suffix}`;
        await moveFile(db, filename, target, metadata);
        renamed.set(filename, target);
    }
    return files.map((f) => renamed.get(f) ?? f);
};

// Copy a file's metadata and chunks under a new name, then delete the old ones.
const moveFile = (db: IDBDatabase, filename: string, target: string, metadata: FileMetadata) =>
    new Promise<void>((resolve, reject) => {
        const tx = db.transaction(["FileMetadata", "DataChunks"], "readwrite");
        const chunks = tx.objectStore("DataChunks");
        const request = chunks.index("byFilename").openCursor(IDBKeyRange.only(filename));
        request.onsuccess = () => {
            const cursor = request.result;
            if (cursor) {
                chunks.put({ ...cursor.value, filename: target });
                cursor.delete();
                cursor.continue();
            }
        };
        request.onerror = () => reject(request.error);
        const metaStore = tx.objectStore("FileMetadata");
        metaStore.put({ ...metadata, filename: target });
        metaStore.delete(filename);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error);
    });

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

const deleteFilesByFilename = async (filename: string) => {
    const dbRequest = indexedDB.open("ChordsRecordings", 3);

    return new Promise<void>((resolve, reject) => {
        dbRequest.onsuccess = async (event) => {
            const db = (event.target as IDBOpenDBRequest).result;

            try {
                // Delete metadata
                await performIndexDBTransaction(db, "FileMetadata", "readwrite", (store) => {
                    return new Promise<void>((resolveMeta, rejectMeta) => {
                        const request = store.delete(filename);
                        request.onsuccess = () => resolveMeta();
                        request.onerror = () => rejectMeta(request.error);
                    });
                });

                // Delete all chunks for this file
                await performIndexDBTransaction(db, "DataChunks", "readwrite", (store) => {
                    return new Promise<void>((resolveChunks, rejectChunks) => {
                        const index = store.index("byFilename");
                        const cursorRequest = index.openCursor(IDBKeyRange.only(filename));

                        cursorRequest.onsuccess = (cursorEvent) => {
                            const cursor = (cursorEvent.target as IDBRequest<IDBCursorWithValue>).result;
                            if (cursor) {
                                cursor.delete();
                                cursor.continue();
                            } else {
                                resolveChunks();
                            }
                        };

                        cursorRequest.onerror = () => rejectChunks(new Error("Error deleting chunks."));
                    });
                });

                resolve();
            } catch (error) {
                reject(error);
            }
        };

        dbRequest.onerror = () => reject(new Error("Failed to open IndexedDB database."));
    });
};

const deleteAllDataFromIndexedDB = async () => {
    const dbRequest = indexedDB.open("ChordsRecordings", 3);

    return new Promise<void>((resolve, reject) => {
        dbRequest.onsuccess = async (event) => {
            const db = (event.target as IDBOpenDBRequest).result;

            try {
                // Clear metadata
                await performIndexDBTransaction(db, "FileMetadata", "readwrite", (store) => {
                    return new Promise<void>((resolveMeta, rejectMeta) => {
                        const request = store.clear();
                        request.onsuccess = () => resolveMeta();
                        request.onerror = () => rejectMeta(request.error);
                    });
                });

                // Clear data chunks
                await performIndexDBTransaction(db, "DataChunks", "readwrite", (store) => {
                    return new Promise<void>((resolveChunks, rejectChunks) => {
                        const request = store.clear();
                        request.onsuccess = () => resolveChunks();
                        request.onerror = () => rejectChunks(request.error);
                    });
                });

                resolve();
            } catch (error) {
                reject(error);
            }
        };

        dbRequest.onerror = () => reject(new Error("Failed to open IndexedDB."));
        dbRequest.onupgradeneeded = (event) => {
            const db = (event.target as IDBOpenDBRequest).result;

            // Create stores if they don't exist
            if (!db.objectStoreNames.contains("FileMetadata")) {
                const metadataStore = db.createObjectStore("FileMetadata", { keyPath: "filename" });
                metadataStore.createIndex("filename", "filename", { unique: true });
            }

            if (!db.objectStoreNames.contains("DataChunks")) {
                const chunksStore = db.createObjectStore("DataChunks", {
                    keyPath: ["filename", "chunkIndex"]
                });
                chunksStore.createIndex("byFilename", "filename", { unique: false });
            }
        };
    });
};