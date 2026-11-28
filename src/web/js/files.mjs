export const ENCODINGS = ['', 'windows-1250', 'iso-8859-2', 'windows-1252', 'windows-1251', 'windows-874', 'shift_jis', 'euc-kr', 'gbk', 'big5'];
export const SUBTITLE_EXT = /\.(srt|ass|ssa|vtt)$/i;

export function decode(bytes, fallbackEncoding) {
  if (bytes[0] === 0xFF && bytes[1] === 0xFE) return new TextDecoder('utf-16le').decode(bytes);
  if (bytes[0] === 0xFE && bytes[1] === 0xFF) return new TextDecoder('utf-16be').decode(bytes);
  try {
    return new TextDecoder('utf-8', {fatal: true}).decode(bytes);
  } catch (e) {
    if (!fallbackEncoding) throw e;
    return new TextDecoder(fallbackEncoding).decode(bytes);
  }
}

const withBom = text => '﻿' + text.replace(/^﻿/, '');

export function outputName(name, suffix) {
  return name.replace(/(\.[^.]+)$/, ext => suffix + ext);
}

export function download(name, content) {
  const blob = content instanceof Blob ? content : new Blob([withBom(content)], {type: 'text/plain;charset=utf-8'});
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function crc32(bytes) {
  let c = 0xffffffff;
  for (const b of bytes) {
    c ^= b;
    for (let i = 0; i < 8; i++) c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
  }
  return (c ^ 0xffffffff) >>> 0;
}

export function zip(entries) {
  const enc = new TextEncoder();
  const parts = [];
  const central = [];
  const used = new Set();
  let offset = 0;
  let centralSize = 0;
  for (const entry of entries) {
    let name = entry.name.replace(/[\\/]/g, '_');
    let n = 2;
    while (used.has(name.toLowerCase())) name = entry.name.replace(/(\.[^.]+)$/, ext => `_${n++}${ext}`);
    used.add(name.toLowerCase());
    const nameBytes = enc.encode(name);
    const data = enc.encode(withBom(entry.text));
    const crc = crc32(data);

    const local = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0x800, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, data.length, true);
    lv.setUint32(22, data.length, true);
    lv.setUint16(26, nameBytes.length, true);
    local.set(nameBytes, 30);
    parts.push(local, data);

    const dir = new Uint8Array(46 + nameBytes.length);
    const dv = new DataView(dir.buffer);
    dv.setUint32(0, 0x02014b50, true);
    dv.setUint16(4, 20, true);
    dv.setUint16(6, 20, true);
    dv.setUint16(8, 0x800, true);
    dv.setUint32(16, crc, true);
    dv.setUint32(20, data.length, true);
    dv.setUint32(24, data.length, true);
    dv.setUint16(28, nameBytes.length, true);
    dv.setUint32(42, offset, true);
    dir.set(nameBytes, 46);
    central.push(dir);

    centralSize += dir.length;
    offset += local.length + data.length;
  }
  const end = new Uint8Array(22);
  const ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);
  return new Blob([...parts, ...central, end], {type: 'application/zip'});
}
