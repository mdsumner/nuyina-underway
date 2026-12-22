// geotiff.js 2.1 has no ZSTD decoder (TIFF compression 50000): register one
// from the Parquet decompressors. BaseDecoder applies the predictor after
// decodeBlock. Imported by each module that reads ZSTD COGs.
import { compressors } from 'hyparquet-compressors';
import { addDecoder, BaseDecoder } from 'geotiff';

class ZstdDecoder extends BaseDecoder {
  decodeBlock(buffer) {
    const u = compressors.ZSTD(new Uint8Array(buffer));
    return u.byteOffset === 0 && u.byteLength === u.buffer.byteLength ? u.buffer : u.slice().buffer;
  }
}
addDecoder(50000, () => ZstdDecoder);

// bytes of the tiles of an image under a window of rows [r0, r1) and columns [c0, c1)
export function tileBytes(img, c0, r0, c1, r1) {
  const fd = img.fileDirectory, counts = fd.TileByteCounts, tw = fd.TileWidth, th = fd.TileLength;
  if (!counts || !tw || !th) return 0;
  const across = Math.ceil(img.getWidth() / tw);
  let bytes = 0;
  for (let tr = Math.floor(r0 / th); tr <= Math.floor((r1 - 1) / th); tr++) {
    for (let tc = Math.floor(c0 / tw); tc <= Math.floor((c1 - 1) / tw); tc++) bytes += counts[tr * across + tc] || 0;
  }
  return bytes;
}
