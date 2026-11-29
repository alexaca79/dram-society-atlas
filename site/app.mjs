import {ballots, matchSheet, profileCounts} from './analytics.mjs';
import {mountExplorer} from './explorer.mjs';

const $ = id => document.getElementById(id);
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const fmt = n => n.toLocaleString('en-CA');
const dateFormat = new Intl.DateTimeFormat('en-CA', {day:'numeric', month:'short', year:'numeric', timeZone:'UTC'});
const day = d => dateFormat.format(new Date(`${d}T12:00:00Z`));
const avg = n => n == null ? 'Not rated' : n.toFixed(1);
const tally = (n, singular, plural = singular + 's') => `${fmt(n)} ${n === 1 ? singular : plural}`;
const colours = ['#b26861','#dda34c','#b97345','#987253','#586761','#65949a','#95708c','#ab995d'];
const addOptions = (el, values) => values.forEach(v => el.add(new Option(v, v)));
const named = r => `<button class="name" data-detail="${r.index}">${esc(r.name)}</button>`;
let ledger, rows, families, dates, sourceCSV, memberSheet, personalRows = [];
let page = 0, flightDate = '';
const pageSize = 20;

function route() {
  const hash = location.hash.slice(1);
  const view = ['analytics','archive','members'].includes(hash) ? hash : 'overview';
  for (const id of ['overview','analytics','archive','members']) $(id).hidden = id !== view;
  document.querySelectorAll('nav a').forEach(a => {
    if (a.hash === `#${view}`) a.setAttribute('aria-current','page');
    else a.removeAttribute('aria-current');
  });
  if (view === 'archive') archive();
  if (view === 'analytics' && !$('club-explorer').hasChildNodes())
    mountExplorer($('club-explorer'),rows,rows,'avg',{families,esc,named,table,wheel});
  document.title = `${{overview:'The Dram Ledger', analytics:'Whisky analytics', archive:'Whisky archive', members:'My favourites'}[view]} · Dram Society Canada`;
  window.scrollTo(0,0);
}

function overview() {
  const year = $('year').value;
  const group = rows.filter(r => !year || r.date.startsWith(year));
  const top = group.filter(r => r.avg != null).sort((a,b) => b.avg-a.avg || b.votes-a.votes).slice(0,5);
  $('top').innerHTML = top.length ? top.map((r,i) => `<div class="rank"><span class="num">${String(i+1).padStart(2,'0')}</span><div>${named(r)}<small>${esc(r.origin || 'Origin not listed')} · ${tally(r.votes,'vote')} · ${r.date.slice(0,4)}</small></div><span class="score">${avg(r.avg)}</span></div>`).join('') : '<p class="empty">No club averages in this period.</p>';
  $('club-wheel').innerHTML = wheel(group, true);
}

