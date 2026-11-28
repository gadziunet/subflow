import {test} from 'node:test';
import assert from 'node:assert/strict';
import {translateFile, parse, outputName} from '../src/server/subtitles.mjs';

const upper = async items => items.map(x => x.toUpperCase());

function recorder() {
  const sent = [];
  const fn = async items => {
    sent.push(...items);
    return items.map(x => 'PL:' + x);
  };
  return {sent, fn};
}

test('SRT: BOM na początku pliku nie psuje parsowania', async () => {
  const src = '﻿1\n00:00:01,000 --> 00:00:02,000\nHello\n';
  assert.equal(await translateFile(src, 'srt', upper), src.replace('Hello', 'HELLO'));
});

test('SRT: znaczniki czasu z kropką i CRLF zostają bez zmian', async () => {
  const src = '1\r\n00:00:01.000 --> 00:00:02.000\r\nHello\r\n\r\n2\r\n00:00:03,000 --> 00:00:04,000\r\nBye\r\n';
  assert.equal(await translateFile(src, 'srt', upper), src.replace('Hello', 'HELLO').replace('Bye', 'BYE'));
});

test('SRT: polskie znaki przechodzą bez zmian', async () => {
  const src = '1\n00:00:01,000 --> 00:00:02,000\nZażółć gęślą jaźń\n';
  assert.equal(await translateFile(src, 'srt', async a => a), src);
});

test('ASS: przecinki w tekście i linie Comment', async () => {
  const src = '[Script Info]\nTitle: x\n\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n' +
    'Dialogue: 0,0:00:01.00,0:00:02.00,Default,,0,0,0,,Well, yes, no\n' +
    'Comment: 0,0:00:01.00,0:00:02.00,Default,,0,0,0,,skip me\n';
  const out = await translateFile(src, 'ass', upper);
  assert.match(out, /,,WELL, YES, NO\n/);
  assert.match(out, /,,skip me\n/);
  assert.match(out, /^\[Script Info\]\nTitle: x\n/);
});

test('ASS: nieobsługiwany Format bez Text na końcu jest odrzucany', () => {
  assert.throws(() => parse('[Events]\nFormat: Text, Start\nDialogue: a, 0:00:01.00\n', 'ass'), /Unsupported/);
});

test('VTT: nagłówek, identyfikator cue i STYLE zostają', async () => {
  const src = 'WEBVTT - Tytuł\n\nSTYLE\n::cue { color: red }\n\nintro\n00:01.000 --> 00:02.000 align:start\nHi\n';
  assert.equal(await translateFile(src, 'vtt', upper), src.replace('\nHi\n', '\nHI\n'));
});

test('Pusty plik zgłasza błąd', () => {
  assert.throws(() => parse('', 'srt'), /No supported dialogue/);
});

test('Zła liczba linii od modelu: porcja jest dzielona i tłumaczona ponownie', async () => {
  let srt = '';
  for (let i = 1; i <= 10; i++) srt += `${i}\n00:00:0${i % 10},000 --> 00:00:0${i % 10},500\nLine ${i}\n\n`;
  const flaky = async t => (t.length > 3 ? t.slice(1) : t.map(x => 'PL ' + x));
  const out = await translateFile(srt, 'srt', flaky);
  assert.equal((out.match(/PL Line/g) || []).length, 10);
});

test('Anulowanie i błąd HTTP dostawcy przerywają tłumaczenie bez ponawiania', async () => {
  const src = '1\n00:00:01,000 --> 00:00:02,000\nA\n\n2\n00:00:03,000 --> 00:00:04,000\nB\n';
  let calls = 0;
  await assert.rejects(translateFile(src, 'srt', async () => { calls++; throw Error('Provider HTTP 429: limit'); }), /429/);
  assert.equal(calls, 1);
  await assert.rejects(translateFile(src, 'srt', async () => { throw Error('Cancelled'); }), /Cancelled/);
});

test('Nazwy: sufiks przed rozszerzeniem', () => {
  assert.equal(outputName('EP01.srt', '.PL'), 'EP01.PL.srt');
  assert.equal(outputName('EP01.ass', '_Polish'), 'EP01_Polish.ass');
  assert.throws(() => outputName('a.srt', '/x'));
  assert.throws(() => outputName('a.txt', '.PL'));
});

test('ZNANY BŁĄD: SRT bez pustej linii między cue - numer cue trafia do tłumaczenia', {todo: 'naprawić w parserze 2.0'}, async () => {
  const r = recorder();
  await translateFile('1\n00:00:01,000 --> 00:00:02,000\nHello\n2\n00:00:03,000 --> 00:00:04,000\nBye\n', 'srt', r.fn);
  assert.deepEqual(r.sent, ['Hello', 'Bye']);
});

test('ZNANY BŁĄD: ASS rysunki \\p1 są wysyłane do tłumaczenia', {todo: 'naprawić w parserze 2.0'}, async () => {
  const r = recorder();
  await translateFile('[Events]\nFormat: Layer, Start, End, Style, Text\nDialogue: 0,0:00:01.00,0:00:02.00,Default,{\\p1}m 0 0 l 10 0{\\p0}Hi\n', 'ass', r.fn);
  assert.deepEqual(r.sent, ['Hi']);
});

test('OGRANICZENIE: wielowierszowy dialog jest tłumaczony linia po linii', {todo: 'cały cue jako jedna jednostka w 2.0'}, async () => {
  const r = recorder();
  await translateFile('1\n00:00:01,000 --> 00:00:02,000\nI think that\nwe should go.\n', 'srt', r.fn);
  assert.equal(r.sent.length, 1);
});

test('OGRANICZENIE: tekst rozdzielony tagami jest wysyłany w kawałkach', {todo: 'placeholdery dla tagów w 2.0'}, async () => {
  const r = recorder();
  await translateFile('1\n00:00:01,000 --> 00:00:02,000\nI <i>really</i> mean it\n', 'srt', r.fn);
  assert.equal(r.sent.length, 1);
});

test('OGRANICZENIE: pusty sufiks daje nazwę identyczną ze źródłem', {todo: 'blokada nadpisania źródła w 2.0'}, () => {
  assert.throws(() => outputName('a.srt', ''));
});

test('OGRANICZENIE: istniejący kod języka nie jest zastępowany', {todo: 'tryb zamiany .en -> .pl w 2.0'}, () => {
  assert.equal(outputName('EP01.en.srt', '.pl'), 'EP01.pl.srt');
});
