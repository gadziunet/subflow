import {execFileSync} from 'node:child_process';
import {mkdirSync, writeFileSync, symlinkSync, mkdtempSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';

export function hasFfmpeg() {
  try {
    execFileSync('ffmpeg', ['-version'], {stdio: 'ignore'});
    execFileSync('ffprobe', ['-version'], {stdio: 'ignore'});
    return true;
  } catch {
    return false;
  }
}

const EN = [
  'Where are you going? I told you to wait for me here.',
  'I know, but I could not stay. They were looking for us.',
  'Do you think they will find the car before morning?',
  'Maybe. We have to go now, there is no time to talk.',
  'Okay. Just tell me what you want me to do and I will do it.',
  'Get in the car and do not look back. We are leaving tonight.',
];
const PL = [
  'Dokąd idziesz? Mówiłem ci, żebyś na mnie tu czekała.',
  'Wiem, ale nie mogłam zostać. Oni nas szukali.',
  'Myślisz, że znajdą samochód przed świtem?',
  'Może. Musimy już iść, nie ma czasu na rozmowę.',
  'Dobrze. Powiedz mi tylko, co mam zrobić, a to zrobię.',
  'Wsiadaj do samochodu i nie oglądaj się. Wyjeżdżamy dziś w nocy.',
];

export function srt(lines) {
  return lines.map((l, i) => `${i + 1}\n00:00:0${i},100 --> 00:00:0${i},900\n${l}\n`).join('\n');
}

function video(dir, name, subs = []) {
  const args = ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=black:s=32x32:d=1'];
  subs.forEach((s, i) => {
    const file = join(dir, `.sub${i}-${name}.srt`);
    writeFileSync(file, srt(s.lines));
    args.push('-i', file);
  });
  args.push('-map', '0:v');
  subs.forEach((_, i) => args.push('-map', `${i + 1}:s`));
  args.push('-c:v', 'mpeg4', '-c:s', name.endsWith('.mp4') ? 'mov_text' : 'srt');
  subs.forEach((s, i) => {
    if (s.lang) args.push(`-metadata:s:s:${i}`, `language=${s.lang}`);
    if (s.forced) args.push(`-disposition:s:${i}`, 'forced');
  });
  args.push(join(dir, name));
  execFileSync('ffmpeg', args);
  return join(dir, name);
}

export function makeLibrary() {
  const base = mkdtempSync(join(tmpdir(), 'subflow-media-'));
  const root = join(base, 'seriale');
  const a = join(root, 'Show A', 'Season 1');
  const b = join(root, 'Show B');
  const outside = join(base, 'outside');
  for (const d of [a, b, outside]) mkdirSync(d, {recursive: true});

  video(a, 'Show.S01E01.mkv', [{lines: EN, lang: 'eng'}]);
  video(a, 'Show.S01E02.mkv', [{lines: EN, lang: 'eng'}, {lines: PL, lang: 'pol'}]);
  video(a, 'Show.S01E03.mkv', [{lines: EN, lang: 'eng'}]);
  writeFileSync(join(a, 'Show.S01E03.pl.srt'), srt(PL));
  video(a, 'Show.S01E04.mkv', [{lines: EN, lang: 'eng'}]);
  writeFileSync(join(a, 'Show.S01E04.pl.forced.srt'), srt(PL.slice(0, 2)));
  video(a, 'Show.S01E05.mkv', [{lines: EN}]);
  video(a, 'Show.S01E06.mkv');
  video(a, 'Show.S01E07.mp4', [{lines: EN, lang: 'eng'}]);
  video(a, 'Show.S01E08.mkv', [{lines: EN, lang: 'eng'}]);
  writeFileSync(join(a, 'Show.S01E08.pl.srt'), srt(EN));
  video(a, 'Show.S01E09.mkv');
  writeFileSync(join(a, 'Show.S01E09.en.srt'), srt(EN));
  writeFileSync(join(a, 'Show.S01E09.Polish.srt'), cp1250(srt(PL)));
  video(a, 'Show.S01E10.mkv', [{lines: EN, lang: 'fre'}]);

  video(b, 'Other.E01.mkv', [{lines: EN, lang: 'eng'}]);
  video(b, 'Other.E02.mkv', [{lines: EN, lang: 'eng'}]);

  writeFileSync(join(outside, 'secret.srt'), srt(EN));
  video(outside, 'Outside.mkv', [{lines: EN, lang: 'eng'}]);
  symlinkSync(outside, join(root, 'Show B', 'link-outside'));
  symlinkSync(join(outside, 'Outside.mkv'), join(b, 'Other.E03.mkv'));
  return {base, root, outside, showA: 'Show A/Season 1', showB: 'Show B'};
}

const CP1250 = {ą: 0xb9, ć: 0xe6, ę: 0xea, ł: 0xb3, ń: 0xf1, ó: 0xf3, ś: 0x9c, ź: 0x9f, ż: 0xbf, Ą: 0xa5, Ć: 0xc6, Ę: 0xca, Ł: 0xa3, Ń: 0xd1, Ó: 0xd3, Ś: 0x8c, Ź: 0x8f, Ż: 0xaf};

export function cp1250(text) {
  return Buffer.from([...text].map(ch => CP1250[ch] ?? ch.charCodeAt(0)));
}
