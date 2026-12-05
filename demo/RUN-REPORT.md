# Bit Slip handover adjudication — live browser run

- **A genuine receiver plate** → ACCEPTED [agrees] Receiver plate agrees; quick acceptance is supported.
- **A genuine clock plate** → ACCEPTED [agrees] Clock plate agrees with the full physical replay.
- **Same-value plate from another shift** → REJECTED [shift] Plate shift B17E0002 does not belong to shift A17E0001.
- **Clock plate offered in receiver role** → REJECTED [contradiction] Pixel r0c2 contradicts the recorded original.
- **Tape B clock 5 plate judged against tape A handover** → REJECTED [shift] Plate shift B17E0002 does not belong to shift A17E0001.
- **Same shift number carrying the wrong physical clock (5 vs 3)** → REJECTED [contradiction] Pixel r0c2 contradicts the recorded original.
- **Altered reading pixel** → REJECTED [contradiction] Pixel r0c0 contradicts the recorded original.
- **Transparent gap where proof is owed** → REJECTED [transparent] Awaiting original pixels at r0c0.
- **Partial replay plate (no full second scan)** → REJECTED [transparent] Awaiting original pixels at r0c3, r0c4, r0c5, r0c6, r0c7.
- **Mid-shift save and reopen on the same original** → ACCEPTED [reopen] replayed 8/8 after reopen, signed clock 3

## Shift numbers read independently from each native PNG

- `shiftA-receiver-exact.png` → `A17E0001`
- `shiftA-clock-exact.png` → `A17E0001`
- `shiftB-receiver-same-values.png` → `B17E0002`

## Console errors

none
