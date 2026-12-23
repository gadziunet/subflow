import {join, extname, basename} from 'node:path';
import {stat} from 'node:fs/promises';
import {fail} from '../http.mjs';
import {newId} from '../crypto.mjs';
import {parse} from '../subtitles.mjs';
import {makeName, normalizeNaming} from '../naming.mjs';
import {providerTypes} from '../providers.mjs';
import {parseRoots, defaultRoots, listDir, resolveSafe, readFileSafe, writeNoOverwrite, cleanRel, validTargetName} from './safe-fs.mjs';
import {probe, extract, ffmpegAvailable} from './ffmpeg.mjs';
import {createScanner, decodeSubtitle, bestSource, trackFromRow, STATUSES, MAX_SELECTED} from './scanner.mjs';

const FILTERS = {
  all: null,
  has: ['HAS_TARGET'],
  missing: ['MISSING_TARGET'],
  forced: ['TARGET_FORCED_ONLY'],
  unknown: ['UNKNOWN', 'INVALID'],
  nosource: ['NO_SOURCE'],
};
const PLAN_TTL = 3600 * 1000;

export function estimate({chars, units, kind, engine, price}) {
  let range;
  if (kind === 'llm') {
    const batches = Math.max(1, Math.ceil(units / engine.batchSize));
    const text = chars / 3.5 + units * 8;
    const input = text * (1 + engine.context / engine.batchSize) + batches * 450;
    const output = chars / 3.5 * 1.25 + units * 8;
    range = {inputTokens: [Math.round(input * 0.85), Math.round(input * 1.4)], outputTokens: [Math.round(output * 0.85), Math.round(output * 1.4)]};
  } else {
    range = {chars: [chars, Math.round(chars * 1.1)]};
  }
  let cost = null;
  if (price) {
    cost = price.unit === 'token' && range.inputTokens
      ? [0, 1].map(i => (range.inputTokens[i] * price.input + range.outputTokens[i] * price.output) / 1e6)
      : price.unit === 'char' ? [0, 1].map(i => (range.chars?.[i] ?? chars) * price.input / 1e6) : null;
  }
  return {...range, cost, currency: cost ? price.currency : null};
}

