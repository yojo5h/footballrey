// Run with: node --test test/standings.test.mjs
// Checks how the standings data is shaped from an API-Sports /standings response (sample data, no network).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const { buildTables, noteClass } = createRequire(import.meta.url)('../standings.js');

const entry = (rank, name, extra) => Object.assign({
  rank, points: 28, goalsDiff: 10, group: 'Premier League', form: 'DWWWW', status: 'same', description: null,
  team: { id: rank, name, logo: 'https://media.api-sports.io/football/teams/' + rank + '.png' },
  all: { played: 11, win: 9, draw: 1, lose: 1, goals: { for: 17, against: 7 } }
}, extra || {});

test('single league table', () => {
  const json = { errors: [], response: [{ league: { name: 'Premier League', country: 'England', standings: [[
    entry(1, 'Arsenal', { description: 'Promotion - Champions League (League phase)' }),
    entry(2, 'Brighton', { points: 22, goalsDiff: 17, form: 'LWWLW', all: { played: 11, win: 7, draw: 1, lose: 3, goals: { for: 26, against: 9 } } }),
    entry(20, 'Crystal Palace', { description: 'Relegation - Championship' })
  ]] } }] };
  const t = buildTables(json);
  assert.equal(t.length, 1);
  assert.equal(t[0].title, 'Premier League');
  assert.equal(t[0].subtitle, 'England');
  assert.equal(t[0].rows.length, 3);
  assert.deepEqual(t[0].rows[0], {
    rank: 1, team: 'Arsenal', logo: 'https://media.api-sports.io/football/teams/1.png', played: 11, win: 9, draw: 1, lose: 1,
    goalsFor: 17, goalsAgainst: 7, diff: 10, points: 28, form: ['D', 'W', 'W', 'W', 'W'],
    note: 'Promotion - Champions League (League phase)', noteClass: 'st-top'
  });
  assert.equal(t[0].rows[1].goalsFor, 26);
  assert.equal(t[0].rows[1].diff, 17);
  assert.equal(t[0].rows[2].noteClass, 'st-rel');
});

test('tournament with several groups gets one table per group, titled by group', () => {
  const g = (name) => [entry(1, name + ' A', { group: name }), entry(2, name + ' B', { group: name })];
  const json = { response: [{ league: { name: 'World Cup', country: 'World', standings: [g('Group A'), g('Group B')] } }] };
  const t = buildTables(json);
  assert.deepEqual(t.map(x => x.title), ['Group A', 'Group B']);
  assert.equal(t[1].rows[0].team, 'Group B A');
});

test('bad, missing or hostile data never throws and never yields unsafe values', () => {
  assert.deepEqual(buildTables(null), []);
  assert.deepEqual(buildTables({}), []);
  assert.deepEqual(buildTables({ response: [] }), []);
  assert.deepEqual(buildTables({ response: [{ league: {} }] }), []);
  const t = buildTables({ response: [{ league: { name: 'X', standings: [[
    { rank: 'abc', points: null, team: { name: '<img src=x onerror=alert(1)>', logo: 'javascript:alert(1)' }, form: 'WXL?', all: null }
  ]] } }] });
  assert.equal(t[0].rows[0].rank, 0);
  assert.equal(t[0].rows[0].points, 0);
  assert.equal(t[0].rows[0].logo, '');          // non-https logo dropped
  assert.deepEqual(t[0].rows[0].form, ['W', 'L']); // only W/D/L kept
  assert.equal(t[0].rows[0].team, '<img src=x onerror=alert(1)>'); // kept as plain text; the page inserts it with textContent
});

test('qualification bands', () => {
  assert.equal(noteClass('Promotion - Champions League (Group Stage)'), 'st-top');
  assert.equal(noteClass('Promotion - Europa League (Play Offs)'), 'st-mid');
  assert.equal(noteClass('Relegation - Segunda División'), 'st-rel');
  assert.equal(noteClass(null), '');
  assert.equal(noteClass('Mid table'), '');
});
