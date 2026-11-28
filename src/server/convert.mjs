import {parse, unitRaw, applyRawEdits} from './subtitles.mjs';

const extKind = ext => (ext === 'ssa' ? 'ass' : ext);

function parseTime(text) {
  const m = String(text).match(/(?:(\d+):)?(\d{1,2}):(\d{2})[,.](\d{2,3})/);
  if (!m) return null;
  const frac = m[4].length === 2 ? Number(m[4]) * 10 : Number(m[4]);
  return ((Number(m[1] || 0) * 60 + Number(m[2])) * 60 + Number(m[3])) * 1000 + frac;
}

function fmt(ms, kind) {
  const h = Math.floor(ms / 3600000);
  const m = Math.floor(ms / 60000) % 60;
  const s = Math.floor(ms / 1000) % 60;
  const f = ms % 1000;
  const p = (n, l = 2) => String(n).padStart(l, '0');
  if (kind === 'ass') return `${h}:${p(m)}:${p(s)}.${p(Math.floor(f / 10))}`;
  return `${p(h)}:${p(m)}:${p(s)}${kind === 'vtt' ? '.' : ','}${p(f, 3)}`;
}

function assToHtml(text) {
  let out = '';
  for (const part of text.split(/(\{[^}]*\})/)) {
    if (!part.startsWith('{')) {
      out += part.replace(/\\[Nn]/g, '\n').replace(/\\h/g, ' ');
      continue;
    }
    for (const m of part.matchAll(/\\([ibu])([01])/g)) out += m[2] === '1' ? `<${m[1]}>` : `</${m[1]}>`;
  }
  return out;
}

function htmlToAss(text) {
  return text
    .replace(/<([ibu])>/gi, (_, t) => `{\\${t.toLowerCase()}1}`)
    .replace(/<\/([ibu])>/gi, (_, t) => `{\\${t.toLowerCase()}0}`)
    .replace(/<[^>]*>/g, '')
    .replace(/\r\n|\r|\n/g, '\\N');
}

function cleanHtml(text, kind) {
  const allowed = kind === 'srt' ? /^<\/?(i|b|u|font\b[^>]*)>$/i : /^<\/?(i|b|u)>$/i;
  return text.replace(/<[^>]*>/g, tag => (allowed.test(tag) ? tag : '')).replace(/\{\\[^}]*\}/g, '');
}

export function toCues(text, ext) {
  const parsed = parse(text, ext);
  const kind = extKind(ext);
  let lost = false;
  const cues = parsed.units.map(unit => {
    let start;
    let end;
    if (kind === 'ass') {
      const times = parsed.lines[unit.first].slice(0, unit.start).match(/\d+:\d{2}:\d{2}[.,]\d{2,3}/g) || [];
      [start, end] = times.slice(0, 2).map(parseTime);
    } else {
      const timing = parsed.lines[unit.first - 2] || '';
      const [a, b] = timing.split('-->');
      start = parseTime(a);
      end = parseTime(b);
      if (kind === 'vtt' && /-->\s*\S+\s+\S/.test(timing)) lost = true;
    }
    let body = unitRaw(parsed, unit).replace(/\r\n|\r/g, '\n');
    if (kind === 'ass') {
      if (/\{\\(?![ibu][01]\})[^}]*\}/.test(body)) lost = true;
      body = assToHtml(body);
    }
    return {start, end, text: body};
  }).filter(c => c.start !== null && c.end !== null);
  if (kind === 'ass' && /\[V4\+? Styles\][\s\S]*Style:/i.test(text)) lost = true;
  return {cues, lost};
}

export function fromCues(cues, kind) {
  if (kind === 'ass') {
    const head = '[Script Info]\nScriptType: v4.00+\nWrapStyle: 0\nScaledBorderAndShadow: yes\n\n[V4+ Styles]\n' +
      'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\n' +
      'Style: Default,Arial,48,&H00FFFFFF,&H000000FF,&H00000000,&H64000000,0,0,0,0,100,100,0,0,1,2,1,2,20,20,30,1\n\n[Events]\n' +
      'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n';
    return head + cues.map(c => `Dialogue: 0,${fmt(c.start, 'ass')},${fmt(c.end, 'ass')},Default,,0,0,0,,${htmlToAss(cleanHtml(c.text, 'ass'))}`).join('\n') + '\n';
  }
  const body = cues.map((c, i) => {
    const text = cleanHtml(c.text, kind).split('\n').filter(l => l.trim()).join('\n') || ' ';
    const timing = `${fmt(c.start, kind)} --> ${fmt(c.end, kind)}`;
    return kind === 'vtt' ? `${timing}\n${text}\n` : `${i + 1}\n${timing}\n${text}\n`;
  }).join('\n');
  return (kind === 'vtt' ? 'WEBVTT\n\n' : '') + body;
}

export function convert(text, fromExt, toKind) {
  const from = extKind(fromExt);
  if (!toKind || toKind === 'keep' || toKind === from) return {text, lost: false};
  const {cues, lost} = toCues(text, fromExt);
  return {text: fromCues(cues, toKind), lost: lost || (from === 'ass' && toKind !== 'ass')};
}

export function bilingual(original, translated, ext) {
  const a = parse(original, ext);
  const b = parse(translated, ext);
  if (a.units.length !== b.units.length) throw Error('Translated file has a different number of dialogues');
  const ass = extKind(ext) === 'ass';
  const raw = (p, u) => (ass ? unitRaw(p, u) : unitRaw(p, u).replace(/\r\n|\r/g, '\n').replace(/\n{2,}/g, '\n'));
  const changes = {};
  b.units.forEach((u, i) => {
    changes[u.id] = raw(b, u) + (ass ? '\\N' : '\n') + raw(a, a.units[i]);
  });
  return applyRawEdits(b, changes);
}

export function exportText(file, snapshot) {
  const ext = file.name.split('.').at(-1).toLowerCase();
  let text = file.result;
  if (snapshot?.naming?.bilingual) text = bilingual(file.original, text, ext);
  return convert(text, ext, snapshot?.naming?.format).text;
}
