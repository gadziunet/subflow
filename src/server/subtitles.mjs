export const PARSER_VERSION = 2;

const TIMING = /^\s*(?:\d{2,}:)?\d{2}:\d{2}[,.]\d{3}\s+-->\s+/;
const VTT_BLOCK = /^(NOTE(?:\s|$)|STYLE\s*$|REGION\s*$)/;
const PLACEHOLDER = /<x(\d+)\/>/g;

function tokenize(raw, ext) {
  const tokens = [];
  if (ext === 'ass' || ext === 'ssa') {
    let drawing = false;
    for (const part of raw.split(/(\{[^}]*\}|\\[Nnh])/)) {
      if (!part) continue;
      if (/^\{[^}]*\}$/.test(part)) {
        const p = part.match(/\\p(\d+)/g);
        if (p) drawing = p.at(-1) !== '\\p0';
        tokens.push({text: part, protected: true});
      } else if (/^\\[Nnh]$/.test(part)) {
        tokens.push({text: part, protected: true});
      } else {
        tokens.push({text: part, protected: drawing});
      }
    }
  } else {
    for (const part of raw.split(/(<[^>]*>|\{\\[^}]*\}|\r\n|\n|\r)/)) {
      if (part) tokens.push({text: part, protected: /^(<[^>]*>|\{\\[^}]*\}|\r\n|\n|\r)$/.test(part)});
    }
  }
  return tokens;
}

function buildUnit(id, raw, ext, location) {
  const tokens = tokenize(raw, ext);
  const isEdge = t => t.protected || !t.text.trim();
  let first = tokens.findIndex(t => !isEdge(t));
  if (first === -1) return null;
  let last = tokens.length - 1;
  while (isEdge(tokens[last])) last--;
  const prefix = tokens.slice(0, first).map(t => t.text).join('');
  const suffix = tokens.slice(last + 1).map(t => t.text).join('');
  const placeholders = [];
  let text = '';
  let plain = '';
  for (const t of tokens.slice(first, last + 1)) {
    if (t.protected) {
      placeholders.push(t.text);
      text += `<x${placeholders.length}/>`;
    } else {
      text += t.text;
      plain += t.text;
    }
  }
  return {id, text, plain, placeholders, prefix, suffix, ext, ...location};
}

export function parse(source, ext) {
  const lines = source.split(/(\r\n|\n|\r)/);
  const units = [];
  const nextId = () => 'c' + String(units.length + 1).padStart(3, '0');
  const push = (raw, location) => {
    const unit = buildUnit(nextId(), raw, ext, location);
    if (unit) units.push(unit);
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
      if (/^\s*Format:/i.test(line)) fields = line.split(':')[1].split(',').map(x => x.trim().toLowerCase());
      if (/^\s*Dialogue:/i.test(line)) {
        if (!fields.length || fields.at(-1) !== 'text') throw Error('Unsupported ASS/SSA event format');
        let pos = line.indexOf(':') + 1;
        for (let j = 1; j < fields.length; j++) {
          pos = line.indexOf(',', pos) + 1;
          if (!pos) throw Error('Invalid dialogue');
        }
        push(line.slice(pos), {first: i, last: i, start: pos});
      }
    }
  } else {
    let skip = false;
    for (let i = 0; i < lines.length; i += 2) {
      const line = lines[i];
      if (!line.trim()) {
        skip = false;
        continue;
      }
      if (ext === 'vtt' && VTT_BLOCK.test(line)) skip = true;
      if (skip || !TIMING.test(line)) continue;
      let j = i + 2;
      while (j < lines.length && lines[j].trim() && !TIMING.test(lines[j]) && !(/^\s*\d+\s*$/.test(lines[j]) && TIMING.test(lines[j + 2] || ''))) j += 2;
      const first = i + 2;
      const last = j - 2;
      if (last >= first) push(lines.slice(first, last + 1).join(''), {first, last, start: 0});
      i = j - 2;
    }
  }

  if (!units.length) throw Error('No supported dialogue found');
  return {lines, units, ext};
}

