import {ballots, matchSheet, profileCounts, productSearchText} from './analytics.mjs?v=2125b57ba96d10d43da5e6422a7253c4166d77b3';
import {matchMembers} from './member-data.mjs?v=2125b57ba96d10d43da5e6422a7253c4166d77b3';
import {mountExplorer} from './explorer.mjs?v=2125b57ba96d10d43da5e6422a7253c4166d77b3';
import {mountChartBuilder} from './chart-builder.mjs?v=2125b57ba96d10d43da5e6422a7253c4166d77b3';
import {gap, historicalCoverage, meetingRecap, signed, sourceKind, sourceKinds} from './insights.mjs?v=2125b57ba96d10d43da5e6422a7253c4166d77b3';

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
let blindAnalysis = null;
let page = 0, flightDate = '';
let updateChartSelection;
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
    mountExplorer($('club-explorer'),rows,rows,'avg',{families,esc,named,table,wheel,onSelection:updateChartSelection,blind:blindAnalysis});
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
function drawMeeting() {
  const date=$('meeting').value, m=meetingRecap(rows,date);
  $('meeting').closest('.section-title').querySelector('h2').textContent=date===dates.at(-1)?'At the last meeting':'From the meeting notebook';
  const cards=m.pours.map((r,i)=>{
    const familiesHere=families.filter(f=>r.profile[f]);
    const wedges=families.map((f,j)=>`<path d="${sector(54,108,j*45-22.5+1,j*45+22.5-1)}" fill="${r.profile[f]?colours[j]:'#e4e6dc'}"><title>${esc(f)}: ${r.profile[f]?'mentioned':'not tagged'}</title></path>`).join('');
    return `<article class="card pour"><div class="eyebrow accent">Pour ${String(i+1).padStart(2,'0')} · ${esc(r.origin || 'Origin not listed')}</div><h3>${named(r)}</h3><div class="pour-score"><b>${avg(r.avg)}</b> ${r.avg==null?'':'/ 100 · '}${tally(r.votes,'vote')}</div>${familiesHere.length?`<svg viewBox="0 0 240 240" role="img" aria-label="Flavour families: ${esc(familiesHere.join(', '))}">${wedges}<text x="120" y="130" text-anchor="middle" font-size="31" font-family="Georgia,serif">${familiesHere.length}/8</text></svg><div class="tags">${familiesHere.map(f=>`<span class="tag"><i style="background:${colours[families.indexOf(f)]}"></i>${esc(f)}: ${r.profile[f].map(esc).join(', ')}</span>`).join('')}</div>`:'<p class="empty">No sourced flavour notes for this pour.</p>'}<p class="fine">${esc(sourceKind(r))}</p></article>`;
  }).join('');
  $('recap').innerHTML=`<div class="meeting-story"><strong>${day(date)}</strong> · ${tally(m.pours.length,'pour')} · ${tally(m.votes,'individual rating')}<p>${m.scored?`Flight average: <b>${avg(m.mean)}/100</b> across ${tally(m.scored,'scored pour')}. ${m.leaders.length===1?'Highest rated':'Joint highest'}: ${m.leaders.map(r=>`${named(r)} (${avg(r.avg)})`).join(', ')}.`:'No club averages recorded.'}</p></div><div class="pour-grid">${cards}</div><p class="help">Coloured sectors mark flavour families mentioned for each bottle, not their strength. Select a bottle for its source.</p>`;
}
function drawCoverage() {
  const history=historicalCoverage(rows), missing=history.reduce((s,y)=>s+y.Missing,0);
  const summary=`<p><b>${rows.length-missing} of ${rows.length}</b> dated tastings have a sourced profile; ${missing} are still unprofiled.</p>`;
  $('coverage').innerHTML=summary+`<div class="table-wrap"><table><thead><tr><th>Year</th>${sourceKinds.map(k=>`<th>${esc(k)}</th>`).join('')}<th>Coverage</th></tr></thead><tbody>${history.map(y=>`<tr><th scope="row">${y.year}</th>${sourceKinds.map((k,i)=>`<td>${y[k]?`<button class="quiet" data-audit="${y.year}:${i}" aria-label="${y.year}: ${y[k]} ${esc(k)}">${y[k]}</button>`:'0'}</td>`).join('')}<td>${Math.round(100*(y.total-y.Missing)/y.total)}%</td></tr>`).join('')}</tbody></table></div>`;
  $('coverage').onclick=e=>{
    const b=e.target.closest('[data-audit]'); if (!b) return;
    const [year,index]=b.dataset.audit.split(':'), kind=sourceKinds[Number(index)], matches=rows.filter(r=>r.date.startsWith(year)&&sourceKind(r)===kind);
    showDialog('Archive audit',`<h2>${year} · ${esc(kind)}</h2><p>${tally(matches.length,'tasting')}</p><ul>${matches.map(r=>`<li>${named(r)} · ${day(r.date)}</li>`).join('')}</ul>`);
  };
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
  for (const id of ['search','origin','family','archive-year','blind-filter']) $(id).value = '';
  $('order').value = 'recent'; flightDate = ''; page = 0;
}
function openArchive({year='',family='',order='recent',flight=''} = {}) {
  clearFilters(); $('archive-year').value=year; $('family').value=family; $('order').value=order; flightDate=flight;
  location.hash = 'archive'; archive();
}
function table(records, personal = false) {
  return `<div class="table-wrap"><table><thead><tr><th>Whisky / distillery</th><th>Tasted</th>${personal?'<th>Your score</th>':''}<th>Club avg.</th>${personal?'<th>You − club</th>':''}<th class="secondary">Votes</th></tr></thead><tbody>${records.map(r => `<tr><td>${named(r)}<small>${esc(r.distillery || 'Distillery unconfirmed')} · ${esc(r.origin || 'Origin not listed')}</small></td><td class="nowrap">${day(r.date)}</td>${personal?`<td><span class="score">${avg(r.mine)}</span></td>`:''}<td>${avg(r.avg)}</td>${personal?`<td>${signed(gap(r))}</td>`:''}<td class="secondary">${r.votes}</td></tr>`).join('')}</tbody></table></div>`;
}
function pagination(current,n,prefix) {
  const pages = Math.ceil(n/pageSize);
  if (pages <= 1) return '';
  return `<button data-paging="${prefix}-prev" ${current===0?'disabled':''}>Previous</button><span>Page ${current+1} of ${pages}</span><button data-paging="${prefix}-next" ${current+1>=pages?'disabled':''}>Next</button>`;
}
function archive() {
  const q = $('search').value.toLowerCase().trim(), origin = $('origin').value, family = $('family').value, year = $('archive-year').value, blind = $('blind-filter').value;
  const records = rows.filter(r => (!q || productSearchText(r).includes(q)) &&
    (!origin || r.origin===origin) && (!family || Object.hasOwn(r.profile,family)) &&
    (!year || r.date.startsWith(year)) && (!blind || String(Boolean(r.blind))===blind) &&
    (!flightDate || r.date===flightDate));
  const sort = $('order').value;
  records.sort((a,b) => (sort === 'score' ? (b.avg ?? -1)-(a.avg ?? -1) || b.votes-a.votes : sort==='name' ? a.name.localeCompare(b.name) : b.date.localeCompare(a.date)) || a.index-b.index);
  $('results').textContent = `${tally(records.length,'tasting')}${flightDate?` · Flight of ${day(flightDate)}`:''}`;
  $('catalogue').innerHTML = records.length ? table(records.slice(page*pageSize,(page+1)*pageSize)) : '<p class="empty">No tastings match these filters. Try another name or reset the filters.</p>';
  $('pager').innerHTML = pagination(page,records.length,'archive');
}