function point(r, angle) {
  const radians = (angle-90)*Math.PI/180;
  return `${(120+Math.cos(radians)*r).toFixed(2)},${(120+Math.sin(radians)*r).toFixed(2)}`;
}
function sector(r1,r2,a,b) {
  return `M${point(r1,a)} L${point(r2,a)} A${r2},${r2} 0 0,1 ${point(r2,b)} L${point(r1,b)} A${r1},${r1} 0 0,0 ${point(r1,a)} Z`;
}
function wheel(group, interactive) {
  const {total, counts} = profileCounts(group,families);
  if (!total) return `<p class="empty">No sourced flavour profiles for ${interactive?'this period':'these favourites'} yet.</p>`;
  const percentages = counts.map(c => Math.round(100*c/total));
  const wedges = families.map((family,i) => {
    const a = i*45-22.5, b = a+45;
    return `<g><title>${esc(family)}: ${counts[i]} of ${total} profiled</title><path d="${sector(44,110,a+1,b-1)}" fill="${colours[i]}" opacity=".19"/><path d="${sector(44,44+66*counts[i]/total,a+1,b-1)}" fill="${colours[i]}"/><path d="${sector(112,115,a+1,b-1)}" fill="${colours[i]}"/></g>`;
  }).join('');
  const keys = families.map((f,i) => {
    const label = `<i style="background:${colours[i]}"></i><span>${esc(f)}</span><b>${percentages[i]}%</b>`;
    return interactive ? `<button class="key" data-family="${i}" aria-label="Browse ${esc(f)} tastings, ${percentages[i]} percent">${label}</button>` : `<div class="key">${label}</div>`;
  }).join('');
  return `<div class="wheel-body"><svg class="wheel-svg" viewBox="0 0 240 240" role="img" aria-label="Flavour wheel; sector length shows share of profiled tastings. Exact values alongside.">${wedges}<circle cx="120" cy="120" r="40" fill="#f3f1e4"/><text x="120" y="121" text-anchor="middle" fill="#203f36" font-family="Georgia,serif" font-size="24">${total}</text><text x="120" y="136" text-anchor="middle" fill="#556761" font-family="system-ui,sans-serif" font-weight="650" font-size="7.5" letter-spacing="1">PROFILED</text></svg><div class="wheel-legend">${keys}</div></div><p class="fine">${total} of ${tally(group.length,interactive?'tasting':'favourite')} profiled. A pour can have several families.${interactive?' Select a family to browse.':''}</p>`;
}

function clearFilters() {
  for (const id of ['search','origin','family','archive-year']) $(id).value = '';
  $('order').value = 'recent'; flightDate = ''; page = 0;
}
function openArchive({year='',family='',order='recent',flight=''} = {}) {
  clearFilters(); $('archive-year').value=year; $('family').value=family; $('order').value=order; flightDate=flight;
  location.hash = 'archive'; archive();
}
function table(records, personal = false) {
  return `<div class="table-wrap"><table><thead><tr><th>Whisky / distillery</th><th>Tasted</th>${personal?'<th>Your score</th>':''}<th>Club avg.</th><th class="secondary">Votes</th></tr></thead><tbody>${records.map(r => `<tr><td>${named(r)}<small>${esc(r.distillery || 'Distillery unconfirmed')} · ${esc(r.origin || 'Origin not listed')}</small></td><td class="nowrap">${day(r.date)}</td>${personal?`<td><span class="score">${avg(r.mine)}</span></td>`:''}<td>${avg(r.avg)}</td><td class="secondary">${r.votes}</td></tr>`).join('')}</tbody></table></div>`;
}
function pagination(current,n,prefix) {
  const pages = Math.ceil(n/pageSize);
  if (pages <= 1) return '';
  return `<button data-paging="${prefix}-prev" ${current===0?'disabled':''}>Previous</button><span>Page ${current+1} of ${pages}</span><button data-paging="${prefix}-next" ${current+1>=pages?'disabled':''}>Next</button>`;
}
function archive() {
  const q = $('search').value.toLowerCase().trim(), origin = $('origin').value, family = $('family').value, year = $('archive-year').value;
  const records = rows.filter(r => (!q || `${r.name} ${r.distillery || ''}`.toLowerCase().includes(q)) &&
    (!origin || r.origin===origin) && (!family || Object.hasOwn(r.profile,family)) &&
    (!year || r.date.startsWith(year)) && (!flightDate || r.date===flightDate));
  const sort = $('order').value;
  records.sort((a,b) => (sort === 'score' ? (b.avg ?? -1)-(a.avg ?? -1) || b.votes-a.votes : sort==='name' ? a.name.localeCompare(b.name) : b.date.localeCompare(a.date)) || a.index-b.index);
  $('results').textContent = `${tally(records.length,'tasting')}${flightDate?` · Flight of ${day(flightDate)}`:''}`;
  $('catalogue').innerHTML = records.length ? table(records.slice(page*pageSize,(page+1)*pageSize)) : '<p class="empty">No tastings match these filters. Try another name or reset the filters.</p>';
  $('pager').innerHTML = pagination(page,records.length,'archive');
}

