# Bit Slip

Serve this directory over HTTP and open `index.html`. The source punch has eight positions and one disabled sample gate. Advance the original clock one position at a time. At the gate the physical clock advances and the receiver gains no bit. The receiver shows only its compact stream and the parity of the source. Its candidate list groups repeated ways of deleting a bit from the same word.

Tape A loses clock 3 of `10010101`. Tape B loses clock 5 of `10100101`. Each yields the even stream `1010101` with five compatible source words. The weighted scale reads the original sum of the one-based positions of its 1s, modulo 9. Its readings 1 and 0 pick the source words but leave two possible deleted positions. Copy the physical clock one recorded tick at a time for the full trace of the original scan. This copy independently shows its missing sample.

The native PNGs are 10 × 3. Receiver row 0, columns 0 onward, contains actual compact received bits. Receiver row 1, column 0 contains parity once read. Clock row 0 contains copied samples in their physical positions, including an opaque rust mark for a lost bit. Clock row 1 contains a purple mark in the column of the weighted reading once measured. All other pixels are pale paper. Blue and green are 0 and 1. A transparent pixel during original verification means that part of the evidence is still missing.

Archive any stage and verify or download its separate originals. Save Shift keeps the mounted tape, real actions and archived frames. Run `node --test` to check fixture mechanics and export handling.