export function createMedia(db, {env = process.env, settings, connections, usage, queue, config, log = console.log, probeFn = probe, extractFn = extract, ffmpegReady = ffmpegAvailable, profiles = null, onWritten = async () => {}, events = null}) {
  const roots = parseRoots(env.MEDIA_ROOTS || defaultRoots(env.MEDIA_DEFAULT_DIR), log);
  const maxSubBytes = 2 * 1024 * 1024;
  const scanner = createScanner(db, {roots, probe: probeFn, ffmpegReady, settings, maxFiles: Number(env.MEDIA_MAX_FILES) || 10000, maxSubBytes, log, onChange: id => events?.emit(null, 'scan', {id})});

  const root = id => scanner.root(id);

  function processingIds(ids) {
    if (!ids.length) return new Set();
    const rows = db.prepare(`SELECT DISTINCT media_item_id AS id FROM job_files WHERE state IN ('queued','running')
      AND media_item_id IN (${ids.map(() => '?').join(',')})`).all(...ids);
    return new Set(rows.map(r => r.id));
  }

  function itemView(item, tracks, processing, file) {
    const source = bestSource(tracks);
    return {
      id: item.id, rel: item.rel_path, name: basename(item.rel_path), dir: item.dir, status: item.status,
      processing: processing.has(item.id), scanned: item.scanned, probeError: item.probe_error,
      changed: file ? file.size !== item.size || file.mtime !== item.mtime : undefined,
      tracks, sourceId: source?.id || null,
      sourceCandidates: tracks.filter(t => t.textBased && t.valid).map(t => t.id),
    };
  }

  function dirSummary(rootId, rel) {
    return db.prepare(`SELECT count(*) AS scanned, sum(status='HAS_TARGET') AS withTarget, sum(status IN ('UNKNOWN','INVALID')) AS uncertain,
        sum(status='MISSING_TARGET') AS missing, max(scanned) AS lastScan, min(scanned) AS firstScan
      FROM media_items WHERE root_id=? AND (?='' OR dir=? OR substr(dir,1,length(?)+1)=?||'/')`).get(rootId, rel, rel, rel, rel);
  }

  async function browse(rootId, rel) {
    const r = root(rootId);
    const listing = await listDir(r, rel);
    const items = db.prepare('SELECT * FROM media_items WHERE root_id=? AND dir=?').all(r.id, listing.rel);
    const byRel = new Map(items.map(i => [i.rel_path, i]));
    const processing = processingIds(items.map(i => i.id));
    return {
      root: {id: r.id, name: r.name},
      rel: listing.rel,
      summary: dirSummary(r.id, listing.rel),
      dirs: listing.dirs.map(d => ({...d, summary: dirSummary(r.id, d.rel)})),
      videos: listing.files.filter(f => /\.(mkv|mp4|m4v)$/i.test(f.name)).map(f => {
        const item = byRel.get(f.rel);
        return {...f, status: item ? item.status : 'NOT_SCANNED', processing: item ? processing.has(item.id) : false,
          scanned: item?.scanned || null, changed: item ? f.size !== item.size || f.mtime !== item.mtime : false};
      }),
    };
  }

  async function items(rootId, rel, recursive, filter) {
    const r = root(rootId);
    const clean = cleanRel(rel);
    const statuses = FILTERS[filter || 'all'];
    if (statuses === undefined) throw fail(400, 'Invalid filter');
    const rows = db.prepare(`SELECT * FROM media_items WHERE root_id=? AND (dir=? ${recursive ? "OR ?='' OR substr(dir,1,length(?)+1)=?||'/'" : ''})
      ORDER BY rel_path LIMIT 2000`).all(...(recursive ? [r.id, clean, clean, clean, clean] : [r.id, clean]))
      .filter(i => !statuses || statuses.includes(i.status));
    return itemViews(r, rows);
  }

  async function selectedItems(rootId, paths, recursive) {
    const r = root(rootId);
    if (!Array.isArray(paths) || paths.length > MAX_SELECTED) throw fail(400, 'Invalid path');
    const clean = JSON.stringify(paths.map(p => cleanRel(p)));
    const rows = db.prepare(`SELECT * FROM media_items AS m WHERE root_id=? AND EXISTS (SELECT 1 FROM json_each(?) AS p
        WHERE m.rel_path=p.value OR m.dir=p.value ${recursive ? "OR p.value='' OR substr(m.dir,1,length(p.value)+1)=p.value||'/'" : ''})
      ORDER BY rel_path LIMIT 2000`).all(r.id, clean);
    return itemViews(r, rows);
  }

  async function itemViews(r, rows) {
    const processing = processingIds(rows.map(i => i.id));
    const trackRows = rows.length ? db.prepare(`SELECT * FROM subtitle_tracks WHERE item_id IN (${rows.map(() => '?').join(',')}) ORDER BY kind DESC, stream_index, rel_path`)
      .all(...rows.map(i => i.id)) : [];
    const tracksBy = new Map();
    for (const t of trackRows) {
      if (!tracksBy.has(t.item_id)) tracksBy.set(t.item_id, []);
      tracksBy.get(t.item_id).push(trackFromRow(t));
    }
    const out = [];
    for (const item of rows) {
      let file;
      try {
        const s = await stat(join(r.real, item.rel_path));
        file = {size: s.size, mtime: Math.floor(s.mtimeMs)};
      } catch {
        file = {size: -1, mtime: -1};
      }
      out.push(itemView(item, tracksBy.get(item.id) || [], processing, file));
    }
    return out;
  }

  async function sourceText(r, item, track) {
    if (track.kind === 'external') {
      const bytes = await readFileSafe(r, track.rel_path, maxSubBytes);
      const decoded = decodeSubtitle(bytes, settings.get('general').encoding || null);
      const ext = extname(track.rel_path).slice(1).toLowerCase();
      return {text: decoded.text.replace(/^﻿/, ''), ext, encoding: decoded.encoding, guessed: decoded.guessed, label: basename(track.rel_path)};
    }
    if (!(await ffmpegReady())) throw fail(503, 'ffmpeg is not available');
    const video = await resolveSafe(r, item.rel_path);
    const format = track.format === 'ass' ? 'ass' : 'srt';
    const text = await extractFn(video.real, track.stream_index, format, maxSubBytes);
    return {text: text.replace(/^﻿/, ''), ext: format, encoding: 'utf-8', guessed: false, label: `${basename(item.rel_path)} #${track.stream_index}`};
  }

  async function plan(uid, body) {
    let b = {...(body || {})};
    let profile = null;
    if (typeof b.profileId === 'string' && b.profileId && profiles) {
      try {
        profile = profiles.get(b.profileId);
      } catch {
        throw fail(400, 'Unknown profile');
      }
      b = {...b, connectionId: profile.connectionId, target: b.target || profile.target, suffix: typeof b.suffix === 'string' && b.suffix ? b.suffix : profile.suffix,
        glossaryId: b.glossaryId ?? profile.glossaryId, naming: b.naming ?? profile.naming};
    }
    let conn;
    try {
      conn = connections.resolve(b.connectionId);
    } catch {
      throw fail(400, 'Choose a provider');
    }
    if (!conn.active) throw fail(400, 'Provider is disabled');
    const target = typeof b.target === 'string' && /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})?$/.test(b.target) ? b.target : 'pl';
    const source = typeof b.source === 'string' && /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})?$/.test(b.source) ? b.source : 'en';
    const suffix = typeof b.suffix === 'string' ? b.suffix : '.' + target;
    let naming;
    try {
      naming = normalizeNaming(b.naming);
      makeName({file: 'a.srt', suffix, template: naming.template, format: naming.format, lang: target, source, engine: conn.type});
    } catch (e) {
      throw fail(400, e.message === 'Invalid output name' ? 'Invalid suffix' : e.message);
    }
    if (!Array.isArray(b.items) || !b.items.length || b.items.length > config.maxFiles) throw fail(400, `1-${config.maxFiles} files`);

    const entries = [];
    const skipped = [];
    const outputs = new Set();
    let totalChars = 0;
    let totalUnits = 0;
    const ids = b.items.map(x => x?.itemId).filter(x => typeof x === 'string');
    const processing = processingIds(ids);
    for (const sel of b.items) {
      const item = db.prepare('SELECT * FROM media_items WHERE id=?').get(sel?.itemId);
      if (!item) {
        skipped.push({itemId: sel?.itemId, name: '?', reason: 'not_found'});
        continue;
      }
      const name = basename(item.rel_path);
      const r = roots.find(x => x.id === item.root_id);
      const track = db.prepare('SELECT * FROM subtitle_tracks WHERE id=? AND item_id=?').get(sel.trackId, item.id);
      const skip = reason => skipped.push({itemId: item.id, name, reason});
      if (!r) { skip('not_found'); continue; }
      if (item.status === 'HAS_TARGET') { skip('has_target'); continue; }
      if (processing.has(item.id)) { skip('processing'); continue; }
      if (!track || !track.text_based || !track.valid) { skip('no_source'); continue; }
      let src;
      try {
        src = await sourceText(r, item, track);
        const parsed = parse(src.text, src.ext);
        src.units = parsed.units.length;
        src.chars = parsed.units.reduce((s, u) => s + u.plain.length, 0);
      } catch (e) {
        skipped.push({itemId: item.id, name, reason: 'source_error', detail: String(e.message).slice(0, 120)});
        continue;
      }
      const base = name.slice(0, -extname(name).length);
      let output;
      try {
        output = makeName({file: base + '.' + src.ext, suffix, template: naming.template, format: naming.format, lang: target, source: track.lang || source, engine: conn.type});
      } catch {
        skip('invalid_name');
        continue;
      }
      const targetRel = (item.dir ? item.dir + '/' : '') + output;
      if (!validTargetName(output)) { skip('invalid_name'); continue; }
      if (outputs.has(targetRel.toLowerCase())) { skip('duplicate'); continue; }
      let exists = false;
      try {
        const dir = await resolveSafe(r, item.dir);
        await stat(join(dir.real, output));
        exists = true;
      } catch (e) {
        if (e.status === 403 || e.status === 404) { skip('not_found'); continue; }
      }
      if (exists) { skipped.push({itemId: item.id, name, reason: 'exists', detail: output}); continue; }
      outputs.add(targetRel.toLowerCase());
      totalChars += src.chars;
      totalUnits += src.units;
      const warnings = [];
      if (src.guessed) warnings.push('encoding_guessed');
      if (track.sdh) warnings.push('sdh_source');
      if (item.status === 'TARGET_FORCED_ONLY') warnings.push('has_forced_target');
      entries.push({
        itemId: item.id, rootId: r.id, rel: item.rel_path, name, sourceLabel: src.label, sourceName: base + '.' + src.ext, lang: track.lang || null,
        text: src.text, output, targetRel, chars: src.chars, units: src.units, encoding: src.encoding, warnings,
      });
    }
    const langs = new Set(entries.map(e => e.lang || 'auto'));
    const planSource = langs.size === 1 ? [...langs][0] : 'auto';
    const engine = settings.get('engine');
    const kind = providerTypes[conn.type]?.kind || 'mt';
    const est = estimate({chars: totalChars, units: totalUnits, kind, engine: {...engine, ...(profile?.engine || {})}, price: usage.priceFor(conn.type, profile?.model || conn.model)});
    const limits = usage.stats(uid);
    const id = newId();
    const data = {connectionId: conn.id, profileId: profile?.id || null, glossaryId: typeof b.glossaryId === 'string' ? b.glossaryId : null,
      source: entries.length ? planSource : source, target, suffix, naming, entries, skipped, estimate: est};
    db.prepare('DELETE FROM media_plans WHERE created<?').run(Date.now() - PLAN_TTL);
    db.prepare('INSERT INTO media_plans(id, uid, created, data) VALUES(?,?,?,?)').run(id, uid, Date.now(), JSON.stringify(data));
    return {
      id, provider: {name: conn.name, type: conn.type, model: profile?.model || conn.model}, profile: profile ? profile.name : null, source: data.source, target, suffix, naming,
      files: entries.length, chars: totalChars, units: totalUnits, estimate: est,
      dailyLimit: {...limits, fits: limits.today + limits.pending + totalChars <= limits.limit},
      entries: entries.map(({text, ...rest}) => rest),
      skipped,
    };
  }

  async function confirm(uid, planId) {
    const row = db.prepare('SELECT * FROM media_plans WHERE id=? AND uid=?').get(planId, uid);
    if (!row || Date.now() - row.created > PLAN_TTL) throw fail(404, 'Plan expired, run the dry run again');
    const data = JSON.parse(row.data);
    const ready = [];
    const skipped = [...data.skipped];
    const processing = processingIds(data.entries.map(e => e.itemId));
    for (const e of data.entries) {
      const r = roots.find(x => x.id === e.rootId);
      if (!r) { skipped.push({itemId: e.itemId, name: e.name, reason: 'not_found'}); continue; }
      if (processing.has(e.itemId)) { skipped.push({itemId: e.itemId, name: e.name, reason: 'processing'}); continue; }
      const exists = await resolveSafe(r, e.targetRel).then(() => true, () => false);
      if (exists) { skipped.push({itemId: e.itemId, name: e.name, reason: 'exists', detail: e.output}); continue; }
      ready.push(e);
    }
    if (!ready.length) throw fail(409, 'Nothing to translate');
    const job = queue.createJob(uid, {
      connectionId: data.connectionId, profileId: data.profileId, glossaryId: data.glossaryId, source: data.source, target: data.target, suffix: data.suffix, naming: data.naming,
      files: ready.map(e => ({name: e.sourceName, text: e.text, output: e.output, media: {itemId: e.itemId, rootId: e.rootId, targetRel: e.targetRel}})),
    }, {maxBytes: maxSubBytes});
    db.prepare('DELETE FROM media_plans WHERE id=?').run(planId);
    return {...job, files: ready.length, skipped};
  }

  async function afterComplete(file, result) {
    if (!file.target_rel || !file.target_root) return;
    const r = roots.find(x => x.id === file.target_root);
    const outcome = r ? await writeNoOverwrite(r, file.target_rel, '﻿' + result.replace(/^﻿/, '')) : {state: 'error', error: 'Media root not configured'};
    if (outcome.state === 'written' && file.media_item_id) {
      try {
        await scanner.refreshItem(file.media_item_id);
      } catch (e) {
        log('Status refresh failed: ' + e.message);
      }
    }
    // Recorded after the status refresh, so whoever sees "written" also sees the updated episode status.
    db.prepare('UPDATE job_files SET write_state=?, write_error=? WHERE id=?').run(outcome.state, outcome.error || null, file.id);
    if (outcome.state === 'written') await onWritten(file.target_root, file.target_rel).catch(e => log('Emby: ' + e.message));
  }

  return {
    roots: () => roots.map(r => ({id: r.id, name: r.name, summary: dirSummary(r.id, '')})),
    browse, items, selectedItems, plan, confirm, afterComplete,
    scan: (rootId, paths, recursive) => scanner.start(rootId, paths, recursive),
    scanStatus: id => scanner.scanStatus(id),
    scanner, statuses: STATUSES,
  };
}
