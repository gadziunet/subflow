const PROPS = new Set(['value', 'checked', 'disabled', 'selected', 'hidden', 'multiple', 'readOnly', 'open']);

export function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props || {})) {
    if (value === null || value === undefined || value === false) continue;
    if (key === 'class') el.className = value;
    else if (key === 'text') el.textContent = value;
    else if (key.startsWith('on') && typeof value === 'function') el.addEventListener(key.slice(2), value);
    else if (PROPS.has(key)) el[key] = value;
    else el.setAttribute(key, value === true ? '' : value);
  }
  for (const child of children.flat(Infinity)) {
    if (child === null || child === undefined || child === false) continue;
    el.append(child instanceof Node ? child : String(child));
  }
  return el;
}

export function clear(el) {
  el.replaceChildren();
  return el;
}

export function fill(el, ...children) {
  el.replaceChildren(...children.flat(Infinity).filter(c => c !== null && c !== undefined && c !== false));
  return el;
}

export function field(label, control, hint) {
  return h('label', {class: 'field'}, h('span', {class: 'field-label'}, label), control, hint ? h('small', {class: 'muted'}, hint) : null);
}

export function select(options, value, props = {}) {
  return h('select', props, options.map(([v, text]) => h('option', {value: v, selected: v === value}, text)));
}

export function formatDate(ms, lang) {
  return new Date(ms).toLocaleString(lang === 'en' ? 'en-GB' : 'pl-PL', {dateStyle: 'short', timeStyle: 'short'});
}

export function formatNumber(n, lang) {
  return Number(n).toLocaleString(lang === 'en' ? 'en-GB' : 'pl-PL');
}