export function normalizeTranslation(text) {
  return String(text)
    .replace(/<x(\d+)>\s*<\/x\1>/g, '<x$1/>')
    .replace(/<x(\d+)\s*\/>/g, '<x$1/>')
    .replace(/\s*[\r\n]+\s*/g, ' ');
}

export function checkTranslation(unit, text) {
  if (typeof text !== 'string') return null;
  const t = normalizeTranslation(text);
  const found = [...t.matchAll(PLACEHOLDER)].map(m => Number(m[1]));
  if (found.length !== unit.placeholders.length) return null;
  const sorted = [...found].sort((a, b) => a - b);
  if (sorted.some((n, i) => n !== i + 1)) return null;
  const rest = t.replace(PLACEHOLDER, '');
  if (!rest.trim()) return null;
  if (/<\/?[a-z][^>]*>|\{\\/i.test(rest)) return null;
  if (unit.ext && !roundTrips(unit, t) && roundTrips(unit, unit.text)) return null;
  return t;
}

// The translated dialogue must parse back into exactly the same tags, prefix and suffix as the source.
// Catches what a simple check misses: tags moved to the start or end of the line, tags in another order,
// stray "<...>" or "{...}" in the text, a literal \N in ASS, a blank line or a timing line in SRT/VTT.
function roundTrips(unit, text) {
  const body = text.replace(PLACEHOLDER, (_, n) => unit.placeholders[Number(n) - 1]);
  const raw = unit.prefix + body + unit.suffix;
  if (unit.ext !== 'ass' && unit.ext !== 'ssa') {
    const lines = raw.split(/\r\n|\n|\r/);
    if (lines.some((l, i) => (!l.trim() && i > 0 && i < lines.length - 1) || TIMING.test(l))) return false;
  }
  const again = buildUnit(unit.id, raw, unit.ext, {});
  return !!again && again.prefix === unit.prefix && again.suffix === unit.suffix &&
    again.placeholders.length === unit.placeholders.length && again.placeholders.every((p, i) => p === unit.placeholders[i]);
}

export function rebuild(parsed, translations) {
  const lines = [...parsed.lines];
  for (const unit of parsed.units) {
    const text = translations.get(unit.id);
    if (typeof text !== 'string') throw Error('Missing translation for ' + unit.id);
    const body = text.replace(PLACEHOLDER, (_, n) => unit.placeholders[Number(n) - 1]);
    const value = unit.prefix + body + unit.suffix;
    lines[unit.first] = lines[unit.first].slice(0, unit.start) + value;
    for (let k = unit.first + 1; k <= unit.last; k++) lines[k] = '';
  }
  return lines.join('');
}

export function verifyRebuilt(original, result, ext) {
  const a = parse(original, ext);
  const b = parse(result, ext);
  if (a.units.length !== b.units.length) throw Error('Translated file has a different number of dialogues');
  const skeleton = p => p.lines.filter((line, i) => i % 2 === 0 && !p.units.some(u => i >= u.first && i <= u.last)).join('\n');
  if (skeleton(a) !== skeleton(b)) throw Error('Translated file changed timings or metadata');
  const tags = p => p.units.map(u => u.placeholders.join('')).join('|');
  if (tags(a) !== tags(b)) throw Error('Translated file changed formatting tags');
}

export function countChars(text, ext) {
  return parse(text, ext).units.reduce((sum, u) => sum + u.plain.length, 0);
}

export function fragmentsOf(unit) {
  return unit.text.split(/(<x\d+\/>)/).filter(part => !/^<x\d+\/>$/.test(part));
}

export function joinFragments(unit, parts) {
  let i = 0;
  return unit.text.split(/(<x\d+\/>)/).map(part => (/^<x\d+\/>$/.test(part) ? part : parts[i++])).join('');
}

export async function translateFile(text, ext, translateTexts) {
  const parsed = parse(text, ext);
  const out = await translateTexts(parsed.units.map(u => u.text));
  const map = new Map();
  parsed.units.forEach((u, i) => {
    const ok = checkTranslation(u, out[i]);
    if (ok === null) throw Error('Invalid translation for ' + u.id);
    map.set(u.id, ok);
  });
  return rebuild(parsed, map);
}

const LANG_SUFFIX = /[._-](en|eng|english|pl|pol|polish|polski|de|ger|deu|fr|fre|fra|es|spa|it|ita|pt|por|ru|rus|ja|jpn|ko|kor|zh|chi|zho|th|tha|vi|vie|uk|ukr|tr|tur)$/i;

export function outputName(name, suffix) {
  if (!suffix || /[\\/:*?"<>|\x00-\x1f]/.test(suffix) || suffix.length > 80) throw Error('Invalid suffix');
  if (!/^[^/\\\x00-\x1f]+\.(srt|ass|ssa|vtt)$/i.test(name)) throw Error('Invalid filename');
  const ext = name.match(/\.[^.]+$/)[0];
  let stem = name.slice(0, -ext.length);
  if (/^[._-][a-z]{2,3}$/i.test(suffix) && LANG_SUFFIX.test(stem)) stem = stem.replace(LANG_SUFFIX, '');
  return stem + suffix + ext;
}

export function unitRaw(parsed, unit) {
  return parsed.lines.slice(unit.first, unit.last + 1).join('').slice(unit.start);
}

export function unitTiming(parsed, unit) {
  if (parsed.ext === 'ass' || parsed.ext === 'ssa') {
    const head = parsed.lines[unit.first].slice(0, unit.start);
    const times = head.match(/\d+:\d{2}:\d{2}[.,]\d{2,3}/g) || [];
    return times.slice(0, 2).join(' → ');
  }
  const line = parsed.lines[unit.first - 2] || '';
  return TIMING.test(line) ? line.trim().split(/\s+/).slice(0, 3).join(' ') : '';
}

export function applyRawEdits(parsed, changes) {
  const lines = [...parsed.lines];
  const eol = parsed.lines.find((l, i) => i % 2 === 1 && l) || '\n';
  for (const unit of parsed.units) {
    if (!Object.hasOwn(changes, unit.id)) continue;
    let raw = String(changes[unit.id]).replace(/\r\n|\r/g, '\n');
    if (parsed.ext === 'ass' || parsed.ext === 'ssa') raw = raw.replace(/\n/g, '\\N');
    else raw = raw.split('\n').map(l => l.trimEnd()).filter((l, i, all) => l || i < all.length - 1).join(eol);
    if (!raw.trim()) throw Error(`Empty dialogue: ${unit.id}`);
    lines[unit.first] = lines[unit.first].slice(0, unit.start) + raw;
    for (let k = unit.first + 1; k <= unit.last; k++) lines[k] = '';
  }
  return lines.join('');
}

export function checkStructure(original, result, ext) {
  const a = parse(original, ext);
  let b;
  try {
    b = parse(result, ext);
  } catch (e) {
    return {ok: false, error: e.message, tagWarnings: []};
  }
  if (a.units.length !== b.units.length) return {ok: false, error: 'Translated file has a different number of dialogues', tagWarnings: []};
  const skeleton = p => p.lines.filter((line, i) => i % 2 === 0 && !p.units.some(u => i >= u.first && i <= u.last)).join('\n');
  if (skeleton(a) !== skeleton(b)) return {ok: false, error: 'Translated file changed timings or metadata', tagWarnings: []};
  const tags = u => [u.prefix, ...u.placeholders.filter(p => !/^(\r\n|\n|\r|\\[Nn])$/.test(p)), u.suffix].join('');
  const tagWarnings = a.units.filter((u, i) => tags(u) !== tags(b.units[i])).map((u, i) => u.id);
  return {ok: true, error: null, tagWarnings};
}
