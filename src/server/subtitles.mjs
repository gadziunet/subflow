const TIMING = /^\s*(?:\d{2,}:)?\d{2}:\d{2}[,.]\d{3}\s+-->\s+/;
const VTT_BLOCK = /^(NOTE(?:\s|$)|STYLE\s*$|REGION\s*$)/;

export function parse(text, ext) {
  const lines = text.split(/(\r\n|\n|\r)/);
  const slots = [];
  const add = (i, start = 0) => {
    const value = lines[i].slice(start);
    if (value.trim()) slots.push({i, start, value});
  };

  if (ext === 'ass' || ext === 'ssa') {
    let events = false;
    let fields = [];
    for (let i = 0; i < lines.length; i += 2) {
      const line = lines[i];
      if (/^\s*\[.*\]/.test(line)) {
        events = /^\s*\[Events\]/i.test(line);
        fields = [];
      }
      if (!events) continue;
      if (/^\s*Format:/i.test(line)) {
        fields = line.split(':')[1].split(',').map(x => x.trim().toLowerCase());
      }
      if (/^\s*Dialogue:/i.test(line)) {
        if (!fields.length || fields.at(-1) !== 'text') throw Error('Unsupported ASS/SSA event format');
        let pos = line.indexOf(':') + 1;
        for (let j = 1; j < fields.length; j++) {
          pos = line.indexOf(',', pos) + 1;
          if (!pos) throw Error('Invalid dialogue');
        }
        add(i, pos);
      }
    }
  } else {
    let active = false;
    let skip = false;
    for (let i = 0; i < lines.length; i += 2) {
      const line = lines[i];
      if (!line.trim()) {
        active = false;
        skip = false;
        continue;
      }
      if (ext === 'vtt' && VTT_BLOCK.test(line)) {
        skip = true;
        active = false;
      }
      if (skip) continue;
      if (TIMING.test(line)) {
        active = true;
        continue;
      }
      if (active) add(i);
    }
  }

  if (!slots.length) throw Error('No supported dialogue found');
  return {lines, slots};
}

export function fragments(value) {
  return value.split(/(\{[^}]*\}|<[^>]*>|\\[Nnh])/g).map((text, i) => ({text, protected: i % 2 === 1}));
}

export function outputName(name, suffix) {
  if (/[\\/:*?"<>|\x00-\x1f]/.test(suffix) || suffix.length > 80) throw Error('Invalid suffix');
  if (!/^[^/\\\x00-\x1f]+\.(srt|ass|ssa|vtt)$/i.test(name)) throw Error('Invalid filename');
  const ext = name.match(/\.[^.]+$/)[0];
  return name.slice(0, -ext.length) + suffix + ext;
}

export function countChars(text, ext) {
  return parse(text, ext).slots.reduce((sum, slot) => sum + slot.value.length, 0);
}

async function safeTranslate(translate, texts) {
  let result;
  try {
    result = await translate(texts);
  } catch (e) {
    const badResponse = e instanceof SyntaxError || (e instanceof TypeError && e.message !== 'fetch failed');
    if (!badResponse || texts.length === 1) throw e;
  }
  if (Array.isArray(result) && result.length === texts.length && result.every(x => typeof x === 'string')) {
    return result.map(x => x.replace(/\s*[\r\n]+\s*/g, ' '));
  }
  if (texts.length === 1) throw Error('Invalid provider response');
  const half = Math.ceil(texts.length / 2);
  return [
    ...await safeTranslate(translate, texts.slice(0, half)),
    ...await safeTranslate(translate, texts.slice(half)),
  ];
}

export async function translateFile(text, ext, translate, onProgress = () => {}) {
  const {lines, slots} = parse(text, ext);
  const pieces = slots.map(slot => fragments(slot.value));
  const work = pieces.flat().filter(p => !p.protected && p.text.trim());
  let done = 0;
  for (let i = 0; i < work.length;) {
    const batch = [];
    let chars = 0;
    while (i < work.length && batch.length < 64 && (!batch.length || chars + work[i].text.length <= 4000)) {
      const piece = work[i++];
      if (piece.text.length > 4000) throw Error('Dialogue fragment too long');
      batch.push(piece);
      chars += piece.text.length;
    }
    const result = await safeTranslate(translate, batch.map(p => p.text));
    batch.forEach((piece, j) => {
      piece.text = result[j];
    });
    done += batch.length;
    onProgress(done / work.length);
  }
  slots.forEach((slot, i) => {
    lines[slot.i] = lines[slot.i].slice(0, slot.start) + pieces[i].map(p => p.text).join('');
  });
  return lines.join('');
}
