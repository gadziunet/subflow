import {test} from 'node:test';import assert from 'node:assert/strict';import {translateFile,outputName} from '../src/server/subtitles.mjs';const fake=async a=>a.map(x=>x.toUpperCase());
test('SRT timestamps and HTML tags',async()=>{let x='1\r\n00:00:01,000 --> 00:00:02,000\r\n<i>hello</i>\r\n';assert.equal(await translateFile(x,'srt',fake),x.replace('hello','HELLO'));});
test('ASS formatting',async()=>{let x='[Events]\nFormat: Layer, Start, End, Style, Text\nDialogue: 0,0:00:01.00,0:00:02.00,Default,{\\i1}hello\\Nworld\n';assert.equal(await translateFile(x,'ass',fake),x.replace('hello','HELLO').replace('world','WORLD'));});
test('VTT metadata',async()=>{let x='WEBVTT\n\nNOTE keep\ncomment\n\n00:01.000 --> 00:02.000 align:start\nhello\n';assert.equal(await translateFile(x,'vtt',fake),x.replace('hello','HELLO'));});
test('suffix and invalid characters',()=>{assert.equal(outputName('Ep.01.srt','.PL'),'Ep.01.PL.srt');assert.throws(()=>outputName('a.srt','/bad'));});
