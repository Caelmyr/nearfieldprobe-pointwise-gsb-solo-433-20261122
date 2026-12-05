# Bit Slip

Serve this directory over HTTP and open `index.html`. The source punch has eight positions and one disabled sample gate. Advance the original clock one position at a time. At the gate the physical clock advances and the receiver gains no bit. The receiver shows only its compact stream and the parity of the source. Its candidate list groups repeated ways of deleting a bit from the same word.

Tape A loses clock 3 of `10010101`. Tape B loses clock 5 of `10100101`. Each yields the even stream `1010101` with five compatible source words. The weighted scale reads the original sum of the one-based positions of its 1s, modulo 9. Its readings 1 and 0 pick the source words but leave two possible deleted positions. Copy the physical clock one recorded tick at a time for the full trace of the original scan. This copy independently shows its missing sample.

The native PNGs are 10 × 3. Receiver row 0, columns 0 onward, contains actual compact received bits. Receiver row 1, column 0 contains parity once read. Clock row 0 contains copied samples in their physical positions, including an opaque rust mark for a lost bit. Clock row 1 contains a purple mark in the column of the weighted reading once measured. All other pixels are pale paper. Blue and green are 0 and 1. A transparent pixel during original verification means that part of the evidence is still missing.

Archive any stage and verify or download its separate originals. Save Shift keeps the mounted tape, real actions and archived frames. Run `node --test` to check fixture mechanics and export handling.

## Duty handover desk

The handover desk starts only from the old receiver original and its receipt: stream `1010101` with an even source. Opening a handover really mounts and scans both factory tapes once each — tape A `10010101` with the clock-3 gate, tape B `10100101` with the clock-5 gate. A gate is a real clock advance that adds nothing to the receiver buffer; a genuinely scanned zero still adds one bit. Selecting a use, running a preview, computing candidates, or typing a lesson tape name can never replace a real scan or a signed source.

The desk always shows the five actually compatible even source words recovered from the receipt, with every possible dropped clock for each:

- `01010101` · clock 1
- `10010101` · clocks 2, 3
- `10100101` · clocks 4, 5
- `10101001` · clocks 6, 7
- `10101010` · clock 8

**Quick acceptance** (by the eighth real clock) archives the five compatible even sources plus the original receipt; it never signs a unique physical clock. The unique word needs the first slow check — the weighted scale, sum of the one-based positions of the source's 1s modulo 9. Tape A really reads 1 and tape B really reads 0; each narrows the receipt to one word while still allowing two dropped clocks (2/3 for A, 4/5 for B). Signing the physical position additionally requires the second slow check: replaying all eight already-occurred clock positions one at a time, after which the single unsampled cell is proven to be clock 3 or 5. Glancing at an empty cell, replaying only part of the trace, or seeing the recovered unique word never signs a unique physical clock. Wrong mounting, acting early, or switching tapes updates the eligibility without erasing earlier real records. A handover can be saved and reopened mid-way; the reopen replays the same original clock and the same replayed points and refuses forged samples.

### Handover PNGs

Each handover emits two independently replaceable native 10×3 RGBA PNGs. The receiver plate keeps the original layout: row 0 columns 0–6 are the seven real received points, row 1 column 0 is the source's even parity. The clock plate has the eight original clock positions across row 0, using the bench's opaque rust for the unsampled cell, and row 1 carries the purple weighted mod-9 point once measured. Blue is 0, green is 1; any transparent pixel means that part of the evidence is still missing and is reported as awaiting proof, never as agreement.

Row 2 columns 6–9 of each plate encode the four-byte shift number. The ink is self-describing: red and green channels are multiples of 17, blue is fixed at 46 (a value no bench ink uses). Both plates can be read independently and both carry the shift number, so a same-value plate from another shift, a swapped role, a wrong physical clock, or an altered reading is rejected with its own reason. Quick acceptance verifies the receiver plate only; exact sign-out requires both plates. See `demo/` for a live browser run covering genuine A and B plates, a same-value wrong-shift plate, a role swap, a wrong-clock plate, one transparent missing-proof case, and reopen.

