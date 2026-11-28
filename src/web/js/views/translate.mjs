import {api, state} from '../api.mjs';
import {h, clear, fill, field, select} from '../dom.mjs';
import {t, errorText, languageName, LANGUAGE_CODES} from '../i18n.mjs';
import {decode, ENCODINGS, SUBTITLE_EXT} from '../files.mjs';
import {namingControls} from '../naming.mjs';

const MAX_BYTES = 500000;
const draft = {files: [], connectionId: null, source: null, target: null, suffix: null, encoding: null, profileId: '', glossaryId: '', naming: null};

export function render(container) {
  const s = state.settings;
  draft.source ??= s.source;
  draft.target ??= s.target;
  draft.suffix ??= s.suffix;
  draft.encoding ??= s.encoding;
  draft.naming ??= {template: s.template || '', format: s.format || 'keep', bilingual: !!s.bilingual};

  const status = h('p', {class: 'status', role: 'status', 'aria-live': 'polite'});
  const list = h('ul', {class: 'file-list', 'aria-label': t('translate.files')});
  const providerBox = h('div');
  const startButton = h('button', {class: 'primary', id: 'start', type: 'button'}, t('translate.start'));
  const clearButton = h('button', {type: 'button', id: 'clear'}, t('translate.clear'));
  let connections = [];
  let busy = false;

  const fileInput = h('input', {id: 'files', type: 'file', multiple: true, accept: '.srt,.ass,.ssa,.vtt', class: 'visually-hidden'});
  const drop = h('label', {id: 'drop', for: 'files', class: 'drop'},
    h('strong', {}, t('translate.drop')),
    h('span', {class: 'muted'}, t('translate.dropHint', {max: state.maxFiles})),
    h('span', {class: 'button primary'}, t('translate.choose')));

  const encoding = select(ENCODINGS.map(e => [e, t('encoding.' + (e || 'utf8'))]), draft.encoding, {id: 'encoding', onchange: e => { draft.encoding = e.target.value; }});
  const langOptions = codes => codes.map(c => [c, languageName(c)]);
  const source = select(langOptions(LANGUAGE_CODES), draft.source, {id: 'source', onchange: e => { draft.source = e.target.value; naming.refresh(); }});
  const target = select(langOptions(LANGUAGE_CODES.filter(c => c !== 'auto')), draft.target, {id: 'target', onchange: e => { draft.target = e.target.value; naming.refresh(); }});
  const suffix = h('input', {id: 'suffix', value: draft.suffix, maxlength: 80, oninput: e => { draft.suffix = e.target.value; naming.refresh(); }});
  let names = new Map();
  const naming = namingControls(draft.naming, () => ({
    files: draft.files.map(f => f.name), suffix: draft.suffix, source: draft.source, target: draft.target,
    engine: connections.find(c => c.id === draft.connectionId)?.type || '',
    onNames: m => { names = m; update(); },
  }), v => { draft.naming = v; });

  function update() {
    clear(list);
    for (const f of draft.files) {
      const auto = names.get(f.name);
      const out = h('input', {class: 'out-name', value: f.output ?? auto?.name ?? '', 'aria-label': t('translate.outputFor', {name: f.name}), disabled: busy,
        onchange: e => { f.output = e.target.value.trim() && e.target.value.trim() !== auto?.name ? e.target.value.trim() : undefined; }});
      list.append(h('li', {class: 'file'},
        h('div', {class: 'file-info'}, h('strong', {}, f.name), h('small', {class: 'muted'}, `${Math.ceil(f.size / 1024)} KB`),
          h('label', {class: 'inline'}, h('span', {class: 'muted'}, t('translate.outputName')), out),
          auto?.error && !f.output ? h('small', {class: 'error'}, errorText(auto.error)) : null),
        h('button', {type: 'button', disabled: busy, 'aria-label': t('translate.removeFile', {name: f.name}), onclick: () => {
          draft.files = draft.files.filter(x => x !== f);
          naming.refresh();
          update();
        }}, t('common.remove'))));
    }
    if (!draft.files.length) list.append(h('li', {class: 'muted empty'}, t('translate.noFiles')));
    startButton.disabled = busy || !draft.files.length || (!draft.connectionId && !draft.profileId);
    clearButton.disabled = busy || !draft.files.length;
  }

  async function add(items) {
    const skipped = [];
    for (const f of items) {
      if (draft.files.length >= state.maxFiles) {
        skipped.push(t('translate.skipLimit', {max: state.maxFiles}));
        break;
      }
      if (!SUBTITLE_EXT.test(f.name) || f.size > MAX_BYTES) {
        skipped.push(t('translate.skipType', {name: f.name}));
        continue;
      }
      try {
        const text = decode(new Uint8Array(await f.arrayBuffer()), draft.encoding);
        draft.files.push({name: f.name, text, size: f.size});
      } catch {
        skipped.push(t('translate.skipEncoding', {name: f.name}));
      }
    }
    status.textContent = skipped.join(' ');
    naming.refresh();
    update();
  }

  fileInput.addEventListener('change', e => {
    add([...e.target.files]);
    e.target.value = '';
  });
  drop.addEventListener('dragover', e => {
    e.preventDefault();
    drop.classList.add('drag');
  });
  drop.addEventListener('dragleave', () => drop.classList.remove('drag'));
  drop.addEventListener('drop', e => {
    e.preventDefault();
    drop.classList.remove('drag');
    add([...e.dataTransfer.files]);
  });
  clearButton.addEventListener('click', () => {
    draft.files = [];
    status.textContent = '';
    naming.refresh();
    update();
  });

  startButton.addEventListener('click', async () => {
    busy = true;
    update();
    status.textContent = t('translate.sending');
    try {
      await api('POST', '/api/jobs', {
        connectionId: draft.connectionId,
        profileId: draft.profileId || undefined,
        glossaryId: draft.glossaryId || undefined,
        source: draft.source,
        target: draft.target,
        suffix: draft.suffix,
        naming: naming.get(),
        files: draft.files.map(({name, text, output}) => ({name, text, ...(output ? {output} : {})})),
      });
      draft.files = [];
      location.hash = '#/queue';
    } catch (e) {
      status.textContent = errorText(e.message);
    } finally {
      busy = false;
      update();
    }
  });

  const profileBox = h('div');
  async function loadProfiles() {
    const [pr, gl] = await Promise.all([api('GET', '/api/profiles'), api('GET', '/api/glossaries')]);
    if (!pr.profiles.some(p => p.id === draft.profileId)) draft.profileId = '';
    if (!gl.some(g => g.id === draft.glossaryId)) draft.glossaryId = '';
    const profile = select([['', t('profiles.none')], ...pr.profiles.map(p => [p.id, p.name])], draft.profileId, {id: 'profile', onchange: e => {
      draft.profileId = e.target.value;
      const p = pr.profiles.find(x => x.id === draft.profileId);
      if (p) {
        draft.source = p.source;
        draft.target = p.target;
        draft.suffix = p.suffix;
        source.value = p.source;
        target.value = p.target;
        suffix.value = p.suffix;
        naming.set(p.naming);
        draft.naming = naming.get();
        if (p.glossaryId) {
          draft.glossaryId = p.glossaryId;
          glossary.value = p.glossaryId;
        }
      }
      providerBox.hidden = !!draft.profileId;
      update();
    }});
    const glossary = select([['', t('profiles.noGlossary')], ...gl.map(g => [g.id, g.name])], draft.glossaryId, {id: 'glossary', onchange: e => { draft.glossaryId = e.target.value; }});
    providerBox.hidden = !!draft.profileId;
    fill(profileBox, h('div', {class: 'grid'},
      pr.profiles.length ? field(t('profiles.profile'), profile, t('profiles.profileHint')) : null,
      gl.length ? field(t('nav.glossaries'), glossary, t('glossary.pickHint')) : null));
    update();
  }

  async function loadProviders() {
    try {
      const data = await api('GET', '/api/providers');
      connections = data.connections.filter(c => c.active);
    } catch (e) {
      providerBox.replaceChildren(h('p', {class: 'status error'}, errorText(e.message)));
      return;
    }
    if (!connections.length) {
      draft.connectionId = null;
      providerBox.replaceChildren(h('p', {class: 'notice'}, t('translate.noProviders'), ' ', h('a', {href: '#/settings/providers'}, t('translate.addProvider'))));
    } else {
      if (!connections.some(c => c.id === draft.connectionId)) draft.connectionId = connections[0].id;
      const provider = select(connections.map(c => [c.id, c.model ? `${c.name} · ${c.model}` : c.name]), draft.connectionId, {
        id: 'provider',
        onchange: e => {
          draft.connectionId = e.target.value;
          naming.refresh();
          update();
        },
      });
      providerBox.replaceChildren(field(t('translate.provider'), provider));
    }
    update();
  }

  fill(container,
    h('h1', {}, t('translate.title')),
    h('section', {class: 'panel', 'aria-labelledby': 'step1'},
      h('h2', {id: 'step1'}, t('translate.step1')),
      drop, fileInput,
      h('div', {class: 'grid'}, field(t('translate.encoding'), encoding, t('translate.encodingHint'))),
      list,
      h('div', {class: 'actions'}, clearButton)),
    h('section', {class: 'panel', 'aria-labelledby': 'step2'},
      h('h2', {id: 'step2'}, t('translate.step2')),
      profileBox,
      h('div', {class: 'grid'},
        providerBox,
        field(t('translate.suffix'), suffix),
        field(t('translate.source'), source),
        field(t('translate.target'), target)),
      naming.element,
      h('p', {class: 'muted'}, t('translate.privacy'))),
    h('section', {class: 'panel', 'aria-labelledby': 'step3'},
      h('h2', {id: 'step3'}, t('translate.step3')),
      h('div', {class: 'actions'}, startButton),
      status));

  update();
  loadProviders();
  loadProfiles().catch(e => { status.textContent = errorText(e.message); });
}
