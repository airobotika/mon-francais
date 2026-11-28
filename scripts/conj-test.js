#!/usr/bin/env node
// Conjugation engine test: runs the code between /*ENGINE*/ and /*END ENGINE*/ in public/index.html
// (plus the text helpers above it) and checks known forms in every tense.
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
const start = html.indexOf("'use strict';");
const end = html.indexOf('/*END ENGINE*/');
const listStart = html.indexOf('const BUILTIN=');
const listEnd = html.indexOf('\n', listStart);
if (start < 0 || end < 0 || listStart < 0) throw new Error('engine markers not found in index.html');
// answer checking for the drill (checkForm) lives further down the page
const cfStart = html.indexOf('const SUBJRE=');
const cfEnd = html.indexOf("return'bad'}", cfStart) + "return'bad'}".length;
const code = html.slice(start, end) + '\n' + html.slice(listStart, listEnd) + '\n' + html.slice(cfStart, cfEnd) +
  '\nthis.API={conjugate,TENSES,BUILTIN,subjT,fullFormT,speakT,checkWord,checkForm};';
const ctx = { document: { querySelector: () => null, querySelectorAll: () => [] }, S: { settings: { article: true } } };
vm.createContext(ctx);
vm.runInContext(code, ctx);
const { conjugate, TENSES, BUILTIN, fullFormT, speakT, checkWord, checkForm } = ctx.API;

let fails = 0, n = 0;
const P = { je: 0, tu: 1, il: 2, nous: 3, vous: 4, ils: 5 };
function eq(verb, tense, person, want) {
  n++;
  const c = conjugate(verb);
  const got = c && c[tense] && c[tense][P[person]] ? c[tense][P[person]][0] : null;
  if (got !== want) { fails++; console.log(`FAIL ${verb} ${tense} ${person}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`); }
}

// présent / imparfait / futur (regression)
eq('parler', 'pres', 'nous', 'parlons');
eq('manger', 'imp', 'nous', 'mangions');
eq('manger', 'imp', 'je', 'mangeais');
eq('commencer', 'imp', 'il', 'commençait');
eq('acheter', 'pres', 'je', 'achète');
eq('être', 'fs', 'nous', 'serons');
eq('venir', 'cond', 'je', 'viendrais');
// passé composé + compound tenses
eq('aller', 'pc', 'je', 'suis allé(e)');
eq('aller', 'pqp', 'je', 'étais allé(e)');
eq('avoir', 'fa', 'je', 'aurai eu');
eq('finir', 'cp', 'nous', 'aurions fini');
eq('se lever', 'pqp', 'je', "m'étais levé(e)");
eq('se lever', 'fa', 'il', 'se sera levé(e)');
eq('falloir', 'pqp', 'il', 'avait fallu');
eq('partir', 'cp', 'ils', 'seraient parti(e)s');
// passé simple
eq('parler', 'ps', 'il', 'parla');
eq('parler', 'ps', 'ils', 'parlèrent');
eq('manger', 'ps', 'je', 'mangeai');
eq('commencer', 'ps', 'nous', 'commençâmes');
eq('finir', 'ps', 'nous', 'finîmes');
eq('vendre', 'ps', 'ils', 'vendirent');
eq('être', 'ps', 'il', 'fut');
eq('être', 'ps', 'nous', 'fûmes');
eq('avoir', 'ps', 'ils', 'eurent');
eq('faire', 'ps', 'il', 'fit');
eq('prendre', 'ps', 'ils', 'prirent');
eq('comprendre', 'ps', 'je', 'compris');
eq('venir', 'ps', 'ils', 'vinrent');
eq('venir', 'ps', 'nous', 'vînmes');
eq('devenir', 'ps', 'il', 'devint');
eq('naître', 'ps', 'il', 'naquit');
eq('recevoir', 'ps', 'il', 'reçut');
eq('connaître', 'ps', 'je', 'connus');
eq('écrire', 'ps', 'il', 'écrivit');
eq('ouvrir', 'ps', 'il', 'ouvrit');
eq('aller', 'ps', 'ils', 'allèrent');
eq('envoyer', 'ps', 'je', 'envoyai');
eq('mourir', 'ps', 'il', 'mourut');
eq('falloir', 'ps', 'il', 'fallut');
eq('conduire', 'ps', 'il', 'conduisit');
eq('se lever', 'ps', 'il', 'se leva');
// subjonctif
eq('parler', 'subj', 'je', 'parle');
eq('parler', 'subj', 'nous', 'parlions');
eq('finir', 'subj', 'nous', 'finissions');
eq('finir', 'subj', 'il', 'finisse');
eq('être', 'subj', 'il', 'soit');
eq('avoir', 'subj', 'je', 'aie');
eq('aller', 'subj', 'je', 'aille');
eq('aller', 'subj', 'nous', 'allions');
eq('faire', 'subj', 'vous', 'fassiez');
eq('pouvoir', 'subj', 'ils', 'puissent');
eq('savoir', 'subj', 'je', 'sache');
eq('vouloir', 'subj', 'je', 'veuille');
eq('vouloir', 'subj', 'nous', 'voulions');
eq('venir', 'subj', 'ils', 'viennent');
eq('venir', 'subj', 'nous', 'venions');
eq('prendre', 'subj', 'je', 'prenne');
eq('boire', 'subj', 'nous', 'buvions');
eq('boire', 'subj', 'je', 'boive');
eq('manger', 'subj', 'nous', 'mangions');
eq('commencer', 'subj', 'vous', 'commenciez');
eq('payer', 'subj', 'je', 'paie');
eq('voir', 'subj', 'nous', 'voyions');
eq('falloir', 'subj', 'il', 'faille');
eq('se laver', 'subj', 'je', 'me lave');
eq('satisfaire', 'subj', 'il', 'satisfasse');
// impératif
eq('parler', 'impe', 'tu', 'parle');
eq('parler', 'impe', 'nous', 'parlons');
eq('finir', 'impe', 'tu', 'finis');
eq('aller', 'impe', 'tu', 'va');
eq('être', 'impe', 'tu', 'sois');
eq('être', 'impe', 'vous', 'soyez');
eq('avoir', 'impe', 'tu', 'aie');
eq('savoir', 'impe', 'nous', 'sachons');
eq('ouvrir', 'impe', 'tu', 'ouvre');
eq('prendre', 'impe', 'tu', 'prends');
eq('se lever', 'impe', 'tu', 'lève-toi');
eq('se lever', 'impe', 'nous', 'levons-nous');
eq("s'appeler", 'impe', 'vous', 'appelez-vous');
eq('pouvoir', 'impe', 'tu', null);
eq('falloir', 'impe', 'tu', null);
eq('parler', 'impe', 'je', null);

