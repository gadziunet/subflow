import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, mkdirSync, writeFileSync, readFileSync, symlinkSync, existsSync, readdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {detectLanguage, tokensInfo} from '../src/server/media/lang.mjs';
import {matchSidecars, computeStatus, bestSource, decodeSubtitle, analyzeSidecar} from '../src/server/media/scanner.mjs';
import {tracksFromProbe} from '../src/server/media/ffmpeg.mjs';
import {parseRoots, defaultRoots, cleanRel, resolveSafe, writeNoOverwrite, listDir} from '../src/server/media/safe-fs.mjs';
import {srt, cp1250} from './helpers/media-fixtures.mjs';

const EN = 'Where are you going? I told you to wait for me here. I know, but I could not stay. They were looking for us. Do you think they will find the car before morning? Maybe. We have to go now, there is no time to talk.';
const PL = 'Dokąd idziesz? Mówiłem ci, żebyś na mnie tu czekała. Wiem, ale nie mogłam zostać. Oni nas szukali. Myślisz, że znajdą samochód przed świtem? Może. Musimy już iść, nie ma czasu na rozmowę, to jest ważne i tak już wiesz.';

test('Wykrywanie języka: PL, EN, za krótka próbka, inny język', () => {
  assert.equal(detectLanguage(PL).lang, 'pl');
  assert.equal(detectLanguage(EN).lang, 'en');
  assert.equal(detectLanguage('Hello there').reason, 'short');
  assert.equal(detectLanguage('Der Mann geht nach Hause und die Frau bleibt hier, weil sie müde ist und schlafen will, aber er sagt nein, das ist nicht gut für uns beide heute Abend').lang, null);
});

test('Sufiksy w nazwach: .en .eng .english .pl .pol .polish [PL] forced SDH', () => {
  assert.equal(tokensInfo(['eng']).lang, 'en');
  assert.equal(tokensInfo(['Polish']).lang, 'pl');
  assert.equal(tokensInfo(['[PL]']).lang, 'pl');
  assert.deepEqual(tokensInfo(['pl', 'forced']), {lang: 'pl', conflict: false, forced: true, sdh: false});
  assert.equal(tokensInfo(['en', 'SDH']).sdh, true);
  assert.equal(tokensInfo(['en', 'pl']).lang, null, 'conflicting codes give no language');
});

test('Dopasowanie napisów do filmu: dokładna podstawa nazwy, najdłuższe dopasowanie', () => {
  const f = n => ({name: n, rel: n});
  const files = ['Ep01.mkv', 'Ep01 Extended.mkv', 'Ep01.pl.srt', 'Ep01 [PL].srt', 'Ep01 Extended.en.srt', 'Ep010.pl.srt', 'Other.srt'].map(f);
  const m = matchSidecars(files);
  assert.deepEqual(m.get('Ep01.mkv').map(s => s.name), ['Ep01.pl.srt', 'Ep01 [PL].srt']);
  assert.deepEqual(m.get('Ep01 Extended.mkv').map(s => [s.name, s.tokens]), [['Ep01 Extended.en.srt', ['en']]]);
});

test('Statusy: pełne PL, forced, brak PL, niepewne, brak źródła, błąd, bitmapy', () => {
  const en = {lang: 'en', textBased: true, forced: false, valid: true};
  const pl = {lang: 'pl', textBased: true, forced: false, valid: true};
  assert.equal(computeStatus([en, pl]), 'HAS_TARGET');
  assert.equal(computeStatus([en, {...pl, forced: true}]), 'TARGET_FORCED_ONLY');
  assert.equal(computeStatus([en]), 'MISSING_TARGET');
  assert.equal(computeStatus([en, {...pl, uncertain: true}]), 'UNKNOWN');
  assert.equal(computeStatus([{...en, forced: true}]), 'NO_SOURCE');
  assert.equal(computeStatus([]), 'NO_SOURCE');
  assert.equal(computeStatus([], 'ffprobe failed'), 'INVALID');
  assert.equal(computeStatus([{...en, valid: false}]), 'INVALID');

  const probe = {streams: [
    {index: 2, codec_type: 'subtitle', codec_name: 'hdmv_pgs_subtitle', tags: {language: 'pol'}, disposition: {}},
    {index: 3, codec_type: 'subtitle', codec_name: 'hdmv_pgs_subtitle', tags: {language: 'eng'}, disposition: {}},
    {index: 4, codec_type: 'subtitle', codec_name: 'subrip', tags: {language: 'eng', title: 'English SDH'}, disposition: {hearing_impaired: 1}},
    {index: 5, codec_type: 'subtitle', codec_name: 'subrip', tags: {language: 'eng'}, disposition: {forced: 1}},
    {index: 6, codec_type: 'subtitle', codec_name: 'subrip', tags: {language: 'eng'}, disposition: {}},
    {index: 1, codec_type: 'audio', codec_name: 'aac'},
  ]};
  const tracks = tracksFromProbe(probe);
  assert.equal(tracks.length, 5);
  assert.deepEqual(tracks.map(t => [t.lang, t.bitmap, t.textBased]).slice(0, 2), [['pl', true, false], ['en', true, false]]);
  assert.equal(computeStatus(tracks), 'HAS_TARGET', 'PL bitmap counts as present');
  assert.equal(computeStatus(tracks.slice(1)), 'MISSING_TARGET');
  assert.equal(bestSource(tracks.slice(1)).streamIndex, 6, 'prefers full non-SDH text track over SDH, forced and bitmap');
  assert.equal(computeStatus(tracksFromProbe({streams: [{index: 2, codec_type: 'subtitle', codec_name: 'hdmv_pgs_subtitle', tags: {language: 'eng'}}]})), 'NO_SOURCE', 'EN bitmap is not a text source');
});

