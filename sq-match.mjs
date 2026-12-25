#!/usr/bin/env node
/**
 * sq-match — map a vendor security questionnaire to your own answer library.
 *
 * Zero dependencies, Node 18+.
 *
 *   node sq-match.mjs --questions questionnaire.csv --library answer-library.csv --out triage.csv
 *
 * It never writes new answers. It only finds, for each incoming question, the
 * closest row you already wrote, copies that row's answer verbatim, and tells
 * you how confident the match is. Anything below the "high" threshold is
 * marked REVIEW or NO_MATCH so a human looks at it before it is returned to a
 * customer.
 *
 * Exit codes: 0 ok, 1 usage/input error, 2 --fail-on-nomatch triggered.
 */

import { readFileSync, writeFileSync } from 'node:fs';
import process from 'node:process';

const STOP = new Set(
  'a an the and or of to in on for with is are was were be been being do does did you your we our us their its it this that these those if then than as at by from an any all have has had not can could should would will shall may might must what which who whom how when where why so such there here into over under about per'.split(' ')
);

function usage(msg) {
  if (msg) console.error('sq-match: ' + msg);
  console.error(
    'Usage: node sq-match.mjs --questions Q.csv --library L.csv [--out triage.csv] ' +
      '[--high 0.62] [--review 0.42] [--delimiter ,] [--fail-on-nomatch]\n' +
      '  Q.csv  needs a header row with a question column (e.g. "Question" or "Question ID,Question")\n' +
      '  L.csv  needs a header row with a question column and an answer column\n' +
      '         (e.g. "ID,Question,Answer" or "Ref,Buyer Prompt,Paste-Ready Sample Answer")'
  );
  process.exit(1);
}

function arg(name, dflt = null) {
  const i = process.argv.indexOf('--' + name);
  if (i === -1) return dflt;
  const v = process.argv[i + 1];
  return v === undefined || v.startsWith('--') ? true : v;
}

/* ----------------------------- tiny CSV codec ---------------------------- */

export function parseCSV(text, delim = ',') {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; } else { quoted = false; }
      } else field += c;
    } else if (c === '"') {
      quoted = true;
    } else if (c === delim) {
      row.push(field); field = '';
    } else if (c === '\n') {
      row.push(field); field = ''; rows.push(row); row = [];
    } else if (c === '\r') {
      /* swallow CR */
    } else field += c;
  }
  if (field.length || row.length) { row.push(field); rows.push(row); }
  return rows.filter((r) => r.length > 1 || (r.length === 1 && r[0].trim() !== ''));
}

