# NPG Lite EMG Band · BLE acquisition

The Band samples each active signal channel at a nominal 500 SPS and reads a separate 100 Hz XYZ sensor when present. Battery measurements do not count as signal channels. A four-second display therefore has 2,000 signal positions and 400 motion positions. Changing display duration never changes acquisition.

## Compatibility and startup

The Band defaults to +12 dBm TX and requests a 3-second BLE supervision timeout.
The central negotiates the actual timeout. This is not a three-second plotting delay.

Keep the original service and control UUIDs and legacy `START` and `STOP`. Each legacy notification contains one or more complete rows. Every row starts with its own one-byte counter (modulo 256), followed by big-endian words. Signal and XYZ counters advance independently. Subscribe before starting. If no INFO exists, new Web uses the existing discovery path. If INFO exists but fails validation, stop setup rather than guessing.

`ccda99dc-7cc6-458e-ab71-55c54d749303` returns 20 bytes. Review label v0.1 does not change the INFO wire version (1). Metadata words are little-endian.

| Offset | Meaning |
|---|---|
| 0–3 | ASCII CH, version 1, flags: bit 0 motion available, bit 4 running |
| 4–7 | Band profile 2, configuration revision 1 (two u16s) |
| 8–11 | per-channel SPS, XYZ Hz or 0 (two u16s) |
| 12–13 | 12 valid ADC bits, encoding 2 (unsigned BE words) |
| 14–17 | present and active masks, both 7 or both 63 |
| 18–19 | CRC-16/CCITT-FALSE over bytes 0–17, init 0xffff, polynomial 0x1021 |

## Opt-in Band binding

This is a BLE-specific implementation of the v0.2 design ideas, not a universal framed transport. Read `ccda99dc-7cc6-458e-ab71-55c54d749307` once while idle. Absent or ASCII `CDP1` selects the original notifications. `CDP2` selects the following path. Unexpected content or a failed read aborts. A 6-channel row needs ATT MTU 26; the firmware offers legacy mode below that. Three channels fit MTU 23. Fit does not imply sustained throughput.

Subscribe to 9307 and send `START2 <tag>` (decimal 1–255, no leading zeros) on control. Await a matching start status before accepting samples. No second START after an ambiguous timeout. Each notification is one frame. Byte 0 is type, byte 1 the session tag, offsets 2 and 6 are unsigned 32-bit LE sequence and device microseconds, byte 10 contains flags. For data, the sequence and time refer to the first row. Sequence wraps independently per stream. A tag is a stale-session guard, not authentication.

- Type 1: from byte 11, whole rows of 3 or 6 unsigned big-endian ADC words in channel order.
- Type 2: whole rows of signed big-endian X, Y, Z int16 values.
- Type 3: 19 bytes. All multibyte fields are little-endian. Sequence is next signal row. Offset 11: next XYZ sequence (u32). Offsets 15 and 17: saturating dropped signal/XYZ counts (u16). Sent on start, periodically and at recording boundaries. No recurring diagnostic reads.
- Flag bits: 0 discontinuity, 1 estimated timing, 2 unknown hardware loss, 3 reserved for terminal status, 4 start, 5 recording boundary. The Web decoder can mark a detected sequence gap on the first stored row. A periodic status can legitimately be ahead of delivered data.

`MARK <tag>` asks for a recording boundary without stopping acquisition. The loop snapshots both producer counts and queued prefixes when it observes the request, even without BLE credits. It sends those prefixes, including partial batches, then the boundary status before any newer rows. A local notification submission is not a client acknowledgement. Hardware loss stays flagged for the rest of this START2 session; reconnect to establish a fresh baseline. Type 3 drop counts reset on START2; Link Health remains cumulative since boot. Web checks both sequence totals; missing status, interrupted transport, detected loss or a failed write prevents normal export. The boundary covers rows assembled by firmware, not still-unread sensor FIFO or DMA conversions. A recording starts on received rows, not at a hardware trigger. Legacy firmware cannot certify its queue tail.

## Recording and clocks

Negotiated sessions preserve pre-filter device ADC codes (including any on-device rescaling), not calibrated microvolts. Timed CSV adds Sequence, Device_us and Flags after Counter. Interpret Device_us modulo 2^32. Signal time is estimated from the nominal scan period and DMA start; XYZ time is estimated from FIFO reads. Neither is proof of physical synchronization. Treat hardware overflow as unknown loss, not a measured gap duration. ZIP contains acquisition metadata; single CSV does not include a full settings header. Normal combined ZIP is limited to 256 MiB of CSV input; use individual CSV downloads for larger complete captures. Recovery exports can contain partial data and must not be treated as complete recordings.

## Suggested verification steps

Use equivalent methods as appropriate. Test old and new clients against both firmware generations. Check 3CH, 6CH, unavailable IMU, power cycle, repeated START/STOP, MTU negotiation, slow consumers, missing notifications and a recording stopped during backlog. Compare stored and exported counts, channel order and timing with a known input. Verify calibrated battery readings and low-voltage behavior with appropriate bench equipment. Failed calibration prevents streaming. Keep electrode leads disconnected during USB programming or charging and use battery power for on-body work. Never bypass battery protection.
