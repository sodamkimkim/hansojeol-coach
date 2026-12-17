// Builds a stored-song fixture (as the app saves it) from a separated vocal, for fast UI tests.
import fs from 'node:fs';
import { buildReference } from '../js/analysis.js';
import { decode } from './util.mjs';
const [vocalFile, out, title = 'fishin', duration = '133'] = process.argv.slice(2);
const [v] = decode(vocalFile, 16000, 1);
const ref = buildReference(v);
const i16 = Int16Array.from(v, (x) => Math.max(-32768, Math.min(32767, Math.round(x * 32767))));
const enc = (ta) => Buffer.from(ta.buffer, ta.byteOffset, ta.byteLength).toString('base64');
const refJ = { ...ref, midi: enc(ref.midi), rmsDb: enc(ref.rmsDb), spr: enc(ref.spr), hnr: enc(ref.hnr) };
fs.writeFileSync(out, JSON.stringify({ id: 'fixture1', title, createdAt: Date.now(), duration: Number(duration), ref: refJ, vocal: enc(i16), lyrics: '', last: {}, history: [], range: [0, ref.phrases.length - 1] }));
console.log('fixture phrases', ref.phrases.length);
