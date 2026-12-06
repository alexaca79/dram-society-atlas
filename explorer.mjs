import {byYear, distilleryRanks, scoreBins, scoreSummary, selection, suggestions, topQuarter} from './analytics.mjs?v=b2078ec2f87e8a7fd01b98cb4ec34960bb9df248';
import {compareRows,gap,rankedSlice,ratingsCSV,signed,sourceKind,sourceKinds} from './insights.mjs?v=b2078ec2f87e8a7fd01b98cb4ec34960bb9df248';
import {analyzeRatings,buildRatingDataset,ratingDatasetCSV,ratingDatasetKey,ratingImportanceSVG} from './rating-model.mjs?v=b2078ec2f87e8a7fd01b98cb4ec34960bb9df248';

const defaults={query:'',whisky:'',year:'',yearLow:0,yearHigh:9999,origin:'',distillery:'',family:'',blind:'',low:0,high:100,votes:0,sample:2,band:'',scope:'all',order:'highest',term:'',source:'',date:'',vs:''};
const tick=n=>n==null?'—':n.toFixed(1);
const empty=s=>`<p class="empty">${s}</p>`;
const card=(over,title,sub,body)=>`<article class="card chart-card"><div class="eyebrow accent">${over}</div><h3>${title}</h3><p class="sub">${sub}</p>${body}</article>`;

function gauge(label,value,caption,colour,percent=false) {
  const printed=value==null?'—':percent?`${Math.round(value)}%`:tick(value);
  return `<div class="dial"><svg viewBox="0 0 140 77" aria-hidden="true"><path class="track" d="M12,66 A58,58 0 0 1 128,66"/><path d="M12,66 A58,58 0 0 1 128,66" fill="none" stroke="${colour}" stroke-width="8" pathLength="100" stroke-dasharray="${value??0} 100"/><text x="70" y="61" text-anchor="middle">${printed}</text><g class="ends"><text x="9" y="76">0</text><text x="131" y="76" text-anchor="end">100</text></g></svg><strong>${label}<span class="sr-only">: ${printed}</span></strong><small>${caption}</small></div>`;
}

function trend(records, field) {
  const points=byYear(records,field);
  if (!points.length) return empty('No scored tastings in this selection.');
  const x=y=>points.length===1?238:34+(y-Number(points[0].year))/(Number(points.at(-1).year)-Number(points[0].year))*416;
  const low=Math.max(0,Math.floor((Math.min(...points.map(p=>p.mean))-5)/10)*10);
  const high=Math.min(100,Math.ceil((Math.max(...points.map(p=>p.mean))+5)/10)*10);
  const y=v=>120-100*(v-low)/(high-low);
  const coords=points.map(p=>`${x(Number(p.year))},${y(p.mean)}`);
  const lines=[low,(low+high)/2,high].map(v=>`<text x="0" y="${y(v)+4}">${v}</text><path d="M32 ${y(v)} H450" stroke="#deded1" stroke-dasharray="3 4"/>`).join('');
  const circles=points.map(p=>`<circle cx="${x(Number(p.year))}" cy="${y(p.mean)}" r="4" fill="#ad703e"><title>${p.year}: ${tick(p.mean)}, ${p.count} tastings</title></circle>`).join('');
  return `<svg class="trend" viewBox="0 0 465 148" role="img" aria-label="Average score by year; exact values in year details below">${lines}<polyline fill="none" stroke="#38695a" stroke-width="3" points="${coords.join(' ')}"/>${circles}<text x="32" y="142">${points[0].year}</text>${points.length>1?`<text x="450" y="142" text-anchor="end">${points.at(-1).year}</text>`:''}</svg><details><summary>Year details and drill-down</summary><div class="mini-buttons">${points.map(p=>`<button data-year-range="${p.year}">${p.year}: ${tick(p.mean)} · n=${p.count}</button>`).join('')}</div></details>`;
}

function histogram(records,field) {
  const bins=scoreBins(records,field), max=Math.max(1,...bins);
  return `<div class="histogram">${bins.map((n,i)=>`<button title="${i*10} to ${i===9?'100':'under '+(i+1)*10}: ${n} tastings" aria-label="Filter scores ${i*10} to ${i===9?'100':'under '+(i+1)*10}, ${n} tastings" data-bin="${i}" ${n?'':'disabled'}><span class="hist-num">${n}</span><i style="height:${Math.round(88*n/max)}px"></i><small>${i*10}+</small></button>`).join('')}</div><p class="fine">Select a bar to isolate its score band. The last includes 100.</p>`;
}

