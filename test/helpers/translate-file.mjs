import {parse, checkTranslation, rebuild} from '../../src/server/subtitles.mjs';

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