function showDialog(title, html) {
  $('dialog-label').textContent=title; $('detail-body').innerHTML=html; $('detail').showModal();
}
function tastingCard(r) {
  const entries = Object.entries(r.profile);
  const mine = personalRows.find(p=>p.index===r.index);
  showDialog('From the tasting ledger', `<h2>${esc(r.name)}</h2><p>${day(r.date)} · ${esc(r.origin || 'Origin not listed')}</p><dl><div><dt>Club average / 100</dt><dd>${avg(r.avg)}</dd></div><div><dt>Member votes</dt><dd>${r.votes}</dd></div><div><dt>Distillery</dt><dd>${esc(r.distillery || 'Not confirmed')}</dd></div>${mine?`<div><dt>Selected member / 100</dt><dd>${avg(mine.mine)}</dd></div>`:''}</dl><h3 class="profile-title">Flavour profile</h3>${entries.length ? `<div class="tags">${entries.map(([f,terms])=>`<span class="tag"><i style="background:${colours[families.indexOf(f)]}"></i>${esc(f)}: ${terms.map(esc).join(', ')}</span>`).join('')}</div><p class="fine">${r.source ? `Source: <a href="${esc(r.source)}">producer’s expression notes ↗</a>. Not a club tasting note.` : `Source: tasting descriptors in the <a href="${ledger.sheet}/edit?gid=0">club worksheet ↗</a>. Tags are keyword matches, not intensity measurements.`}</p>` : '<p class="empty">No sourced descriptors for this tasting. It is not counted in the flavour wheel.</p>'}`);
}
function methodology() {
  showDialog('Reading guide', `<h2>Behind the ledger</h2><p>Each row is a dated tasting, not necessarily a unique bottle. The archive uses the sheet’s unadjusted <b>AVG</b> out of 100. Blank scores, formula errors and “did not rate” cells aren’t zeroes. A recorded zero is a score.</p><p><b>Flavour wheel:</b> the radius of each coloured sector shows how often that family occurs among profiled pours. One whisky can have several families; the percentages need not total 100. Vocabulary is matched in club notes first, then in curated producer notes for the exact expression. No source means no profile.</p><p><b>My favourites:</b> your highest-scoring quarter of tastings, including ties at the cutoff, feeds your wheel. Distilleries are ranked by your mean score with the sample size shown. Blends and unidentified distilleries remain unassigned.</p><p><b>Updates:</b> GitHub Actions checks the public worksheet weekly. Named ballots are fetched separately, on request, from the public sheet and are not stored in this site’s repository. Anyone with access to that sheet can read them.</p><p><a href="${ledger.sheet}/edit?gid=0">Open the source worksheet ↗</a></p>`);
}

function setSheet(text) {
  const result = matchSheet(text, rows);
  memberSheet = result; personalRows = []; $('personal').hidden = true; $('member').length = 1;
  result.members.map((label,i)=>({label,i})).sort((a,b)=>a.label.localeCompare(b.label)).forEach(m=>$('member').add(new Option(m.label,String(m.i))));
  $('member-wrap').hidden = false; $('load').hidden = true; $('offline').open = false;
  $('member-status').textContent = `${tally(result.matched.length,'archive tasting')} matched.${result.newer?` ${tally(result.newer,'unmatched row')} will appear after a matching archive refresh.`:''}`;
}
async function loadMembers(file) {
  $('load').disabled=true; $('csv-file').disabled=true; $('member-status').textContent='Reading the worksheet…';
  try {
    let text;
    if (file) text = await file.text();
    else {
      const response = await fetch(sourceCSV,{credentials:'omit',cache:'no-store',referrerPolicy:'no-referrer',signal:AbortSignal.timeout(30000)});
      if (!response.ok) throw new Error(`Google returned HTTP ${response.status}`);
      text=await response.text();
    }
    setSheet(text);
  } catch (error) {
    $('member-status').textContent=`Could not load the worksheet: ${error.message}. Try again or choose a downloaded CSV below.`;
    $('offline').open = true;
  } finally { $('load').disabled=false; $('csv-file').disabled=false; }
}
function personal() {
  const selected = $('member').value;
  if (selected === '') { $('personal').hidden=true; personalRows=[]; return; }
  const group = personalRows;
  const title = esc(memberSheet.members[Number(selected)]);
  $('personal').hidden=false;
  if (!group.length) { $('personal').innerHTML=`<h2>${title}’s notebook</h2><p class="empty">No numeric ratings in the matched archive for this column.</p>`; return; }
  $('personal').innerHTML=`<div class="section-title"><div><div class="eyebrow accent">${tally(group.length,'personal rating')}</div><h2>${title}’s notebook</h2></div></div><div id="member-explorer"></div>`;
  mountExplorer($('member-explorer'),group,rows,'mine',{families,esc,named,table,wheel});
}

