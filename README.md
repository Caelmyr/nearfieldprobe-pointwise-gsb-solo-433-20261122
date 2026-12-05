# Bit Slip

Serve this directory over HTTP and open `index.html`. The source punch has eight positions and one disabled sample gate. Advance the original clock one position at a time. At the gate the physical clock advances and the receiver gains no bit. The receiver shows only its compact stream and the parity of the source. Its candidate list groups repeated ways of deleting a bit from the same word.

Tape A loses clock 3 of `10010101`. Tape B loses clock 5 of `10100101`. Each yields the even stream `1010101` with five compatible source words. The weighted scale reads the original sum of the one-based positions of its 1s, modulo 9. Its readings 1 and 0 pick the source words but leave two possible deleted positions. Copy the physical clock one recorded tick at a time for the full trace of the original scan. This copy independently shows its missing sample.

The native PNGs are 10 × 3. Receiver row 0, columns 0 onward, contains actual compact received bits. Receiver row 1, column 0 contains parity once read. Clock row 0 contains copied samples in their physical positions, including an opaque rust mark for a lost bit. Clock row 1 contains a purple mark in the column of the weighted reading once measured. All other pixels are pale paper. Blue and green are 0 and 1. A transparent pixel during original verification means that part of the evidence is still missing.

Archive any stage and verify or download its separate originals. Save Shift keeps the mounted tape, real actions and archived frames. Run `node --test` to check fixture mechanics and export handling.

## Press table (压合台) — Bit Slip A positioning tape

The real Tape A (`10010101`, loss gate clock 3) is also the positioning tape for the press table. Pattern bit `1` is a physically punched open hole, so A's original holes are `{1,4,6,8}` and its closed cells are `{2,3,5,7}`; the on-site stop block in the jobs sits on hole 6 (an original hole). Each two-pin clamp is independently set to span **2** or **5** cell steps. A clamp needs both pins in open, unblocked holes at the chosen distance; several clamps may be down together only when no hole is shared.

The extension is a same-engine, no-dependency addition:

- `src/press.mjs` — hole/punch rules, clamp validation (`HOLE_NOT_OPEN`, `HOLE_BLOCKED`, `SHARED_HOLE`, spacing codes), exact maximum matching, all ≤2-punch supplements, the stated dominance selector (fewer punches with no lower worst-block guarantee, or higher guarantee with no more punches), append-only work orders with save/reopen/resume, and the downstream fixed-spacing evaluator (`release` / `reject` / `pending`).
- `src/png.mjs` — dependency-free 10×3 PNG encode/decode so the Node runners write the same native plates the browser verifies.
- `src/code.mjs` — the old bench tape-code scanner (`BSLIP/A/10010101/G3`).
- `index.html` + `src/press-app.mjs` + `style.css` — the live press workbench panel (plan table, eight-cell hole map, clamp row editor, visible rejection reasons, save/open work orders, Custom punch readback plates, downstream trials). The original four bench sections and their handlers are unchanged; a scan-code row now drives the original loader.
- `scripts/run-press-jobs.mjs` and `scripts/run-downstream.mjs` — execute the whole requested workflow for real and write hash-manifested evidence under `jobs/`.

Reproduce the delivered run:

```bash
node --test                                   # 53 tests (30 original + 23 press)
node scripts/run-press-jobs.mjs --reset       # original A scan + WO-A-01 + alternative P={3} + WO-A-02 checkpoint/resume + readbacks + handoff
node scripts/run-downstream.mjs --reset       # handoff hash check + fixed span 2/5 trials + missing-measurement hold
```

Key outcomes of the delivered run (full narrative and evidence index: `jobs/REPORT.md`):

- **WO-A-01 (≥1 clamp, block 6)** adopts one new punch at cell **2** (`11010101`): clamp `(2,4)` span 2 installs and presses; a prior over-subscribed row `(2,4)+(4,6)` is visibly rejected for shared hole 4 plus blocked hole 6.
- **Alternative WO-A-ALT-01** punches cell **3** (`10110101`): the mixed row `(1,3)d2 + (3,8)d5` is rejected for sharing hole 3 (the visible two-pins-one-hole case); the single span-5 clamp `(3,8)` then presses.
- **WO-A-02 (hard line ≥2, ≤2 punches)** has the unique solution punches **{2,3}** (`11110101`): the first punch is saved to `jobs/03-wo-a02-two-clamps/checkpoints/`, reopened and resumed; the signed row is `(2,4)d2 + (3,8)d5`.
- Both phase-1 specimens read back as original-bench **Custom punch** clock plates (gate-3 pass plus a gate-7 second pass that reads the missed clock 3 truthfully; all plates pass `inspect`).
- Downstream on the same WO-A-02 tape with block 6 and two clamps required: fixed **span 2** releases with `(1,3)+(2,4)` and really presses; fixed **span 5** rejects `INSUFFICIENT_CLAMPS` (only `(3,8)` legal); a run with missing spacing measurement is held `pending`. Downstream writes only `jobs/downstream/` and never overwrites signed upstream orders.
