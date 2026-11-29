/* League table(s) for one competition.
   Configure with data-league and data-season on #st-standings.
   Data: /api/standings on this site (a proxy Worker that adds the API-Sports key server-side),
   cached in localStorage for 10 minutes. Replaces the hosted API-Sports widget, which needed the
   key to be placed in the page source. */
(function () {
  'use strict';

  var CACHE_MS = 10 * 60 * 1000;

  function toInt(v) {
    var n = Number(v);
    return isFinite(n) ? n : 0;
  }

  /* Colour band for the rank cell, from API-Sports' qualification / relegation text. */
  function noteClass(description) {
    var d = String(description || '').toLowerCase();
    if (!d) return '';
    if (d.indexOf('relegation') !== -1) return 'st-rel';
    if (d.indexOf('champions league') !== -1) return 'st-top';
    if (d.indexOf('europa') !== -1 || d.indexOf('conference') !== -1 || d.indexOf('play-off') !== -1 || d.indexOf('playoff') !== -1) return 'st-mid';
    if (d.indexOf('promotion') !== -1 || d.indexOf('next round') !== -1 || d.indexOf('round of') !== -1) return 'st-top';
    return '';
  }

  /* API response -> plain data: [{ title, subtitle, rows: [...] }, ...] (one entry per group). */
  function buildTables(json) {
    var out = [];
    var first = json && json.response && json.response[0];
    var league = first && first.league;
    if (!league || !Array.isArray(league.standings)) return out;

    league.standings.forEach(function (group) {
      if (!Array.isArray(group) || !group.length) return;
      var multi = league.standings.length > 1;
      out.push({
        title: multi && group[0].group ? String(group[0].group) : String(league.name || ''),
        subtitle: String(league.country || ''),
        rows: group.map(function (e) {
          var all = e.all || {};
          var goals = all.goals || {};
          var form = String(e.form || '').split('').filter(function (c) { return c === 'W' || c === 'D' || c === 'L'; });
          return {
            rank: toInt(e.rank),
            team: String((e.team && e.team.name) || ''),
            logo: e.team && typeof e.team.logo === 'string' && e.team.logo.indexOf('https://') === 0 ? e.team.logo : '',
            played: toInt(all.played),
            win: toInt(all.win),
            draw: toInt(all.draw),
            lose: toInt(all.lose),
            goalsFor: toInt(goals['for']),
            goalsAgainst: toInt(goals.against),
            diff: toInt(e.goalsDiff),
            points: toInt(e.points),
            form: form,
            note: String(e.description || ''),
            noteClass: noteClass(e.description)
          };
        })
      });
    });
    return out;
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { buildTables: buildTables, noteClass: noteClass };
  }
  if (typeof document === 'undefined') return;

  /* ---------- page code ---------- */

  var root = document.getElementById('st-standings');
  if (!root) return;
  var LEAGUE = root.getAttribute('data-league');
  var SEASON = root.getAttribute('data-season');
  var CACHE_KEY = 'st-standings-' + LEAGUE + '-' + SEASON;

  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined) n.textContent = text;
    return n;
  }

  function cell(tag, text, cls) {
    return el(tag, cls || '', text);
  }

  function renderTable(t) {
    var wrap = el('div', 'st-wrap');
    var table = el('table', 'st-table');

    var caption = el('caption', 'st-caption');
    caption.appendChild(el('span', 'st-title', t.title));
    if (t.subtitle) caption.appendChild(el('span', 'st-sub', t.subtitle));
    table.appendChild(caption);

    var head = el('thead');
    var hr = el('tr');
    [['#', 'st-rank'], ['Team', 'st-teamcol'], ['GP'], ['W'], ['D'], ['L'], ['GF:GA'], ['+/-'], ['PTS', 'st-pts'], ['Form', 'st-formcol']]
      .forEach(function (h) {
        var th = cell('th', h[0], h[1]);
        if (h[0] === 'Team') th.colSpan = 2;
        hr.appendChild(th);
      });
    head.appendChild(hr);
    table.appendChild(head);

    var body = el('tbody');
    t.rows.forEach(function (r) {
      var tr = el('tr');
      var rank = cell('td', String(r.rank), 'st-rank ' + r.noteClass);
      if (r.note) rank.title = r.note;
      tr.appendChild(rank);

      var logoCell = el('td', 'st-logocell');
      if (r.logo) {
        var img = el('img', 'st-logo');
        img.src = r.logo;
        img.alt = '';
        img.loading = 'lazy';
        img.width = 20;
        img.height = 20;
        logoCell.appendChild(img);
      }
      tr.appendChild(logoCell);

      tr.appendChild(cell('td', r.team, 'st-team'));
      tr.appendChild(cell('td', String(r.played)));
      tr.appendChild(cell('td', String(r.win)));
      tr.appendChild(cell('td', String(r.draw)));
      tr.appendChild(cell('td', String(r.lose)));
      tr.appendChild(cell('td', r.goalsFor + ':' + r.goalsAgainst));
      tr.appendChild(cell('td', String(r.diff)));
      tr.appendChild(cell('td', String(r.points), 'st-pts'));

      var form = el('td', 'st-form');
      r.form.forEach(function (c) {
        var b = el('span', 'st-f st-f-' + c.toLowerCase(), c);
        form.appendChild(b);
      });
      tr.appendChild(form);
      body.appendChild(tr);
    });
    table.appendChild(body);
    wrap.appendChild(table);
    return wrap;
  }

  function show(json) {
    var tables = buildTables(json);
    root.textContent = '';
    if (!tables.length) {
      root.appendChild(el('p', 'st-status', 'No standings are available for this competition yet.'));
      return;
    }
    tables.forEach(function (t) { root.appendChild(renderTable(t)); });
  }

  function load() {
    try {
      var cached = JSON.parse(localStorage.getItem(CACHE_KEY) || 'null');
      if (cached && Date.now() - cached.t < CACHE_MS) return Promise.resolve(cached.data);
    } catch (e) { /* storage unavailable: just fetch */ }

    return fetch('/api/standings?league=' + encodeURIComponent(LEAGUE) + '&season=' + encodeURIComponent(SEASON))
      .then(function (r) { return r.json(); })
      .then(function (json) {
        var errs = json.errors;
        var hasErr = Array.isArray(errs) ? errs.length : errs && Object.keys(errs).length;
        if (hasErr || !json.response) throw new Error('API error');
        try { localStorage.setItem(CACHE_KEY, JSON.stringify({ t: Date.now(), data: json })); } catch (e) { }
        return json;
      });
  }

  root.appendChild(el('p', 'st-status', 'Loading standings…'));
  load().then(show).catch(function () {
    root.textContent = '';
    root.appendChild(el('p', 'st-status', 'Standings are temporarily unavailable. Please try again later.'));
  });
})();
