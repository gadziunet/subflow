import {api} from './api.mjs';
import {h, fill, field, select} from './dom.mjs';
import {t, errorText} from './i18n.mjs';

const PRESETS = ['{name}.{lang}', '{name}.{source}-{lang}', '{name}.{lang}.{engine}'];

// Name template, output format and bilingual mode, with a live preview computed by the server
// (the same rules that are used when the job is created).
export function namingControls(initial, context, onChange = () => {}) {
  const n = {template: '', format: 'keep', bilingual: false, ...(initial || {})};
  const template = h('input', {class: 'nm-template', value: n.template, maxlength: 120, placeholder: '{name}.{lang}', oninput: () => changed()});
  const format = select([['keep', t('naming.keep')], ['srt', 'SRT'], ['ass', 'ASS'], ['vtt', 'VTT']], n.format, {class: 'nm-format', onchange: () => changed()});
  const bilingual = h('input', {type: 'checkbox', class: 'nm-bilingual', checked: n.bilingual, onchange: () => changed()});
  const preview = h('div', {class: 'naming-preview', 'aria-live': 'polite'});
  const chips = h('div', {class: 'chips'}, h('span', {class: 'muted'}, t('naming.presets')),
    PRESETS.map(p => h('button', {type: 'button', class: 'chip', onclick: () => { template.value = p; changed(); }}, p)),
    h('button', {type: 'button', class: 'chip', onclick: () => { template.value = ''; changed(); }}, t('naming.useSuffix')));
  let timer = null;
  let names = new Map();
  let ok = true;

  const get = () => ({template: template.value.trim(), format: format.value, bilingual: bilingual.checked});

  function set(next) {
    const v = {template: '', format: 'keep', bilingual: false, ...(next || {})};
    template.value = v.template;
    format.value = v.format;
    bilingual.checked = v.bilingual;
    refresh();
  }

  function changed() {
    onChange(get());
    refresh();
  }

  function refresh() {
    clearTimeout(timer);
    timer = setTimeout(async () => {
      const ctx = context();
      const files = ctx.files.length ? ctx.files : ['Episode_01.en.srt'];
      try {
        const r = await api('POST', '/api/naming/preview', {files, suffix: ctx.suffix, naming: get(), source: ctx.source, target: ctx.target, engine: ctx.engine || ''});
        names = new Map(r.names.map(x => [x.file, x]));
        ok = r.ok && !r.error;
        const shown = r.names.slice(0, 3);
        fill(preview,
          r.error ? h('p', {class: 'error'}, errorText(r.error)) : null,
          shown.map(x => h('div', {class: x.error ? 'error' : null}, h('span', {class: 'muted'}, x.file + ' → '), x.error ? errorText(x.error) : h('strong', {}, x.name))),
          r.names.length > 3 ? h('small', {class: 'muted'}, t('naming.more', {n: r.names.length - 3})) : null,
          r.lossy ? h('p', {class: 'warn'}, t('naming.lossy')) : null,
          get().bilingual ? h('small', {class: 'muted block'}, t('naming.bilingualHint')) : null);
        ctx.onNames?.(names);
      } catch (e) {
        ok = false;
        fill(preview, h('p', {class: 'error'}, errorText(e.message)));
      }
    }, 250);
  }

  const fields = [
    field(t('naming.template'), template, t('naming.templateHint')),
    field(t('naming.format'), format, t('naming.formatHint')),
  ];
  const element = h('div', {class: 'naming'},
    chips,
    h('div', {class: 'grid'}, fields),
    h('label', {class: 'check'}, bilingual, t('naming.bilingual')),
    field(t('translate.preview'), preview));
  refresh();
  return {element, get, set, refresh, names: () => names, ok: () => ok};
}
