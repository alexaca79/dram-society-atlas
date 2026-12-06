export function splitCSV(text) {
  const rows = [];
  let row = [], field = '', quoted = false;
  const input = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < input.length; i++) {
    const c = input[i];
    if (c === '"') {
      if (quoted && input[i + 1] === '"') { field += '"'; i++; }
      else { quoted = !quoted; }
    } else if (c === ',' && !quoted) {
      row.push(field); field = '';
    } else if ((c === '\n' || c === '\r') && !quoted) {
      if (c === '\r' && input[i + 1] === '\n') i++;
      row.push(field); rows.push(row); row = []; field = '';
    } else { field += c; }
  }
  if (quoted) throw new Error('Unclosed quote in CSV.');
  if (row.length || field) { row.push(field); rows.push(row); }
  return rows;
}

export function isoDate(raw) {
  if (/^\d{4}-\d\d-\d\d$/.test(raw)) return raw;
  const match = raw.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (!match) throw new Error('Unexpected date in worksheet.');
  const [, a, b, y] = match.map(Number);
  const [m, d] = a > 12 || (b <= 12 && y <= 2024) ? [b, a] : [a, b];
  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

export function productSearchText(row) {
  return [row.name, row.sourceLabel, row.distillery, ...(row.distilleries || []),
    row.brand, row.bottler, row.bottledFor].filter(Boolean).join(' ').toLowerCase();
}

export function matchSheet(text, tastings) {
  const [rawHeader, ...rows] = splitCSV(text);
  const header = (rawHeader || []).map(s => s.trim());
  const nameCol = header.indexOf('WHISKY'), dateCol = header.indexOf('DATE'), start = header.indexOf('STD DEV') + 1;
  if (nameCol < 0 || dateCol < 0 || !start || start >= header.length) throw new Error('Not the expected club worksheet.');
  const members = header.slice(start);
  if (members.includes('') || new Set(members).size !== members.length) throw new Error('Ambiguous member columns.');
  const keys = new Map();
  for (const [i, t] of tastings.entries()) {
    const key = `${t.date}\0${t.sourceLabel ?? t.name}`;
    if (!keys.has(key)) keys.set(key, []);
    keys.get(key).push(i);
  }
  const matched = [];
  let newer = 0;
  for (const cells of rows) {
    const name = cells[nameCol]?.trim();
    if (!name || name.toUpperCase() === 'PERSONAL AVERAGE') continue;
    if (cells.length !== header.length) throw new Error('Unexpected worksheet column count.');
    const index = keys.get(`${isoDate(cells[dateCol].trim())}\0${name}`)?.shift();
    if (index === undefined) { newer++; continue; }
    matched.push([index, cells.slice(start)]);
  }
  if (!matched.length) throw new Error('No matching tasting records.');
  return {members, matched, newer};
}

export function ballots(sheet, memberIndex, tastings) {
  const result = [];
  for (const [index, cells] of sheet.matched) {
    const raw = cells[memberIndex]?.trim();
    if (!raw || /^(dnr|x|#div\/0!|#n\/a)$/i.test(raw)) continue;
    const mine = Number(raw);
    if (!Number.isFinite(mine) || mine < 0 || mine > 100) throw new Error('Unexpected member score in worksheet.');
    result.push({...tastings[index], index, mine});
  }
  return result.sort((a, b) => b.mine - a.mine || b.date.localeCompare(a.date) || a.name.localeCompare(b.name));
}

export function topQuarter(rated) {
  if (!rated.length) return [];
  const threshold = rated[Math.ceil(rated.length / 4) - 1].mine;
  return rated.filter(t => t.mine >= threshold);
}

export function profileCounts(rows, families) {
  const profiled = rows.filter(t => Object.keys(t.profile).length);
  return {total: profiled.length, counts: families.map(f => profiled.filter(t => Object.hasOwn(t.profile, f)).length)};
}

export function distilleryRanks(rows, minimum) {
  const groups = new Map();
  for (const r of rows) {
    if (!r.distillery) continue;
    const group = groups.get(r.distillery) || {name: r.distillery, count: 0, sum: 0};
    group.count++; group.sum += r.mine; groups.set(r.distillery, group);
  }
  return [...groups.values()].filter(g => g.count >= minimum).map(g => ({...g, mean: g.sum / g.count}))
    .sort((a, b) => b.mean - a.mean || b.count - a.count || a.name.localeCompare(b.name));
}

export function scoreSummary(records, field) {
    const scores = records.map(r => r[field]).filter(Number.isFinite).sort((a,b) => a-b);
    const n = scores.length;
    if (!n) return {count:0, mean:null, median:null, high:null};
    return {count:n, mean:scores.reduce((a,b)=>a+b,0)/n,
      median:(scores[Math.floor((n-1)/2)]+scores[Math.floor(n/2)])/2, high:scores[n-1]};
  }

export function selection(records, field, f) {
    return records.filter(r=>{
      const year=Number(r.date.slice(0,4));
      return Number.isFinite(r[field]) && r[field]>=f.low && r[field]<=f.high &&
        (f.band==='' || f.band==null || Math.min(9,Math.floor(r[field]/10))===Number(f.band)) &&
        r.votes>=f.votes && (!f.year || r.date.startsWith(f.year)) &&
        (f.yearLow==null || f.yearLow==='' || year>=Number(f.yearLow)) &&
        (f.yearHigh==null || f.yearHigh==='' || year<=Number(f.yearHigh)) &&
        (!f.blind || String(Boolean(r.blind))===f.blind) &&
        (!f.origin || r.origin===f.origin) &&
        (!f.distillery || r.distillery===f.distillery) && (!f.family || Object.hasOwn(r.profile,f.family)) &&
        (!f.whisky || r.name===f.whisky) &&
        (!f.query || productSearchText(r).includes(f.query.trim().toLowerCase()));
    });
  }

export function scoreBins(records, field) {
    const bins=Array(10).fill(0);
    for (const r of records) if (Number.isFinite(r[field])) bins[Math.min(9,Math.floor(r[field]/10))]++;
    return bins;
  }

export function byYear(records, field) {
    const years=new Map();
    for (const r of records) {
      const y=r.date.slice(0,4);
      if (!years.has(y)) years.set(y,[]);
      years.get(y).push(r);
    }
    return [...years].sort(([a],[b])=>a.localeCompare(b)).map(([year,group])=>({year,...scoreSummary(group,field)}));
  }

const bottleKey = s => s.trim().toLowerCase().replace(/[\u2018\u2019]/g,"'").replace(/\s+/g,' ');
export function suggestions(archive, seeds, alreadyRated) {
    const excluded=new Set([...seeds,...alreadyRated].map(r=>bottleKey(r.name)));
    const profiled=seeds.map(r=>({name:r.name,tags:Object.keys(r.profile)})).filter(s=>s.tags.length);
    const options=[];
    for (const r of archive) {
      const tags=Object.keys(r.profile);
      if (!tags.length || r.avg==null || excluded.has(bottleKey(r.name))) continue;
      let best=null;
      for (const seed of profiled) {
        const shared=tags.filter(f=>seed.tags.includes(f));
        const similarity=shared.length/(seed.tags.length+tags.length-shared.length);
        if (shared.length && (!best || similarity>best.similarity || (similarity===best.similarity && shared.length>best.shared.length)))
          best={seed:seed.name,shared,similarity};
      }
      if (best) options.push({r,...best});
    }
    options.sort((a,b)=>b.similarity-a.similarity || b.shared.length-a.shared.length || b.r.avg-a.r.avg || b.r.votes-a.r.votes);
    const seen=new Set();
    return options.filter(o=>{const key=bottleKey(o.r.name); if(seen.has(key)) return false; seen.add(key); return true;}).slice(0,4);
}
