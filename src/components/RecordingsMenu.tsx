import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { Download, FileArchive, Trash2 } from 'lucide-react';
import { splitRecordingName } from './recordingName';
import { Button } from './ui/button';
import { Popover, PopoverContent, PopoverTrigger } from './ui/popover';
import { Tip } from './ui/tip';

export type RecordingEntry = { filename: string; motion: boolean; incomplete: boolean };
type Props = {
    recording: boolean;
    list: () => Promise<RecordingEntry[] | undefined>;
    width: (name: string) => Promise<number | undefined>;
    download: (name?: string, mode?: 'all' | 'selection' | 'recovery', channels?: number[]) => Promise<boolean | undefined>;
    remove: (name?: string) => Promise<boolean>;
};

function RecordingName({ name }: { name: string }) {
    const [stem, suffix] = splitRecordingName(name);
    return (
        <p title={name} className="flex min-w-0 items-baseline whitespace-nowrap text-[13px] font-normal text-foreground leading-5">
            <span className="min-w-0 truncate">{stem}</span>
            <span className="shrink-0">{suffix}</span>
        </p>
    );
}

export default function RecordingsMenu({ recording, list, width, download, remove }: Props) {
    const [files, setFiles] = useState<RecordingEntry[]>([]);
    const [notice, setNotice] = useState('');
    const [busy, setBusy] = useState(false);
    const [failed, setFailed] = useState(false);
    const [picker, setPicker] = useState<{ name: string; options: number[] }>();
    const [selected, setSelected] = useState<number[]>([]);
    const [deleting, setDeleting] = useState<{ name?: string }>();
    const generation = useRef(0);
    const [opened, setOpened] = useState(false);
    const [revision, setRevision] = useState(0);
    const refreshed = useRef(0);
    const incomplete = files.some(f => f.incomplete);

    // A reply from a closed popover must not replace a later selection.
    const run = async <T,>(request: () => Promise<T>, apply?: (result: T) => void) => {
        const id = ++generation.current;
        setBusy(true);
        try {
            const result = await request();
            if (id === generation.current) apply?.(result);
        } finally {
            if (id === generation.current) setBusy(false);
        }
    };
    const refresh = () => run(list, entries => {
        setFailed(!entries);
        setFiles(entries ?? []);
    });
    const reset = () => { setPicker(undefined); setSelected([]); setDeleting(undefined); };
    const choose = (name: string) => run(() => width(name), count => {
        if (!count) return;
        const options = Array.from({ length: count }, (_, i) => i + 1);
        setPicker({ name, options });
        setSelected(options);
    });
    // A remote commit can arrive during the initial list request or a picker.
    // Defer refresh rather than cancelling the in-flight user action.
    const reload = useEffectEvent(refresh);
    useEffect(() => {
        if (!opened) return;
        const changed = () => setRevision(n => n + 1);
        const channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel('ChordsRecordings:changed') : null;
        channel?.addEventListener('message', changed);
        window.addEventListener('focus', changed);
        return () => { channel?.close(); window.removeEventListener('focus', changed); };
    }, [opened]);
    useEffect(() => {
        if (!opened || busy || picker || deleting || refreshed.current === revision) return;
        refreshed.current = revision;
        void reload();
    }, [opened, busy, picker, deleting, revision]);
    return (
        <Popover onOpenChange={open => {
            setOpened(open);
            generation.current++;
            reset(); setNotice(''); setBusy(false); setFailed(false); setFiles([]);
            if (open) setRevision(n => n + 1);
        }}>
            {/* aria-disabled, not disabled: a disabled button gets no hover, so its
                tooltip couldn't say why. The click is blocked while recording. */}
            <Tip label={recording ? 'Stop recording to manage files' : 'Recordings'}>
            <PopoverTrigger asChild>
                <Button className="rounded-lg px-3 aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
                    aria-disabled={recording || undefined} aria-label="Recordings"
                    aria-description={recording ? 'Stop recording to manage files' : undefined}
                    onClick={(e) => { if (recording) e.preventDefault(); }}>
                    <FileArchive size={16} /><span className="hidden min-[1230px]:inline ml-1.5">Recordings</span>
                </Button>
            </PopoverTrigger>
            </Tip>
            <PopoverContent aria-label="Recordings" collisionPadding={12} side="top" sideOffset={12}
                className="w-[min(27rem,calc(100vw-24px))] max-h-[var(--radix-popover-content-available-height)] overflow-y-auto space-y-3 rounded-md p-3 sm:p-4">
                {picker ? <>
                    <h3 className="font-semibold">Choose channels</h3>
                    <RecordingName name={picker.name} />
                    <div className="flex items-center justify-between">
                        <span aria-live="polite" className="text-sm">{selected.length} of {picker.options.length} selected</span>
                        <Button variant="ghost" size="sm" onClick={() => setSelected(selected.length === picker.options.length ? [] : picker.options)}>
                            {selected.length === picker.options.length ? 'Clear all' : 'Select all'}
                        </Button>
                    </div>
                    <fieldset disabled={busy} className="grid grid-cols-3 sm:grid-cols-4 gap-2">
                        <legend className="sr-only">Recorded signal channels</legend>
                        {picker.options.map(n => <label key={n} className="flex cursor-pointer items-center justify-center rounded-lg border gap-1.5 py-2 text-sm has-[:checked]:bg-accent">
                            <input type="checkbox" checked={selected.includes(n)} onChange={e => {
                                const checked = e.target.checked;
                                setSelected(prev => checked ? [...prev, n].sort((a,b) => a-b) : prev.filter(v => v !== n));
                            }} />CH{n}
                        </label>)}
                    </fieldset>
                    <p className="text-xs text-muted-foreground">Your saved recording and live plot won’t change.</p>
                    <div className="flex gap-2 justify-end">
                        <Button variant="outline" disabled={busy} onClick={reset}>Cancel</Button>
                        <Button disabled={busy || !selected.length} onClick={() => run(() => download(picker.name, 'selection', selected), ok => { if (ok) reset(); })}>
                            <Download size={16} className="mr-1.5" /> Download CSV
                        </Button>
                    </div>
                </> : deleting ? <>
                    <h3 className="font-semibold">{deleting.name ? 'Delete this file?' : 'Delete all recordings?'}</h3>
                    {deleting.name && <p className="break-all text-sm">{deleting.name}</p>}
                    <p className="text-sm text-muted-foreground">This removes {deleting.name ? 'the file' : 'all saved files'} from this browser. This cannot be undone.</p>
                    <div className="flex gap-2 justify-end">
                        <Button variant="outline" disabled={busy} onClick={reset}>Cancel</Button>
                        <Button variant="destructive" disabled={busy} onClick={() => run(() => remove(deleting.name), ok => {
                            if (ok) {
                                setFiles(prev => prev.filter(f => deleting.name && f.filename !== deleting.name));
                                setNotice(deleting.name ? 'File deleted.' : 'All recordings deleted.');
                                reset();
                            }
                        })}>Confirm deletion</Button>
                    </div>
                </> : <>
                    <div className="flex items-center justify-between gap-2">
                        <h3 className="font-semibold">Recordings</h3>
                        <span role="status" className="text-xs text-muted-foreground">{notice}</span>
                    </div>
                    {failed ? <Button variant="outline" onClick={refresh}>Retry loading recordings</Button> :
                        !files.length && <p className="text-sm text-muted-foreground" role="status">{busy ? 'Loading recordings…' : 'No recordings saved in this browser.'}</p>}
                    {files.map(({filename, motion, incomplete: partial}) => <div key={filename} className="border-t pt-3 space-y-2.5 min-w-0">
                        <RecordingName name={filename} />
                        <div className="flex items-center gap-2 flex-wrap">
                            {partial ? <span className="text-sm text-muted-foreground">Incomplete · use recovery ZIP</span> : <>
                                <Button size="sm" disabled={busy} aria-label={`Download ${motion ? 'XYZ' : 'full'} CSV for ${filename}`} onClick={() => run(() => download(filename))}>
                                    <Download size={16} className="mr-1.5" />{motion ? 'XYZ CSV' : 'Full CSV'}
                                </Button>
                                {!motion && <Button size="sm" disabled={busy} variant="outline" aria-label={`Choose channels for ${filename}`} onClick={() => choose(filename)}>Choose channels…</Button>}
                            </>}
                            <Button variant="ghost" size="icon" disabled={busy} className="ml-auto" aria-label={`Delete ${filename}`} title="Delete file" onClick={() => setDeleting({name:filename})}><Trash2 size={16}/></Button>
                        </div>
                    </div>)}
                    {!!files.length && <div className="flex items-center justify-between gap-2 border-t pt-3 flex-wrap">
                        {!incomplete && <Button size="sm" disabled={busy} onClick={() => run(() => download())}>Download all (ZIP)</Button>}
                        <Button variant="ghost" size="sm" disabled={busy} className="text-red-700 dark:text-red-400" onClick={() => setDeleting({})}>Delete all</Button>
                    </div>}
                    <details open={incomplete || failed} className="text-sm">
                        <summary className="cursor-pointer text-muted-foreground">Recover incomplete recordings</summary>
                        <p className="text-xs my-2">Export readable data without changing saved files. Some samples may be missing.</p>
                        <Button size="sm" variant="outline" disabled={busy} onClick={() => run(() => download(undefined,'recovery'))}>Download recovery ZIP</Button>
                    </details>
                </>}
            </PopoverContent>
        </Popover>
    );
}