function ratingModelCard(analysis,mine,esc,{dataset,runKey,key,busy,error}) {
  const currentCount=dataset.rows.length, selectedCount=dataset.rows.length+dataset.excluded;
  const stale=analysis && runKey!==key;
  const state=busy?'running':error?'error':!currentCount?'empty':stale?'stale':analysis?'current':'idle';
  const status=busy?'Building the tree model from the current selection…':
    error?`Could not run the model: ${error}`:
    !currentCount?'No scored, profiled tastings are available. Broaden the filters to run a model.':
    stale?'Selection changed. Run the updated model to replace the previous tree.':
    analysis?'Model matches the current selection.':
    'Ready to run. Use the filters above, then build the tree for this selection.';
  const button=busy?'Running…':!currentCount?'No model rows':stale?'Run updated model':analysis?'Run again':'Run model';
  const subject=mine?'your':'the club’s';
  const heading=`<div class="eyebrow accent">Tree-based rating model</div><h3>What matters to ${subject} score?</h3><p class="sub">Run an on-demand, local analysis of the current scored, profiled tastings. It is an association guide, not a claim about cause.</p>`;
  const controls=`<div class="rating-model-controls" data-model-state="${state}"><div><strong>${currentCount} of ${selectedCount}</strong> selected tastings can be modelled<p class="rating-model-state" role="status">${esc(status)}</p></div><button type="button" class="primary" data-run-model ${busy||!currentCount?'disabled':''}>${button}</button></div>`;
  if (!analysis) {
    return `<article class="card chart-card rating-model-card" ${busy?'aria-busy="true"':''}>${heading}${controls}<div class="model-idle"><b>${busy?'Running the current selection':'No model run yet'}</b><p>${busy?'The button will show the result when the browser finishes.':'Press “Run model” to build variable importance and a one-tree snapshot for these filters.'}</p></div>`+
      `<p class="fine">The model only uses sourced whisky details and flavour families as predictors. Missing ratings and unprofiled pours are excluded, never treated as zero.</p></article>`;
  }
  const count=analysis.dataset.rows.length, noun=count===1?'rating':'ratings';
  const download=count?`<a class="quiet" data-model-download download="${mine?'my':'club'}-rating-model-data.csv" href="#">Download last-run dataset (CSV)</a>`:'';
  const warning=stale?'<p class="rating-model-stale">Previous run shown below · the current filters have not been modelled yet.</p>':'';
  const summary=`<div class="rating-model-meta"><span>Last run: ${count} of ${count+analysis.dataset.excluded} selected ${noun} can be modelled</span>${download}</div>${warning}`;
  const bodyStart=`<article class="card chart-card rating-model-card" ${busy?'aria-busy="true"':''}>${heading}${controls}${summary}`;
  if (analysis.status!=='ready') {
    return `${bodyStart}<p class="empty">${esc(analysis.reason)}</p>`+
      `<p class="fine">The model only uses sourced whisky details and flavour families as predictors. Missing ratings and unprofiled pours are excluded, never treated as zero.</p></article>`;
  }
  const chart=ratingImportanceSVG(analysis,esc);
  const root=analysis.root, fit=analysis.quality.rmse<=analysis.quality.baselineRmse?
    'The tree model improved on a predict-the-mean baseline for held-out rows.':
    'The held-out forest did not improve on a predict-the-mean baseline; treat the ranking as exploratory.';
  const variables=analysis.variables.map(variable=>{
    const split=variable.best;
    const comparison=split?`${esc(split.left.label)}: ${tick(split.left.mean)} (n=${split.left.count}) vs ${esc(split.right.label)}: ${tick(split.right.mean)} (n=${split.right.count})`:'No eligible split';
    return `<tr><td>${esc(variable.label)}</td><td>${variable.importance.toFixed(1)}%</td><td>${comparison}</td></tr>`;
  }).join('');
  return `${bodyStart}
    <div class="rating-model-grid"><div><h4>Relative variable importance</h4>${chart||'<p class="empty">No variable produced a repeatable positive held-out error increase.</p>'}
      <p class="fine">Bar length is relative to the positive increase in held-out root-mean-square error after one variable is shuffled. The percentages sum to 100 across the useful variables. Correlated variables can share the signal.</p></div>
      <figure class="tree-snapshot"><figcaption>A single-tree snapshot</figcaption>
        <div class="tree-root"><small>All model rows</small><strong>${tick(analysis.root.left.mean*(analysis.root.left.count/count)+analysis.root.right.mean*(analysis.root.right.count/count))}</strong><span>mean ${mine?'personal':'club'} score</span></div>
        <div class="tree-question">${esc(root.question)}?</div>
        <div class="tree-branches"><div><span>${esc(root.left.label)}</span><b>${tick(root.left.mean)}</b><small>n=${root.left.count}</small></div><div><span>${esc(root.right.label)}</span><b>${tick(root.right.mean)}</b><small>n=${root.right.count}</small></div></div>
      </figure></div>
    <p class="model-fit"><b>${esc(fit)}</b> Held-out RMSE ${analysis.quality.rmse.toFixed(2)} / 100; mean-only RMSE ${analysis.quality.baselineRmse.toFixed(2)}. Out-of-bag R² ${analysis.quality.r2.toFixed(2)} across ${analysis.quality.covered} rows.</p>
    <details class="model-details"><summary>All variables, best splits and method</summary><div class="table-wrap"><table><thead><tr><th>Variable</th><th>Relative importance</th><th>Strongest full-data separation</th></tr></thead><tbody>${variables}</tbody></table></div>
      <p class="fine">${analysis.treeCount} bootstrap regression trees, at most four splits deep, were rebuilt locally from this selection. Each variable’s importance is the average held-out error increase across three deterministic permutations. The score is the target, never a predictor; personal analysis also excludes the club average, so it is not learning from the answer. Flavour families are sourced tags, not intensity scores. Minimum leaf: ${analysis.minLeaf} rows. Results are descriptive and not causal.</p>
    </details></article>`;
}

