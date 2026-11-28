const LANG_SUFFIX = /[._-](en|eng|english|pl|pol|polish|polski|de|ger|deu|fr|fre|fra|es|spa|it|ita|pt|por|ru|rus|ja|jpn|ko|kor|zh|chi|zho|th|tha|vi|vie|uk|ukr|tr|tur)$/i;
const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;
const VARS = ['name', 'lang', 'source', 'engine'];
export const FORMATS = ['keep', 'srt', 'ass', 'vtt'];

export function stripLang(stem) {
  return stem.replace(LANG_SUFFIX, '');
}

export function validateTemplate(template) {
  if (typeof template !== 'string' || template.length > 120) throw Error('Invalid name template');
  if (!template) return '';
  if (!template.includes('{name}')) throw Error('Name template must contain {name}');
  for (const m of template.matchAll(/\{([^}]*)\}/g)) if (!VARS.includes(m[1])) throw Error(`Unknown template variable {${m[1]}}`);
  if (/[\\/:*?"<>|\x00-\x1f]/.test(template.replace(/\{(name|lang|source|engine)\}/g, ''))) throw Error('Invalid name template');
  return template;
}

export function validateFileName(name) {
  const stem = name.replace(/\.[^.]+$/, '');
  if (!name || Buffer.byteLength(name) > 255 || /[\\/:*?"<>|\x00-\x1f]/.test(name) || name.startsWith('.') || /[. ]$/.test(stem) ||
    RESERVED.test(stem.split('.')[0])) throw Error('Invalid output name');
  return name;
}

export function makeName({file, suffix = '', template = '', format = 'keep', lang = '', source = '', engine = ''}) {
  const m = String(file).match(/^(.*)\.([^.]+)$/);
  if (!m || /[\\/]/.test(file)) throw Error('Invalid filename');
  const [, stem, srcExt] = m;
  const ext = format && format !== 'keep' ? format : srcExt.toLowerCase();
  let base;
  if (template) {
    validateTemplate(template);
    const vars = {name: stripLang(stem), lang, source, engine};
    base = template.replace(/\{(name|lang|source|engine)\}/g, (_, k) => vars[k]);
  } else {
    if (!suffix || /[\\/:*?"<>|\x00-\x1f]/.test(suffix) || suffix.length > 80) throw Error('Invalid suffix');
    base = (/^[._-][a-z]{2,3}$/i.test(suffix) && LANG_SUFFIX.test(stem) ? stripLang(stem) : stem) + suffix;
  }
  return validateFileName(base + '.' + ext);
}

export function normalizeNaming(input = {}) {
  const n = input || {};
  const format = n.format ?? 'keep';
  if (!FORMATS.includes(format)) throw Error('Invalid output format');
  return {template: validateTemplate(n.template ?? ''), format, bilingual: n.bilingual === true};
}