async function init() {
  const res=await fetch('./data/ledger.json');
  if (!res.ok) throw new Error(`Archive returned HTTP ${res.status}`);
  ledger=await res.json();
  if (ledger.schema !== 1 || !ledger.tastings?.length) throw new Error('Unsupported or empty archive.');
  families=ledger.families; rows=ledger.tastings.map((r,index)=>({...r,index})); dates=[...new Set(rows.map(r=>r.date))].sort();
  const years=[...new Set(dates.map(d=>d.slice(0,4)))].reverse(), latest=dates.at(-1), flight=rows.filter(r=>r.date===latest);
  sourceCSV=`${ledger.sheet}/export?format=csv&gid=0`; $('csv-source').href=sourceCSV;
  $('last-date').textContent=day(latest); $('last-flight').textContent=`${tally(flight.length,'pour')} recorded at the table`;
  const stats=[[rows.length,'Tastings logged'],[rows.reduce((n,r)=>n+r.votes,0),'Individual ratings'],[dates.length,'Tasting dates'],[new Set(rows.map(r=>r.distillery).filter(Boolean)).size,'Identified distilleries']];
  $('stats').innerHTML=stats.map(([v,l])=>`<div class="stat"><strong>${fmt(v)}</strong><span>${l}</span></div>`).join('');
  addOptions($('year'),years); addOptions($('archive-year'),years); addOptions($('origin'),[...new Set(rows.map(r=>r.origin).filter(Boolean))].sort()); addOptions($('family'),families);
  $('latest-link').onclick=e=>{e.preventDefault();openArchive({flight:latest});};
  $('all-scores').onclick=e=>{e.preventDefault();openArchive({year:$('year').value,order:'score'});};
  $('year').onchange=overview;
  for (const id of ['search','family','origin','archive-year','order']) $(id).addEventListener(id==='search'?'input':'change',()=>{page=0;archive();});
  $('reset').onclick=()=>{clearFilters();archive();};
  $('load').onclick=()=>loadMembers(); $('csv-file').onchange=e=>{const file=e.target.files[0]; if(file) loadMembers(file);};
  $('member').onchange=()=>{
    try { personalRows=$('member').value===''?[]:ballots(memberSheet,Number($('member').value),rows); personal(); }
    catch(error) { personalRows=[]; $('personal').hidden=true; $('member-status').textContent=`Unable to read scores: ${error.message}`; }
  };
  $('method').onclick=e=>{e.preventDefault();methodology();}; $('close').onclick=()=>$('detail').close();
  document.addEventListener('click',e=>{
    const el=e.target.closest('button');
    if (!el) return;
    if (el.hasAttribute('data-detail')) tastingCard(rows[Number(el.dataset.detail)]);
    if (el.hasAttribute('data-family')) openArchive({year:$('year').value,family:families[Number(el.dataset.family)]});
    if (el.dataset.paging) {
      const direction=el.dataset.paging.split('-')[1];
      page+=direction==='prev'?-1:1; archive();
      const results=$('results');
      results.setAttribute('tabindex','-1'); results.focus();
    }
  });
  $('status').hidden=true; overview(); route(); window.addEventListener('hashchange',route);
}
init().catch(error=>{ $('status').hidden=false; $('status').textContent=`The ledger could not open: ${error.message}. Reload to try again.`; });