export function mountExplorer(root, base, archive, field, {families,esc,named,table,wheel,onSelection,blind=null}) {
  const unique=fn=>[...new Set(base.map(fn).filter(Boolean))].sort();
  const tastingYears=unique(r=>r.date.slice(0,4)).map(Number).sort((a,b)=>a-b);
  const yearLow=tastingYears[0]??0, yearHigh=tastingYears.at(-1)??0;
  const initial={...defaults,yearLow,yearHigh}, f={...initial}, mine=field==='mine';
  const opts=(items,all)=>`<option value="">${all}</option>${items.map(v=>`<option value="${esc(v)}">${esc(v)}</option>`).join('')}`;
  const choices=(key,label,html)=>`<label>${label}<select name="${key}">${html}</select></label>`;
  root.innerHTML=`<form class="lens" aria-label="${mine?'Personal':'Club'} chart filters"><div class="lens-title"><div><span class="eyebrow gold">Interactive controls</span><h3>Set your tasting flight</h3></div><button type="reset">Reset controls</button></div>${blind?.caveat?`<p class="blind-caveat"><b>Blind tasting flag.</b> ${esc(blind.caveat)}</p>`:''}<div class="lens-grid">
    <label>Whisky search<input name="query" type="search" placeholder="Bottle or distillery"></label>
    ${choices('whisky','Focus on one whisky',opts(unique(r=>r.name),'All whiskies'))}
    ${choices('distillery','Distillery',opts(unique(r=>r.distillery),'All distilleries'))}
    ${choices('family','Flavour family',opts(families,'All flavours'))}
    ${choices('origin','Origin / style',opts(unique(r=>r.origin),'All origins'))}
    ${choices('blind','Blind tasting flag','<option value="">All tasting formats</option><option value="true">Flagged blind</option><option value="false">Not flagged blind</option>')}
    <div class="year-range-control" role="group" aria-label="Tasting year range"><div class="range-title"><span>Tasting year</span><strong><output data-read="yearLow">${yearLow}</output>–<output data-read="yearHigh">${yearHigh}</output></strong></div><div class="year-range-inputs">
      <label>From<input name="yearLow" type="range" min="${yearLow}" max="${yearHigh}" value="${yearLow}" step="1" aria-label="Earliest tasting year"></label>
      <label>Through<input name="yearHigh" type="range" min="${yearLow}" max="${yearHigh}" value="${yearHigh}" step="1" aria-label="Latest tasting year"></label>
    </div></div>
    <label>Minimum score <output data-read="low">0</output><input name="low" type="range" min="0" max="100" value="0" step="0.1"></label>
    <label>Maximum score <output data-read="high">100</output><input name="high" type="range" min="0" max="100" value="100" step="0.1"></label>
    ${choices('votes','Votes per tasting',[0,3,5,10,15].map(n=>`<option value="${n}">${n?n+'+ votes':'Any vote count'}</option>`).join(''))}
    ${choices('sample','Group ranking minimum',[1,2,3,5,10].map(n=>`<option value="${n}" ${n===2?'selected':''}>${n}+ tasting${n===1?'':'s'}</option>`).join(''))}
    ${choices('band','Score band','<option value="">All score bands</option>'+Array.from({length:10},(_,i)=>`<option value="${i}">${i*10} to ${i===9?'100':'under '+(i+1)*10}</option>`).join(''))}</div>
    <details class="more-controls" open><summary>Favourites &amp; tasting details</summary><div class="lens-grid">
    ${choices('scope','Which ratings?','<option value="all">All filtered ratings</option><option value="top">Favourite quarter</option><option value="top10">Top 10 (with ties)</option><option value="bottom">Lowest quarter</option>')}
    ${choices('order','Bottle order','<option value="highest">Highest first</option><option value="lowest">Lowest first</option><option value="recent">Newest first</option>'+(mine?'<option value="above">Most above club</option><option value="below">Most below club</option>':''))}
    ${choices('term','Tasting descriptor',opts([...new Set(base.flatMap(r=>Object.values(r.profile).flat()))].sort(),'All descriptors'))}
    ${choices('source','Flavour evidence',opts(sourceKinds,'Any evidence'))}
    ${choices('date','Specific meeting',opts(unique(r=>r.date).reverse(),'All meetings'))}
    ${mine?choices('vs','Compared with club','<option value="">All comparisons</option><option value="above">I rated higher</option><option value="below">I rated lower</option><option value="same">Same score</option>'):''}
    </div></details></form>
    <div class="lens-summary" role="status"></div><div class="lens-output"></div>`;
  const form=root.querySelector('form'), output=root.querySelector('.lens-output');
  let page=0, ref='', current=[], ratingAnalysis, ratingRunKey='', modelBusy=false, modelError='';
  const set=(key,v)=>{f[key]=v; const control=form.elements.namedItem(key); if(control) control.value=String(v);};
  const ratingDataset=()=>buildRatingDataset(current,field,families);
  function renderRatingModel() {
    const slot=output.querySelector('.rating-model-slot');
    if (!slot) return;
    const dataset=ratingDataset(), key=ratingDatasetKey(dataset);
    slot.innerHTML=ratingModelCard(ratingAnalysis,mine,esc,{dataset,runKey:ratingRunKey,key,busy:modelBusy,error:modelError});
  }
  function draw() {
    const filtered=selection(base,field,f).filter(r=>(!f.date||r.date===f.date)&&(!f.source||sourceKind(r)===f.source)&&
      (!f.term||Object.values(r.profile).some(terms=>terms.includes(f.term)))&&(!f.vs||(gap(r)!=null&&
        (f.vs==='above'?gap(r)>0:f.vs==='below'?gap(r)<0:gap(r)===0))));
    current=compareRows(rankedSlice(filtered,field,f.scope),field,'highest');
    onSelection?.(current);
    const s=scoreSummary(current,field), profiles=current.filter(r=>Object.keys(r.profile).length);
    const label=mine?'Your mean score':'Club mean score', n=current.length;
    root.querySelector('.lens-summary').textContent=`${n.toLocaleString()} of ${base.filter(r=>Number.isFinite(r[field])).length.toLocaleString()} scored tastings · ${profiles.length} with a sourced flavour profile`;
    const baseline=scoreSummary(current,'avg');
    let html=`<div class="dials">${gauge(label,s.mean,'Each tasting counts once','#426c5c')}${gauge('Median score',s.median,'Middle of the selection','#ba8551')}${gauge('Highest score',s.high,'Best single tasting','#9c665f')}${mine?gauge('Club comparison',baseline.mean,`${baseline.count} matching club averages`,'#698d91'):gauge('Flavour coverage',n?profiles.length*100/n:null,'With sourced descriptors','#698d91',true)}</div><div class="rating-model-slot"></div>`;
    if (!n) {output.innerHTML=html+empty('No scored whiskies match these controls. Broaden the score range or reset the controls.'); renderRatingModel(); return;}
    const ranks=distilleryRanks(current.map(r=>({...r,mine:r[field]})),Number(f.sample));
    const flav=families.map(name=>({name,...scoreSummary(profiles.filter(r=>Object.hasOwn(r.profile,name)),field)}))
      .filter(g=>g.count>=Number(f.sample)).sort((a,b)=>b.mean-a.mean || b.count-a.count);
    function bars(list,key) {
      return list.length?`<div class="bar-list">${list.slice(0,8).map(g=>`<button data-set="${key}" data-value="${esc(g.name)}"><span>${esc(g.name)} <small>n=${g.count}</small></span><i><em style="width:${g.mean}%"></em></i><b>${tick(g.mean)}</b></button>`).join('')}</div>`:empty('No groups meet the ranking minimum. Lower it to include smaller samples.');
    }
    const selectedScope=f.scope!=='all';
    const seedGroup=selectedScope?current:topQuarter(current.map(r=>({...r,mine:r[field]})));
    const seedLabel=selectedScope?'Selected rating group':'Top quarter of this selection';
    const pairs=mine?current.filter(r=>gap(r)!=null):[];
    if (pairs.length) {
      const gaps=pairs.map(gap),mean=gaps.reduce((a,b)=>a+b)/pairs.length;
      html+=`<div class="meeting-story"><strong>You versus the table</strong><p>On ${pairs.length} comparable tasting${pairs.length===1?'':'s'}, your average difference was <b>${signed(mean)} points</b>. Higher on ${gaps.filter(d=>d>0).length}, lower on ${gaps.filter(d=>d<0).length}, tied on ${gaps.filter(d=>d===0).length}. The club average includes your score.</p></div>`;
    }
    html+=`<div class="chart-grid">${card('By year','Score over time','Annual mean / 100, with one vote per scored tasting.',trend(current,field))}
      ${card('By score band','Score distribution','Number of scored tastings in each ten-point band.',histogram(current,field))}
      ${card('Rank and drill down','Highest-rated distilleries','Mean score / 100 · select a distillery to filter all charts.',bars(ranks,'distillery'))}
      ${card('Rank and drill down','Highest-rated flavours','Mean score / 100 · select a family to find the bottles behind it.',bars(flav,'family'))}
      ${card('Palate map',f.scope==='bottom'?'Flavours of the lowest quarter':mine?'Your favourite flavours':'Flavours of the favourites',`${seedLabel}, ties included: ${seedGroup.length} tasting${seedGroup.length===1?'':'s'}.`,wheel(seedGroup,false))}
      <article class="card chart-card discovery"><div class="eyebrow accent">Flavour discovery</div><h3>${mine?'What to try next':'Find similar whiskies'}</h3><p class="sub">${mine?'Other profiled whiskies you have not scored under the same bottle name.':'Explore the whole archive for bottles with similar sourced flavours.'} Matches reflect the selected reference, even if it is low-rated.</p><label>Match flavours from<select class="reference"><option value="">${seedLabel}</option>${profiles.map(r=>`<option value="${r.index}">${esc(r.name)} · ${r.date}</option>`).join('')}</select></label><div class="matches"></div></article></div>`;
    const ordered=compareRows(current,field,f.order);
    html+=`<div class="section-title"><div><div class="eyebrow accent">${mine?'Your scores':'Club averages'} · ${esc(form.elements.namedItem('order').selectedOptions[0].text)}</div><h2>${mine?'Your whisky ratings':'Whiskies in this selection'}</h2></div>${mine?'<a class="quiet" data-download download="my-filtered-ratings.csv" href="#">Download these ratings (CSV)</a>':''}</div>${table(ordered.slice(page*20,(page+1)*20),mine)}${n>20?`<div class="pager"><button data-turn="-1" ${page?'':'disabled'}>Previous</button><span>Page ${page+1} of ${Math.ceil(n/20)}</span><button data-turn="1" ${(page+1)*20>=n?'disabled':''}>Next</button></div>`:''}`;
    output.innerHTML=html;
    renderRatingModel();
    const reference=output.querySelector('.reference');
    if (!profiles.some(r=>String(r.index)===ref)) ref='';
    reference.value=ref;
    function discovery() {
      const seed=ref===''?seedGroup:profiles.filter(r=>String(r.index)===ref);
      const matches=suggestions(archive,seed,mine?base:[]);
      output.querySelector('.matches').innerHTML=matches.length?`<ol>${matches.map(m=>`<li>${named(m.r)} <b>${tick(m.r.avg)}</b><small>Like ${esc(m.seed)}: ${m.shared.map(esc).join(' · ')}</small></li>`).join('')}</ol><p class="fine">Ranked by shared flavour families divided by all families in either profile. Scores shown are club averages, not predictions.</p>`:empty('No sourced flavour match for this reference. Choose a different profiled whisky or broaden the filters.');
    }
    reference.onchange=()=>{ref=reference.value;discovery();}; discovery();
  }
  function sync() {
    for (const k of ['yearLow','yearHigh','low','high']) root.querySelector(`[data-read="${k}"]`).textContent=f[k];
    draw();
  }
  form.onsubmit=e=>e.preventDefault();
  form.oninput=e=>{
    const {name,value}=e.target; if (!(name in defaults)) return;
    set(name,typeof defaults[name]==='number'?Number(value):value);
    if (name==='yearLow' && f.yearLow>f.yearHigh) set('yearHigh',f.yearLow);
    if (name==='yearHigh' && f.yearHigh<f.yearLow) set('yearLow',f.yearHigh);
    if (name==='low' && f.low>f.high) set('high',f.low);
    if (name==='high' && f.high<f.low) set('low',f.high);
    page=0; sync();
  };
  form.onreset=e=>{e.preventDefault(); for (const [k,v] of Object.entries(initial)) set(k,v); ref=''; page=0; sync();};
  output.onclick=e=>{
    const modelLink=e.target.closest('a[data-model-download]');
    if (modelLink&&ratingAnalysis?.dataset.rows.length) {
      const url=URL.createObjectURL(new Blob([ratingDatasetCSV(ratingAnalysis.dataset)],{type:'text/csv;charset=utf-8'}));
      modelLink.href=url; setTimeout(()=>URL.revokeObjectURL(url),30000); return;
    }
    const link=e.target.closest('a[data-download]');
    if (link&&mine) {
      const url=URL.createObjectURL(new Blob([ratingsCSV(compareRows(current,field,f.order))],{type:'text/csv;charset=utf-8'}));
      link.href=url; setTimeout(()=>URL.revokeObjectURL(url),30000); return;
    }
    const b=e.target.closest('button'); if (!b) return;
    if (b.hasAttribute('data-run-model')) {
      if (modelBusy) return;
      const snapshot=[...current], key=ratingDatasetKey(buildRatingDataset(snapshot,field,families));
      modelBusy=true; modelError=''; renderRatingModel();
      setTimeout(()=>{
        try {
          ratingAnalysis=analyzeRatings(snapshot,field,families);
          ratingRunKey=key;
        } catch (error) {
          modelError=error instanceof Error?error.message:'Unexpected model error.';
        } finally {
          modelBusy=false; renderRatingModel();
        }
        output.querySelector('[data-run-model]')?.focus();
      },0);
    }
    else if (b.dataset.yearRange!==undefined) {
      set('year',''); set('yearLow',Number(b.dataset.yearRange)); set('yearHigh',Number(b.dataset.yearRange));
      page=0; sync(); form.elements.namedItem('yearLow').focus();
    }
    else if (b.dataset.set) {set(b.dataset.set,b.dataset.value); page=0; sync(); form.elements.namedItem(b.dataset.set).focus();}
    else if (b.dataset.bin!==undefined) {
      set('band',b.dataset.bin); page=0; sync(); form.elements.namedItem('band').focus();
    } else if (b.dataset.turn) {page+=Number(b.dataset.turn); draw(); const heading=output.querySelector('h2'); heading.tabIndex=-1; heading.focus();}
  };
  draw();
}
