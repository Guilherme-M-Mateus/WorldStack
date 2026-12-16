/** Read dimensions without decoding pixels or requiring a browser. */
export function imageSize(bytes: Uint8Array): { width: number; height: number } | null {
  const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const has = (at: number, text: string) => [...text].every((c, i) => bytes[at + i] === c.charCodeAt(0));
  const size = (width: number, height: number) => width && height ? { width, height } : null;
  const n = bytes.length;
  if (n >= 24 && has(0, '\x89PNG\r\n\x1a\n') && has(12, 'IHDR'))
    return size(data.getUint32(16), data.getUint32(20));
  if (n >= 10 && (has(0, 'GIF87a') || has(0, 'GIF89a')))
    return size(data.getUint16(6, true), data.getUint16(8, true));
  if (has(0, 'RIFF') && has(8, 'WEBP')) {
    if (n >= 30 && has(12, 'VP8 ') && has(23, '\x9d\x01\x2a'))
      return size(data.getUint16(26, true) & 0x3fff, data.getUint16(28, true) & 0x3fff);
    if (n >= 25 && has(12, 'VP8L') && bytes[20] === 0x2f) {
      const bits = data.getUint32(21, true);
      return size(1 + (bits & 0x3fff), 1 + ((bits >>> 14) & 0x3fff));
    }
    if (n >= 30 && has(12, 'VP8X')) {
      const u24 = (i: number) => data.getUint16(i, true) + bytes[i + 2]! * 65536;
      return size(1 + u24(24), 1 + u24(27));
    }
  }
  if (has(0, '\xff\xd8')) {
    let i = 2;
    while (bytes[i] === 0xff) {
      while (bytes[i] === 0xff) i++;
      const marker = bytes[i++];
      if (!marker || marker === 0xda || marker === 0xd9) break;
      if (marker === 1 || (marker >= 0xd0 && marker <= 0xd8)) continue;
      if (i + 2 > n) break;
      const length = data.getUint16(i);
      if (length < 2) break;
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker))
        return length >= 7 && i + 7 <= n ? size(data.getUint16(i + 5), data.getUint16(i + 3)) : null;
      i += length;
    }
  }
  return null;
}
