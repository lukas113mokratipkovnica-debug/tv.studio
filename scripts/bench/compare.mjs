#!/usr/bin/env node
// Prints a Markdown before/after table from two journeys-<label>.json files.
//   node scripts/bench/compare.mjs test-results/journeys-before.json test-results/journeys-after.json
import { readFileSync } from 'node:fs';

const [a, b] = process.argv.slice(2).map((f) => JSON.parse(readFileSync(f, 'utf8')));
const ms = (v) => (v == null ? 'n/a' : `${Math.round(v).toLocaleString('en-US')} ms`);
const get = (r, path) => path.split('.').reduce((o, k) => (o == null ? o : o[k]), r);

const rows = [
  ['Home, cold: primary action and hero image ready', 'home.cold.ready', ms],
  ['Home, cold: largest contentful paint', 'home.cold.lcp', ms],
  ['Home, cold: catalog API response', 'home.cold.homeApi', ms],
  ['Home, cold: transferred', 'home.cold.kB', (v) => (v == null ? 'n/a' : `${v} kB`)],
  ['Home, warm: primary action ready', 'home.warm.ready', ms],
  ['Intro shown (first visit)', 'intro.natural.introShown', ms],
  ['App ready behind the intro', 'intro.natural.appReadyBehindIntro', ms],
  ['Intro ends by itself', 'intro.natural.introEnded', ms],
  ['Skip/Escape to intro gone', 'intro.skipToGone', ms],
  ['New visitor: actions from home to first frame', 'newVisitor.actions', (v) => String(v ?? 'n/a')],
  ['New visitor: click to first frame', 'newVisitor.clickToFrame', ms],
  ['Search: keystroke to results (median)', 'search.keystrokeToResultsMedian', ms],
  ['Search: result click to first frame', 'search.clickToFrame', ms],
  ['Returning: hero after reopening the browser', 'returning.film.heroAfterReopen', ms],
  ['Returning: Resume click to first frame', 'returning.film.clickToFrame', ms],
  ['Returning: resume position error', 'returning.film.offBySeconds', (v) => (v == null ? 'n/a' : `${v} s`)],
  ['Finished episode: hero offers', 'returning.seriesFinished.hero.action', (v) => v ?? 'n/a'],
  ['Older tab closing last: correct resume', 'returning.staleTab.correct', (v) => (v == null ? 'n/a' : v ? 'yes' : 'no')],
  ['10 s offline, MP4: recovers without a tap', 'interrupt.mp4.recoveredWithoutActionMs', (v) => (v == null ? 'no' : `yes, ${ms(v)}`)],
  ['10 s offline, HLS: recovers without a tap', 'interrupt.hls.recoveredWithoutActionMs', (v) => (v == null ? 'no' : `yes, ${ms(v)}`)],
];

for (const profile of Object.keys(a.journeys)) {
  console.log(`\n**${profile}** (${JSON.stringify(a.conditions.profiles[profile])})\n`);
  console.log(`| Measure | Before (${a.conditions.commit}) | After (${b.conditions.commit}${b.conditions.dirty ? '+' : ''}) |`);
  console.log('|---|---|---|');
  for (const [name, path, fmt] of rows) {
    console.log(`| ${name} | ${fmt(get(a.journeys[profile], path))} | ${fmt(get(b.journeys[profile], path))} |`);
  }
}