function csvCell(v) {
  const s = v == null ? '' : String(v);
  return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

/* --------------------------- column auto-detection ----------------------- */

function findCol(header, exact, contains) {
  const h = header.map((x) => x.toLowerCase().replace(/\s+/g, ' ').trim());
  for (const p of exact) {
    const i = h.indexOf(p);
    if (i !== -1) return i;
  }
  for (const p of contains) {
    const i = h.findIndex((x) => x.includes(p));
    if (i !== -1) return i;
  }
  return -1;
}

function detect(header) {
  const id = findCol(
    header,
    ['id', 'qid', 'q id', 'q#', 'ref', 'reference', 'no', 'number', 'question id', 'control', 'control ref'],
    ['qid', 'control ref']
  );
  const q = findCol(
    header,
    ['question', 'question text', 'prompt', 'buyer prompt', 'requirement', 'item', 'questions'],
    ['question', 'prompt', 'requirement']
  );
  const a = findCol(
    header,
    ['answer', 'answer text', 'sample answer', 'paste-ready sample answer', 'response', 'reply', 'suggested answer'],
    ['answer', 'response', 'reply']
  );
  return { id, q, a };
}

/* ------------------------------- text math ------------------------------- */

export function norm(s) {
  return String(s || '').toLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
}

function stem(w) {
  if (w.length > 4) {
    if (w.endsWith('ing')) return w.slice(0, -3);
    if (w.endsWith('ied')) return w.slice(0, -3) + 'y';
    if (w.endsWith('ed')) return w.slice(0, -2);
    if (w.endsWith('ies')) return w.slice(0, -3) + 'y';
    if (w.endsWith('es')) return w.slice(0, -2);
    if (w.endsWith('s')) return w.slice(0, -1);
  }
  return w;
}

export function tokens(s) {
  return norm(s).split(' ').filter((t) => t && !STOP.has(t)).map(stem);
}

function bigrams(s) {
  const t = norm(s).replace(/\s/g, '');
  const out = [];
  for (let i = 0; i < t.length - 1; i++) out.push(t.slice(i, i + 2));
  return out;
}

function dice(a, b) {
  if (!a.length || !b.length) return 0;
  const m = new Map();
  for (const g of a) m.set(g, (m.get(g) || 0) + 1);
  let hit = 0;
  for (const g of b) {
    const n = m.get(g) || 0;
    if (n > 0) { hit++; m.set(g, n - 1); }
  }
  return (2 * hit) / (a.length + b.length);
}

export function similarity(q, libQ) {
  const A = new Set(tokens(q));
  const B = new Set(tokens(libQ));
  if (!A.size || !B.size) return 0;
  let inter = 0;
  for (const t of A) if (B.has(t)) inter++;
  const recall = inter / A.size;
  const precision = inter / B.size;
  const f1 = recall + precision ? (2 * recall * precision) / (recall + precision) : 0;
  const bg = dice(bigrams(q), bigrams(libQ));
  return 0.55 * f1 + 0.45 * bg;
}

/* --------------------------------- main ---------------------------------- */

function loadTable(path, what, delim) {
  const raw = readFileSync(path, 'utf8').replace(/^\uFEFF/, '');
  const rows = parseCSV(raw, delim);
  if (rows.length < 2) usage(what + ' "' + path + '" has no data rows');
  const header = rows[0];
  const cols = detect(header);
  if (cols.q === -1) usage(what + ' "' + path + '" has no question column; saw headers: ' + header.join(' | '));
  return { header, cols, body: rows.slice(1) };
}

function main() {
  if (process.argv.includes('--help') || process.argv.includes('-h')) usage();
  const qPath = arg('questions');
  const lPath = arg('library');
  if (!qPath || qPath === true || !lPath || lPath === true) usage('--questions and --library are required');
  const delim = arg('delimiter', ',');
  const high = Number(arg('high', 0.62));
  const review = Number(arg('review', 0.42));
  const outPath = arg('out', null);
  const failOnNoMatch = process.argv.includes('--fail-on-nomatch');

  const Q = loadTable(qPath, 'questionnaire', delim);
  const L = loadTable(lPath, 'answer library', delim);
  if (L.cols.a === -1)
    usage('answer library "' + lPath + '" has no answer column; saw headers: ' + L.header.join(' | '));

  const lib = L.body.map((r, i) => ({
    n: i + 1,
    id: L.cols.id !== -1 ? (r[L.cols.id] || '').trim() : 'L' + (i + 1),
    q: (r[L.cols.q] || '').trim(),
    a: (r[L.cols.a] || '').trim(),
    toks: tokens(r[L.cols.q] || ''),
  }));

  // Duplicate detection on the incoming questionnaire.
  const seen = new Map();
  for (const r of Q.body) {
    const k = norm(r[Q.cols.q]);
    seen.set(k, (seen.get(k) || 0) + 1);
  }

  const out = [];
  const counts = { ID_MATCH: 0, AUTOMATCH: 0, REVIEW: 0, NO_MATCH: 0, DUP: 0 };

  Q.body.forEach((r, i) => {
    const qid = Q.cols.id !== -1 ? (r[Q.cols.id] || '').trim() : 'Q' + (i + 1);
    const q = (r[Q.cols.q] || '').trim();
    if (!q) return;

    let best = null;
    let bestScore = 0;
    for (const l of lib) {
      const s = similarity(q, l.q);
      if (s > bestScore) { bestScore = s; best = l; }
    }

    let exactId = L.cols.id !== -1 ? lib.find((l) => l.id && l.id.toLowerCase() === qid.toLowerCase()) : null;
    if (exactId) { best = exactId; bestScore = 1; }

    let status;
    if (exactId) status = 'ID_MATCH';
    else if (bestScore >= high) status = 'AUTOMATCH';
    else if (bestScore >= review) status = 'REVIEW';
    else status = 'NO_MATCH';

    const dup = (seen.get(norm(q)) || 0) > 1;
    if (dup) counts.DUP++;
    counts[status]++;

    out.push({
      q_id: qid,
      status: dup ? status + '+DUP' : status,
      score: bestScore.toFixed(2),
      question: q,
      matched_id: status === 'NO_MATCH' ? '' : best.id,
      matched_question: status === 'NO_MATCH' ? '' : best.q,
      matched_answer: status === 'NO_MATCH' ? '' : best.a,
    });
  });

  const cols = ['q_id', 'status', 'score', 'question', 'matched_id', 'matched_question', 'matched_answer'];
  const csv = [cols.join(',')]
    .concat(out.map((o) => cols.map((c) => csvCell(o[c])).join(',')))
    .join('\n') + '\n';

  if (outPath && outPath !== true) writeFileSync(outPath, csv, 'utf8');
  else process.stdout.write(csv);

  const total = out.length;
  console.error(
    'sq-match: ' + total + ' questions -> ' +
      counts.AUTOMATCH + ' auto, ' + counts.ID_MATCH + ' by id, ' +
      counts.REVIEW + ' review, ' + counts.NO_MATCH + ' no match, ' + counts.DUP + ' duplicate' +
      (outPath && outPath !== true ? ' -> ' + outPath : '')
  );

  if (failOnNoMatch && counts.NO_MATCH > 0) process.exit(2);
}

if (import.meta.url === `file://${process.argv[1]}`) main();