// participe présent
const ppr = (v, w) => { n++; const g = conjugate(v).ppr; if (g !== w) { fails++; console.log(`FAIL ${v} ppr: got ${g}, want ${w}`); } };
ppr('finir', 'finissant'); ppr('manger', 'mangeant'); ppr('être', 'étant'); ppr('avoir', 'ayant'); ppr('savoir', 'sachant'); ppr('falloir', null);

// subjects and spoken text
const ff = (t, k, f, w) => { n++; const g = fullFormT(t, k, f, false); if (g !== w) { fails++; console.log(`FAIL fullFormT ${t} ${k}: got ${g}, want ${w}`); } };
ff('subj', 0, 'aie', "que j'aie"); ff('subj', 2, 'soit', "qu'il/elle/on soit"); ff('subj', 1, 'sois', 'que tu sois'); ff('impe', 1, 'va', 'va'); ff('pres', 0, 'aime', "j'aime");
const sp = (t, k, f, w) => { n++; const g = speakT(t, k, f, false); if (g !== w) { fails++; console.log(`FAIL speakT ${t} ${k}: got ${g}, want ${w}`); } };
sp('subj', 5, 'aient', "qu'ils aient"); sp('pc', 0, 'suis allé(e)', 'je suis allé'); sp('impe', 3, 'levons-nous', 'levons-nous');

// punctuation never counts as a mistake; letters, accents, apostrophes still do
const cw = (user, fr, want) => { n++; const g = checkWord(user, fr).res; if (g !== want) { fails++; console.log(`FAIL checkWord ${JSON.stringify(user)} vs ${JSON.stringify(fr)}: got ${g}, want ${want}`); } };
cw('Moi c\'est', "Moi, c'est…", 'ok');
cw('moi, c\'est...', "Moi, c'est…", 'ok');
cw('Et toi', 'Et toi ?', 'ok');
cw('et toi ?!', 'Et toi', 'ok');
cw('« Bonjour ! »', 'bonjour', 'ok');
cw('comment ça va>', 'Comment ça va ?', 'ok');
cw('Ça va, merci.', 'ça va merci', 'ok');
cw('(le) chat', 'le chat', 'ok');
cw('comment ca va', 'Comment ça va ?', 'near');
cw('aujourdhui', "aujourd'hui", 'near');
cw('le chien', 'le chat', 'bad');
const cf = (user, alts, want) => { n++; const g = checkForm(user, alts); if (g !== want) { fails++; console.log(`FAIL checkForm ${JSON.stringify(user)}: got ${g}, want ${want}`); } };
cf('parle !', ['parle'], 'ok');
cf('lève-toi !', ['lève-toi'], 'ok');
cf('lève toi.', ['lève-toi'], 'ok');
cf("que j'aie,", ['aie'], 'ok');
cf('leve-toi', ['lève-toi'], 'near');

// every built-in verb conjugates in every tense without empty or undefined pieces
for (const v of BUILTIN) {
  const c = conjugate(v.fr);
  n++;
  if (!c) { fails++; console.log(`FAIL ${v.fr}: not conjugated`); continue; }
  for (const [t] of TENSES) {
    if (!Array.isArray(c[t]) || c[t].length !== 6) { fails++; console.log(`FAIL ${v.fr} ${t}: bad shape`); continue; }
    for (const f of c[t]) if (f && f.some(x => !x || /undefined|null/.test(x))) { fails++; console.log(`FAIL ${v.fr} ${t}: ${JSON.stringify(f)}`); }
    if (t !== 'impe' && !c[t].some(Boolean)) { fails++; console.log(`FAIL ${v.fr} ${t}: no forms`); }
  }
}

console.log(fails ? `${fails} of ${n} conjugation checks failed.` : `ok  ${n} conjugation checks`);
process.exit(fails ? 1 : 0);
