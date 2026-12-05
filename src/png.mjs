// Minimal native PNG codec for the Bit Slip 10x3 plates.
// The browser app renders plates on canvas; the Node job runner needs to
// write the same native PNGs and decode them back to run the existing
// plate.inspect() photo check without a canvas dependency.
import {deflateSync, inflateSync} from 'node:zlib';

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const typeBuffer = Buffer.from(type, 'ascii');
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuffer, data])), 0);
  return Buffer.concat([length, typeBuffer, data, crc]);
}

/**
 * Encode RGBA pixels (length width*height*4) as an 8-bit RGBA PNG with
 * filter type 0 per scanline. Returns a Buffer.
 */
export function encodePNG(width, height, rgba) {
  const expected = width * height * 4;
  if (!rgba || rgba.length < expected) throw new RangeError('PNG pixel data too short');
  const stride = width * 4;
  const raw = Buffer.alloc(height * (stride + 1));
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * (stride + 1);
    raw[rowStart] = 0; // None filter
    Buffer.from(rgba.slice(y * stride, y * stride + stride)).copy(raw, rowStart + 1);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type RGBA
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace
  return Buffer.concat([
    PNG_SIGNATURE,
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, {level: 9})),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function unfilterScanline(filter, line, previous, bytesPerPixel) {
  const out = Buffer.alloc(line.length);
  switch (filter) {
    case 0:
      line.copy(out);
      break;
    case 1: // Sub
      for (let i = 0; i < line.length; i += 1) {
        const left = i >= bytesPerPixel ? out[i - bytesPerPixel] : 0;
        out[i] = (line[i] + left) & 0xff;
      }
      break;
    case 2: // Up
      for (let i = 0; i < line.length; i += 1) out[i] = (line[i] + previous[i]) & 0xff;
      break;
    case 3: // Average
      for (let i = 0; i < line.length; i += 1) {
        const left = i >= bytesPerPixel ? out[i - bytesPerPixel] : 0;
        out[i] = (line[i] + Math.floor((left + previous[i]) / 2)) & 0xff;
      }
      break;
    case 4: { // Paeth
      for (let i = 0; i < line.length; i += 1) {
        const left = i >= bytesPerPixel ? out[i - bytesPerPixel] : 0;
        const up = previous[i];
        const upLeft = i >= bytesPerPixel ? previous[i - bytesPerPixel] : 0;
        const p = left + up - upLeft;
        const pa = Math.abs(p - left);
        const pb = Math.abs(p - up);
        const pc = Math.abs(p - upLeft);
        const predictor = pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft;
        out[i] = (line[i] + predictor) & 0xff;
      }
      break;
    }
    default:
      throw new RangeError(`Unsupported PNG filter ${filter}`);
  }
  return out;
}

/** Decode an 8-bit RGBA PNG produced (or exported) by the bench. */
export function decodePNG(buffer) {
  const input = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
  if (!input.subarray(0, 8).equals(PNG_SIGNATURE)) throw new RangeError('Not a PNG file');
  let offset = 8;
  let width = 0;
  let height = 0;
  let colorType = 6;
  const idat = [];
  while (offset < input.length) {
    const length = input.readUInt32BE(offset);
    const type = input.toString('ascii', offset + 4, offset + 8);
    const data = input.subarray(offset + 8, offset + 8 + length);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      colorType = data[9];
    } else if (type === 'IDAT') {
      idat.push(data);
    } else if (type === 'IEND') {
      break;
    }
    offset += 12 + length;
  }
  if (colorType !== 6) throw new RangeError(`Only RGBA PNG plates are supported (color type ${colorType})`);
  const raw = inflateSync(Buffer.concat(idat));
  const bytesPerPixel = 4;
  const stride = width * bytesPerPixel;
  const pixels = Buffer.alloc(height * stride);
  let pos = 0;
  let previous = Buffer.alloc(stride);
  for (let y = 0; y < height; y += 1) {
    const filter = raw[pos];
    pos += 1;
    const line = raw.subarray(pos, pos + stride);
    pos += stride;
    const unfiltered = unfilterScanline(filter, line, previous, bytesPerPixel);
    unfiltered.copy(pixels, y * stride);
    previous = unfiltered;
  }
  return {width, height, data: new Uint8Array(pixels)};
}
