import {api, state} from '../api.mjs';
import {h, clear, fill, field, select} from '../dom.mjs';
import {t, errorText, languageName, LANGUAGE_CODES} from '../i18n.mjs';
import {decode, outputName, ENCODINGS, SUBTITLE_EXT} from '../files.mjs';

const MAX_BYTES = 500000;
const draft = {files: [], connectionId: null, source: null, target: null, suffix: null, encoding: null, profileId: '', glossaryId: ''};

export function render(container) {
  const s = state.settings;
  draft.source ??= s.source;
  draft.target ??= s.target;
  draft.suffix ??= s.suffix;
  draft.encoding ??= s.encoding;

  const status = h('p', {class: 'status', role: 'status', 'aria-live': 'polite'});
  const list = h('ul', {class: 'file-list', 'aria-label': t('translate.files')});
  const preview = h('output', {class: 'preview'});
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
  const source = select(langOptions(LANGUAGE_CODES), draft.source, {id: 'source', onchange: e => { draft.source = e.target.value; }});
  const target = select(langOptions(LANGUAGE_CODES.filter(c => c !== 'auto')), draft.target, {id: 'target', onchange: e => { draft.target = e.target.value; }});
  const suffix = h('input', {id: 'suffix', value: draft.suffix, maxlength: 80, oninput: e => { draft.suffix = e.target.value; update(); }});

  function update() {
    preview.textContent = outputName(draft.files[0]?.name || 'Episode_01.srt', draft.suffix);
    clear(list);
    for (const f of draft.files) {
      list.append(h('li', {class: 'file'},
        h('div', {class: 'file-info'}, h('strong', {}, f.name), h('small', {class: 'muted'}, `${Math.ceil(f.size / 1024)} KB · ${outputName(f.name, draft.suffix)}`)),
        h('button', {type: 'button', disabled: busy, 'aria-label': t('translate.removeFile', {name: f.name}), onclick: () => {
          draft.files = draft.files.filter(x => x !== f);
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
        files: draft.files.map(({name, text}) => ({name, text})),
      });
      draft.files = [];
      location.hash = '#/history';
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
        field(t('translate.target'), target),
        field(t('translate.preview'), preview)),
      h('p', {class: 'muted'}, t('translate.privacy'))),
    h('section', {class: 'panel', 'aria-labelledby': 'step3'},
      h('h2', {id: 'step3'}, t('translate.step3')),
      h('div', {class: 'actions'}, startButton),
      status));

  update();
  loadProviders();
  loadProfiles().catch(e => { status.textContent = errorText(e.message); });
}
