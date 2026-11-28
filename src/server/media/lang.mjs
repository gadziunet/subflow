const PL_WORDS = new Set(('i w na nie się to że jest z do co jak ale tak już mi o jestem ty go mnie tylko czy tu po za był jej ja ' +
  'może jego od tym przez sobie wszystko teraz kiedy bardzo gdzie dlaczego jesteś będzie było nic mam masz nas was ich też jeszcze ' +
  'ten ta tego dla bo tam możesz musisz chcę wiem proszę dziękuję dobrze tak naprawdę coś ktoś zawsze nigdy').split(' '));
const EN_WORDS = new Set(('the and to of a you i it is that in me what this my we your for be have not on with do are just ' +
  'he was know don\'t can all no so but there they get here she like about right now if her him go out one up how want ' +
  'think come gonna yeah well why when would will could did see let\'s okay oh really where who').split(' '));

export const LANG_TOKENS = {
  en: 'en', eng: 'en', english: 'en', ang: 'en',
  pl: 'pl', pol: 'pl', polish: 'pl', polski: 'pl', plk: 'pl',
  de: 'de', ger: 'de', deu: 'de', german: 'de', fr: 'fr', fre: 'fr', fra: 'fr', french: 'fr', es: 'es', spa: 'es', spanish: 'es',
  it: 'it', ita: 'it', italian: 'it', pt: 'pt', por: 'pt', ru: 'ru', rus: 'ru', ja: 'ja', jpn: 'ja', japanese: 'ja',
  ko: 'ko', kor: 'ko', korean: 'ko', zh: 'zh', chi: 'zh', zho: 'zh', chinese: 'zh', th: 'th', tha: 'th', thai: 'th',
  vi: 'vi', vie: 'vi', uk: 'uk', ukr: 'uk', tr: 'tr', tur: 'tr', nl: 'nl', dut: 'nl', cs: 'cs', cze: 'cs', hu: 'hu', hun: 'hu', sv: 'sv', swe: 'sv',
};

export function tokensInfo(tokens) {
  let lang = null;
  let conflict = false;
  let forced = false;
  let sdh = false;
  for (const raw of tokens) {
    const t = raw.toLowerCase().replace(/^\[|\]$/g, '');
    if (LANG_TOKENS[t]) {
      if (lang && lang !== LANG_TOKENS[t]) conflict = true;
      lang = LANG_TOKENS[t];
    } else if (t === 'forced' || t === 'foreign') forced = true;
    else if (t === 'sdh' || t === 'hi' || t === 'cc') sdh = true;
  }
  return {lang: conflict ? null : lang, conflict, forced, sdh};
}

export function detectLanguage(text) {
  const words = String(text).toLowerCase().match(/[\p{L}']+/gu) || [];
  if (words.length < 30) return {lang: null, confidence: 0, reason: 'short'};
  let pl = 0;
  let en = 0;
  for (const w of words) {
    if (PL_WORDS.has(w)) pl++;
    if (EN_WORDS.has(w)) en++;
  }
  const diacritics = (String(text).match(/[ąćęłńóśźż]/gi) || []).length;
  pl += diacritics * 0.3;
  const total = pl + en;
  if (total < words.length * 0.08) return {lang: null, confidence: 0, reason: 'other'};
  const lang = pl > en ? 'pl' : 'en';
  const confidence = Math.abs(pl - en) / total;
  if (confidence < 0.4) return {lang: null, confidence, reason: 'mixed'};
  return {lang, confidence: Math.round(confidence * 100) / 100, reason: 'words'};
}
