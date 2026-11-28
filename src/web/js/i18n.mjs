import pl from '../i18n/pl.mjs';
import en from '../i18n/en.mjs';

const dictionaries = {pl, en};
let current = 'pl';

export function setLanguage(lang) {
  current = dictionaries[lang] ? lang : 'pl';
  document.documentElement.lang = current;
}

export const language = () => current;

export function t(key, vars = {}) {
  const text = dictionaries[current][key] ?? dictionaries.pl[key] ?? key;
  return text.replace(/\{(\w+)\}/g, (m, name) => (name in vars ? vars[name] ?? '' : m));
}

export function errorText(message) {
  const known = dictionaries[current].errors?.[message] ?? dictionaries.pl.errors?.[message];
  return known || message;
}

export function languageName(code) {
  return dictionaries[current].languages[code] || code;
}

export const LANGUAGE_CODES = ['auto', 'en', 'pl', 'th', 'ja', 'ko', 'zh-CN', 'zh-TW', 'vi', 'id', 'tl', 'de', 'fr', 'es', 'pt', 'it', 'uk', 'hi', 'tr'];