function showDialog(title, html) {
  $('dialog-label').textContent=title; $('detail-body').innerHTML=html; if (!$('detail').open) $('detail').showModal();
}
function tastingCard(r) {
  const entries = Object.entries(r.profile);
  const mine = personalRows.find(p=>p.index===r.index);
  const facts = [
    ['Brand',r.brand],['Bottler',r.bottler],['Bottled for',r.bottledFor],['Bottling',r.bottlingType === 'unknown' ? '' : r.bottlingType],
    ['Whisky type',r.category === 'unknown' ? '' : r.category],
    ['Age',r.ageStatement === 'nas' ? 'No age statement' : r.ageYears ? `${r.ageYears} years` : ''],
    ['ABV',r.abv ? `${r.abv}%` : ''],['Country',r.country],['Region',r.region],
    ['Contributing distilleries',(r.distilleries || []).length > 1 ? r.distilleries.join(', ') : ''],
    ['Cask',r.cask],['Finish',r.finish],['Batch',r.batch],['Release',r.release],['Cask number',r.caskNumber],
    ['Distilled',r.distilledYear],['Bottled',r.bottledYear],['Size',r.volumeMl ? `${r.volumeMl} ml` : ''],
    ['Blind tasting flag',r.blind ? r.blindBasis==='explicit' ? 'Yes · explicit label' : 'Yes · cutover rule' : 'Not flagged'],
    ['Original label',r.sourceLabel && r.sourceLabel !== r.name ? r.sourceLabel : '']
  ].filter(([,value])=>value).map(([label,value])=>`<div><dt>${esc(label)}</dt><dd>${esc(String(value))}</dd></div>`).join('');
  const identityNotes = r.identityIssues?.length ? `<p class="fine">Identity review: ${r.identityIssues.map(esc).join(' ')}</p>` : '';
  const source=r.source?`<a href="${esc(r.source)}">${esc(sourceKind(r))} · bottle notes ↗</a>`:
    ledger.schema === 2 ? `<span>${r.sourceDate?`Other club tasting of this expression, ${day(r.sourceDate)}`:'Club meeting record · this tasting'}</span>`:
    `<a href="${ledger.sheet}/edit?gid=0">${r.sourceDate?`Other club tasting of this expression, ${day(r.sourceDate)}`:'Club worksheet · this tasting'} ↗</a>`;
  const neighbours=!entries.length && r.distillery?rows.filter(x=>x.distillery===r.distillery && x.name!==r.name && Object.keys(x.profile).length):[];
  const peers=neighbours.length?`<h3 class="profile-title">Explore the distillery instead</h3><p>These are different pours from ${esc(r.distillery)} with sourced notes. Their flavours are <b>not</b> assigned to this bottle.</p><ul>${neighbours.slice(0,4).map(n=>`<li>${named(n)} · ${esc(Object.keys(n.profile).join(', '))}</li>`).join('')}</ul>`:'';
  const blindCaveat=blindAnalysis?.caveat?`<p class="fine"><b>Blind flag caveat:</b> ${esc(blindAnalysis.caveat)}</p>`:'';
  showDialog('From the tasting ledger', `<h2>${esc(r.name)}</h2><p>${day(r.date)} · ${esc(r.origin || 'Origin not listed')}</p><dl><div><dt>Club average / 100</dt><dd>${avg(r.avg)}</dd></div><div><dt>Member votes</dt><dd>${r.votes}</dd></div><div><dt>Distillery</dt><dd>${esc(r.distillery || 'Not confirmed')}</dd></div>${facts}${mine?`<div><dt>Selected member / 100</dt><dd>${avg(mine.mine)}</dd></div>`:''}</dl>${identityNotes}${blindCaveat}<h3 class="profile-title">Flavour profile</h3>${entries.length ? `<div class="tags">${entries.map(([f,terms])=>`<span class="tag"><i style="background:${colours[families.indexOf(f)]}"></i>${esc(f)}: ${terms.map(esc).join(', ')}</span>`).join('')}</div><p class="fine">Source: ${source}. Tags indicate mentions, not intensity.</p>` : `<p class="empty">No sourced descriptors for this tasting. It is not counted in the flavour wheel.</p>${peers}`}`);
}
function methodology() {
  const scoring=ledger.schema===2?'Reviewed ballots determine club averages; explicitly retained historical averages keep their source values.':'The archive uses the unadjusted <b>AVG</b> out of 100.';
  const updates=ledger.schema===2?'Steve publishes completed meetings through the meeting portal. Named ratings are public GitHub-hosted data, loaded separately only when you request them.':'GitHub Actions checks the public worksheet weekly. Named ballots are fetched separately, on request, into this tab. Anyone with access to the underlying public worksheet can read them.';
  const link=ledger.schema===1?`<p><a href="${ledger.sheet}/edit?gid=0">Open the source worksheet ↗</a></p>`:'';
  const blindNote=blindAnalysis?.caveat?`<p><b>Blind tasting flag:</b> ${esc(blindAnalysis.caveat)}</p>`:'';
  showDialog('Reading guide', `<h2>Behind the ledger</h2><p>Each row is a dated tasting. ${scoring} A meeting’s score is the mean of its scored pours, not of all ballots. Missing scores never count as zero.</p>${blindNote}<p><b>Flavour wheels:</b> coloured sectors on a bottle mark families mentioned. On group wheels, radius shows the share of profiled pours mentioning a family. Multiple families can occur together. Notes from the tasting take precedence over a reviewed external expression match. A note from a repeat club tasting is explicitly dated. No source means no profile.</p><p><b>Favourites:</b> by default your top quarter, including ties, feeds the wheel. Use the rating group and order controls to explore your top ten, lowest quarter or differences from the club. The club score includes your vote; comparisons omit missing club scores.</p><p><b>Rating drivers:</b> the club and member explorers rebuild a small random forest in your browser from at least 20 scored pours with sourced profiles. Relative importance is the held-out rating error increase when each variable is shuffled; the one-tree snapshot shows the strongest full-data split. The score is only a target, never a predictor, and personal models exclude the club average. Importance is association, not cause; correlated bottle details and flavour tags can share the signal.</p><p><b>Updates:</b> ${updates}</p>${link}`);
}

