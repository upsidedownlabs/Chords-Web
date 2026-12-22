// The filename is the storage key. Only split its display into a flexible stem
// and fixed suffix, including both historical placements of a duplicate index.
export function splitRecordingName(name: string): [string, string] {
    const suffix = name.match(/(?:-\d{8}-\d{6}(?:-\d{3})?(?:-\d+)?)?(?:-Accel(?:-\d+)?)?\.csv$/i)?.[0] ?? '';
    return [name.slice(0, name.length - suffix.length), suffix];
}
