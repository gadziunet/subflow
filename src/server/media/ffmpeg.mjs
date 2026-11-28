import {execFile} from 'node:child_process';

const TEXT_CODECS = new Set(['subrip', 'srt', 'ass', 'ssa', 'webvtt', 'mov_text', 'text']);
const BITMAP_CODECS = new Set(['hdmv_pgs_subtitle', 'dvd_subtitle', 'dvb_subtitle', 'xsub', 'pgssub', 'dvdsub']);

function run(cmd, args, {timeout = 30000, maxBuffer = 4 * 1024 * 1024} = {}) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, {timeout, maxBuffer, encoding: 'buffer', windowsHide: true}, (error, stdout, stderr) => {
      if (error) {
        error.stderr = String(stderr || '').slice(-300);
        reject(error);
      } else {
        resolve(stdout);
      }
    });
  });
}

let available = null;
export async function ffmpegAvailable() {
  if (available === null) {
    try {
      await run('ffprobe', ['-version'], {timeout: 5000});
      await run('ffmpeg', ['-version'], {timeout: 5000});
      available = true;
    } catch {
      available = false;
    }
  }
  return available;
}

export function normalizeLang(code) {
  const c = String(code || '').toLowerCase();
  if (!c || c === 'und' || c === 'unk' || c === 'mis' || c === 'zxx') return null;
  const map = {eng: 'en', en: 'en', pol: 'pl', pl: 'pl', ger: 'de', deu: 'de', fre: 'fr', fra: 'fr', spa: 'es', ita: 'it', por: 'pt',
    rus: 'ru', jpn: 'ja', kor: 'ko', chi: 'zh', zho: 'zh', tha: 'th', vie: 'vi', ukr: 'uk', tur: 'tr', dut: 'nl', nld: 'nl',
    swe: 'sv', cze: 'cs', ces: 'cs', hun: 'hu', ind: 'id', fil: 'tl', tgl: 'tl', hin: 'hi'};
  return map[c] || (/^[a-z]{2}$/.test(c) ? c : c.slice(0, 3));
}

export function tracksFromProbe(json) {
  return (json?.streams || [])
    .filter(s => s.codec_type === 'subtitle')
    .map(s => {
      const codec = String(s.codec_name || '').toLowerCase();
      const title = s.tags?.title || '';
      const d = s.disposition || {};
      const lang = normalizeLang(s.tags?.language);
      return {
        kind: 'embedded',
        streamIndex: s.index,
        codec,
        format: codec === 'ass' || codec === 'ssa' ? 'ass' : 'srt',
        textBased: TEXT_CODECS.has(codec),
        bitmap: BITMAP_CODECS.has(codec),
        lang,
        langSource: lang ? 'metadata' : null,
        uncertain: !lang,
        title,
        forced: !!d.forced || /\bforced\b/i.test(title),
        sdh: !!d.hearing_impaired || /\b(sdh|hi|cc)\b/i.test(title),
        isDefault: !!d.default,
      };
    });
}

export async function probe(file) {
  const out = await run('ffprobe', ['-v', 'error', '-print_format', 'json', '-show_streams', '-select_streams', 's', '--', file], {timeout: 30000});
  return tracksFromProbe(JSON.parse(out.toString('utf8')));
}

export async function extract(file, streamIndex, format, maxBytes) {
  const codec = format === 'ass' ? 'ass' : 'srt';
  const out = await run('ffmpeg', ['-nostdin', '-v', 'error', '-i', file, '-map', `0:${Number(streamIndex)}`, '-c:s', codec, '-f', codec, '-'], {
    timeout: 180000,
    maxBuffer: maxBytes,
  });
  return out.toString('utf8');
}