function setSheet(text) {
  setMemberSheet(matchSheet(text, rows));
}
function setMemberSheet(result) {
  memberSheet = result; personalRows = []; $('personal').hidden = true; $('member').length = 1;
  result.members.map((label,i)=>({label,i})).sort((a,b)=>a.label.localeCompare(b.label)).forEach(m=>$('member').add(new Option(m.label,String(m.i))));
  $('member-wrap').hidden = false; $('load').hidden = true; $('offline').open = false;
  $('member-status').textContent = `${tally(result.matched.length,'archive tasting')} matched.${result.newer?` ${tally(result.newer,'unmatched row')} will appear after a matching archive refresh.`:''}`;
}
async function loadMembers(file) {
  $('load').disabled=true; $('csv-file').disabled=true; $('member-status').textContent='Reading member ratings…';
  try {
    if (ledger.schema === 2 && !file) {
      const response = await fetch('./data/members.json?v=2125b57ba96d10d43da5e6422a7253c4166d77b3',{credentials:'omit',signal:AbortSignal.timeout(30000)});
      if (!response.ok) throw new Error(`Member archive returned HTTP ${response.status}`);
      setMemberSheet(matchMembers(await response.json(),rows,ledger.revision));
      return;
    }
    let text;
    if (file) text = await file.text();
    else {
      const response = await fetch(sourceCSV,{credentials:'omit',cache:'no-store',referrerPolicy:'no-referrer',signal:AbortSignal.timeout(30000)});
      if (!response.ok) throw new Error(`Google returned HTTP ${response.status}`);
      text=await response.text();
    }
    setSheet(text);
  } catch (error) {
    $('member-status').textContent=`Could not load member ratings: ${error.message}. ${ledger.schema===2?'Reload and try again.':'Try again or choose a downloaded CSV below.'}`;
    $('offline').open = ledger.schema===1;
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
  mountExplorer($('member-explorer'),group,rows,'mine',{families,esc,named,table,wheel,blind:blindAnalysis});
}

async function init() {
  const res=await fetch('./data/ledger.json?v=2125b57ba96d10d43da5e6422a7253c4166d77b3');
  if (!res.ok) throw new Error(`Archive returned HTTP ${res.status}`);
  ledger=await res.json();
  if (![1,2].includes(ledger.schema) || !ledger.tastings?.length) throw new Error('Unsupported or empty archive.');
  families=ledger.families; rows=ledger.tastings.map((r,index)=>({...r,index})); dates=[...new Set(rows.map(r=>r.date))].sort();
  blindAnalysis=ledger.analytics?.blind||null;
  const portalLink=$('portal-link');
  const chartIntentURL=!portalLink.hidden ? new URL('/api/chart-intent',portalLink.href).href : '';
  updateChartSelection=mountChartBuilder($('chart-workbench'),rows,{esc,named,chartIntentURL,blind:blindAnalysis});
  const years=[...new Set(dates.map(d=>d.slice(0,4)))].reverse(), latest=dates.at(-1), flight=rows.filter(r=>r.date===latest);
  if (ledger.schema===1) {
    sourceCSV=`${ledger.sheet}/export?format=csv&gid=0`; $('csv-source').href=sourceCSV;
  } else $('offline').hidden=true;
  $('last-date').textContent=day(latest); $('last-flight').textContent=`${tally(flight.length,'pour')} recorded at the table`;
  [...dates].reverse().forEach(d=>$('meeting').add(new Option(day(d),d)));
  $('meeting').onchange=drawMeeting; drawMeeting(); drawCoverage();
  const stats=[[rows.length,'Tastings logged'],[rows.reduce((n,r)=>n+r.votes,0),'Individual ratings'],[dates.length,'Tasting dates'],[new Set(rows.map(r=>r.distillery).filter(Boolean)).size,'Identified distilleries']];
  $('stats').innerHTML=stats.map(([v,l])=>`<div class="stat"><strong>${fmt(v)}</strong><span ${l==='Identified distilleries'?'title="Unique primary distilleries; contributing-only distilleries are shown on tasting cards."':''}>${l}</span></div>`).join('');
  addOptions($('year'),years); addOptions($('archive-year'),years); addOptions($('origin'),[...new Set(rows.map(r=>r.origin).filter(Boolean))].sort()); addOptions($('family'),families);
  $('latest-link').onclick=e=>{e.preventDefault();$('meeting').value=latest;drawMeeting();$('recap').focus();};
  $('coverage-jump').onclick=()=>{const heading=$('coverage').closest('article').querySelector('h2'); heading.tabIndex=-1; heading.focus();};
  $('all-scores').onclick=e=>{e.preventDefault();openArchive({year:$('year').value,order:'score'});};
  $('year').onchange=overview;
  for (const id of ['search','family','origin','archive-year','blind-filter','order']) $(id).addEventListener(id==='search'?'input':'change',()=>{page=0;archive();});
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