test('Napisy obok pliku: kodowanie Windows-1250 zgadnięte, sprzeczność nazwy i treści', () => {
  const decoded = decodeSubtitle(cp1250(srt([PL])));
  assert.equal(decoded.encoding, 'windows-1250');
  assert.equal(decoded.guessed, true);
  assert.match(decoded.text, /Dokąd idziesz/);
  const fake = analyzeSidecar({rel: 'a.pl.srt', tokens: ['pl']}, srt([EN, EN]), 'srt');
  assert.equal(fake.uncertain, true);
  assert.equal(fake.langSource, 'conflict');
  const noName = analyzeSidecar({rel: 'a.srt', tokens: []}, srt([PL, PL]), 'srt');
  assert.deepEqual([noName.lang, noName.langSource, noName.uncertain], ['pl', 'text', false]);
  const broken = analyzeSidecar({rel: 'a.en.srt', tokens: ['en']}, 'not subtitles', 'srt');
  assert.equal(broken.valid, false);
});

test('Ścieżki: traversal, ścieżki absolutne, symlinki poza folderem, cały system plików', async () => {
  const base = mkdtempSync(join(tmpdir(), 'subflow-fs-'));
  const root = join(base, 'root');
  mkdirSync(join(root, 'in'), {recursive: true});
  mkdirSync(join(base, 'out'));
  writeFileSync(join(base, 'out', 'x.srt'), 'x');
  symlinkSync(join(base, 'out'), join(root, 'escape'));
  symlinkSync(join(root, 'in'), join(root, 'inner-link'));
  const logs = [];
  const roots = parseRoots(`Media=${root},Bad=relative/path,Root=/,Missing=${join(base, 'nope')}`, m => logs.push(m));
  assert.equal(roots.length, 1);
  assert.equal(logs.length, 3);
  const r = roots[0];
  for (const bad of ['../out', '/etc/passwd', 'in/../../out', 'a\\b', 'x\0y']) assert.throws(() => cleanRel(bad), /Invalid path/);
  await assert.rejects(resolveSafe(r, 'escape/x.srt'), /outside/);
  assert.equal((await resolveSafe(r, 'inner-link')).rel, 'inner-link');
  const listing = await listDir(r, '');
  assert.deepEqual(listing.dirs.map(d => d.name), ['in', 'inner-link'], 'link leading outside is hidden');
});

test('Zapis obok filmu: bez nadpisywania, plik tymczasowy sprzątnięty, brak zapisu przez symlink', async () => {
  const base = mkdtempSync(join(tmpdir(), 'subflow-w-'));
  const root = join(base, 'root');
  mkdirSync(join(root, 'show'), {recursive: true});
  mkdirSync(join(base, 'out'));
  symlinkSync(join(base, 'out'), join(root, 'show', 'evil'));
  const [r] = parseRoots(`M=${root}`);
  assert.deepEqual(await writeNoOverwrite(r, 'show/Ep.pl.srt', 'first'), {state: 'written'});
  assert.equal(readFileSync(join(root, 'show', 'Ep.pl.srt'), 'utf8'), 'first');
  const second = await writeNoOverwrite(r, 'show/Ep.pl.srt', 'second');
  assert.equal(second.state, 'conflict');
  assert.equal(readFileSync(join(root, 'show', 'Ep.pl.srt'), 'utf8'), 'first', 'existing file is not overwritten');
  assert.deepEqual(readdirSync(join(root, 'show')).sort(), ['Ep.pl.srt', 'evil'], 'no temporary files left');
  assert.equal((await writeNoOverwrite(r, 'show/evil/Ep.pl.srt', 'x')).state, 'error');
  assert.equal(existsSync(join(base, 'out', 'Ep.pl.srt')), false, 'nothing written outside the root');
  assert.equal((await writeNoOverwrite(r, 'show/.hidden.srt', 'x')).state, 'error');
  assert.equal((await writeNoOverwrite(r, 'show/Ep.pl.mkv', 'x')).state, 'error');
  assert.equal((await writeNoOverwrite(r, 'missing/Ep.pl.srt', 'x')).state, 'error');
});

test('Folder podpięty pod /media działa bez MEDIA_ROOTS; pusty folder i puste foldery systemowe są pomijane', async () => {
  const {mkdtempSync, mkdirSync} = await import('node:fs');
  const {tmpdir} = await import('node:os');
  const {join: j} = await import('node:path');
  const dir = mkdtempSync(j(tmpdir(), 'media-default-'));
  assert.equal(defaultRoots(dir), '', 'empty folder: no media root');
  for (const n of ['cdrom', 'floppy', 'usb']) mkdirSync(j(dir, n));
  assert.equal(defaultRoots(dir), '', 'only Alpine mount points: no media root');
  mkdirSync(j(dir, 'Seriale'));
  assert.equal(defaultRoots(dir), `Multimedia=${dir}`);
  assert.equal(parseRoots(defaultRoots(dir))[0].name, 'Multimedia');
  assert.equal(defaultRoots(undefined), '');
  assert.equal(defaultRoots('relative'), '');
});
