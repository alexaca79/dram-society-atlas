import {sourceKind} from './insights.mjs?v=3803330384f1134ac2b54d4a8ec11e243240d94b';

export const chartVariables=[
  {key:'avg',label:'Club score',numeric:true},
  {key:'votes',label:'Vote count',numeric:true},
  {key:'year',label:'Tasting year',numeric:true},
  {key:'date',label:'Meeting date',numeric:true},
  {key:'families',label:'Flavour family count',numeric:true},
  {key:'name',label:'Whisky'},
  {key:'distillery',label:'Distillery'},
  {key:'origin',label:'Origin / style'},
  {key:'family',label:'Flavour family'},
  {key:'descriptor',label:'Tasting descriptor'},
  {key:'source',label:'Flavour evidence'}
];
const variable=key=>chartVariables.find(v=>v.key===key);
const defaults={type:'scatter',x:'votes',y:'avg',aggregate:'mean',scope:'filtered',whisky:'',minimum:1,limit:20,order:'value',bins:10};
const presets={
  relationship:{type:'scatter',x:'votes',y:'avg'},
  bottles:{type:'bar',x:'name',y:'avg',aggregate:'mean',order:'value'},
  history:{type:'line',x:'date',y:'avg',aggregate:'mean',order:'axis'},
  flavours:{type:'bar',x:'family',y:'avg',aggregate:'mean',order:'value'}
};
const number=n=>Number.isInteger(n)?String(n):n.toFixed(2);
const label=(key,value)=>key==='date'?new Date(value).toISOString().slice(0,10):typeof value==='number'?number(value):String(value);

export function chartValues(r,key) {
  if (key==='year') return [Number(r.date.slice(0,4))];
  if (key==='date') return [Date.parse(`${r.date}T00:00:00Z`)];
  if (key==='families') return [Object.keys(r.profile).length];
  if (key==='family') return Object.keys(r.profile);
  if (key==='descriptor') return [...new Set(Object.values(r.profile).flat())];
  if (key==='source') return [sourceKind(r)];
  if (variable(key)?.numeric) return Number.isFinite(r[key])?[r[key]]:[];
  return [r[key] || 'Unassigned'];
}

export function buildChart(records,config) {
  const c={...defaults,...config}, x=variable(c.x), y=variable(c.y);
  if (!x || (!y && c.y!=='count')) throw new Error('Choose a valid chart variable.');
  if (!['bar','line','scatter','histogram'].includes(c.type)) throw new Error('Choose a valid chart type.');
  if (!['mean','median','sum'].includes(c.aggregate)) throw new Error('Choose a valid aggregation.');
  if (![c.minimum,c.limit,c.bins].every(n=>Number.isInteger(n)&&n>0)) throw new Error('Chart limits must be positive whole numbers.');
  if (c.type==='scatter'&&(!x.numeric||!y?.numeric)) throw new Error('Scatter plots need two numeric axes.');
  if (c.type==='histogram'&&!x.numeric) throw new Error('Histograms need a numeric X axis.');
  if (c.type==='line'&&!x.numeric) throw new Error('Line charts need a numeric or date X axis.');
  if (c.type!=='histogram'&&c.y!=='count'&&!y.numeric) throw new Error('The Y axis must be numeric.');
  const rows=records.filter(r=>!c.whisky||r.name===c.whisky);
  let skipped=0;
  if (c.type==='scatter') {
    const points=[];
    for (const r of rows) {
      const xv=chartValues(r,c.x)[0], yv=chartValues(r,c.y)[0];
      if (!Number.isFinite(xv)||!Number.isFinite(yv)) {skipped++;continue;}
      points.push({x:xv,y:yv,count:1,records:[r],label:r.name});
    }
    return {points,total:rows.length,skipped,hidden:0};
  }
  if (c.type==='histogram') {
    const valid=rows.map(r=>({r,x:chartValues(r,c.x)[0]})).filter(p=>Number.isFinite(p.x));
    if (!valid.length) return {points:[],total:rows.length,skipped:rows.length,hidden:0};
    const low=Math.min(...valid.map(p=>p.x)), high=Math.max(...valid.map(p=>p.x));
    const width=high===low?1:(high-low)/c.bins, count=high===low?1:c.bins;
    const points=Array.from({length:count},(_,i)=>({x:low+i*width,end:high===low?low:low+(i+1)*width,y:0,count:0,records:[],
      label:high===low?label(c.x,low):`${label(c.x,low+i*width)} to ${label(c.x,low+(i+1)*width)}${i===count-1?' (inclusive)':' (exclusive)'}`}));
    for (const p of valid) {
      const bin=points[Math.min(count-1,Math.floor((p.x-low)/width))];
      bin.y++;bin.count++;bin.records.push(p.r);
    }
    return {points,total:rows.length,skipped:rows.length-valid.length,hidden:0};
  }
  const groups=new Map();
  for (const r of rows) {
    const xs=chartValues(r,c.x), value=c.y==='count'?1:chartValues(r,c.y)[0];
    if (!xs.length || !Number.isFinite(value)) {skipped++;continue;}
    for (const xv of xs) {
      if (!groups.has(xv)) groups.set(xv,{x:xv,values:[],records:[],label:label(c.x,xv)});
      const g=groups.get(xv);g.values.push(value);g.records.push(r);
    }
  }
  let points=[...groups.values()].filter(g=>g.values.length>=c.minimum).map(g=>{
    const values=g.values.sort((a,b)=>a-b), count=values.length;
    const sum=values.reduce((a,b)=>a+b,0);
    const y=c.y==='count'?count:c.aggregate==='sum'?sum:c.aggregate==='median'?
      (values[Math.floor(count/2)]+values[Math.ceil(count/2)-1])/2:sum/count;
    return {x:g.x,y,count,records:g.records,label:g.label};
  });
  const axisSort=(a,b)=>x.numeric?a.x-b.x:a.label.localeCompare(b.label);
  points.sort(c.type==='line'||c.order==='axis'?axisSort:(a,b)=>b.y-a.y||axisSort(a,b));
  const hidden=c.type==='bar'?Math.max(0,points.length-c.limit):0;
  if (c.type==='bar') points=points.slice(0,c.limit);
  return {points,total:rows.length,skipped,hidden};
}

function chartSVG(result,c,esc) {
  const {points}=result, width=960, height=c.type==='bar'?Math.max(240,points.length*34+70):380;
  const metric=c.type==='histogram'||c.y==='count'?'Tasting count':`${c.type==='scatter'?'':c.aggregate+' '}${variable(c.y).label}`;
  const title=`${metric} by ${variable(c.x).label}`;
  const text=(x,y,s,extra='')=>`<text x="${x}" y="${y}" ${extra}>${esc(s)}</text>`;
  const tooltip=p=>`${p.label}${c.type==='scatter'?` · ${variable(c.x).label}: ${label(c.x,p.x)}`:''}: ${number(p.y)} ${metric}; n=${p.count}`;
  let body='';
  if (c.type==='bar') {
    const max=Math.max(1,...points.map(p=>p.y));
    body=points.map((p,i)=>{
      const y=25+i*34;
      return text(240,y+14,p.label.length>32?p.label.slice(0,29)+'...':p.label,'text-anchor="end"')+
        `<rect class="builder-mark" x="255" y="${y}" width="${p.y/max*570}" height="22" rx="3" data-point="${i}" tabindex="0" role="button" aria-label="${esc(tooltip(p))}"><title>${esc(tooltip(p))}</title></rect>`+
        text(835,y+15,`${number(p.y)} (n=${p.count})`);
    }).join('')+text(540,height-10,metric,'text-anchor="middle"');
  } else {
    const histogram=c.type==='histogram';
    const xs=points.map(p=>p.x), ys=points.map(p=>p.y);
    const xmin=Math.min(...xs), xmax=histogram?points.at(-1).end:Math.max(...xs), ymax=Math.max(1,...ys);
    const x=v=>80+(v-xmin)/(xmax-xmin||1)*820;
    const y=v=>310-v/ymax*255;
    body=Array.from({length:5},(_,i)=>{
      const v=ymax*i/4;
      return `<path class="builder-gridline" d="M75 ${y(v)} H915"/>`+text(66,y(v)+4,number(v),'text-anchor="end"');
    }).join('');
    if (histogram) {
      const step=820/points.length;
      body+=points.map((p,i)=>`<rect class="builder-mark" x="${80+i*step+2}" y="${y(p.y)}" width="${Math.max(1,step-4)}" height="${310-y(p.y)}" data-point="${i}" tabindex="0" role="button" aria-label="${esc(tooltip(p))}"><title>${esc(tooltip(p))}</title></rect>`).join('');
    } else {
      if (c.type==='line') body+=`<polyline class="builder-line" points="${points.map(p=>`${x(p.x)},${y(p.y)}`).join(' ')}"/>`;
      body+=points.map((p,i)=>`<circle class="builder-mark" cx="${x(p.x)}" cy="${y(p.y)}" r="${c.type==='scatter'?5:6}" data-point="${i}" tabindex="0" role="button" aria-label="${esc(tooltip(p))}"><title>${esc(tooltip(p))}</title></circle>`).join('');
    }
    body+=Array.from({length:xmin===xmax?1:5},(_,i)=>{
      const v=xmin+(xmax-xmin)*i/4;
      return text(80+i*205,332,c.x==='date'?label(c.x,v):number(v),'text-anchor="middle"');
    }).join('')+text(490,365,variable(c.x).label,'text-anchor="middle"')+text(80,20,metric);
  }
  return `<svg class="builder-svg" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" role="group" aria-label="${esc(title)}"><title>${esc(title)}</title>${body}</svg>`;
}

export function mountChartBuilder(root,archive,{esc,named}) {
  const c={...defaults};
  let filtered=archive, result, detailPage=0, detailRecords=[];
  const options=items=>items.map(([value,title])=>`<option value="${esc(value)}">${esc(title)}</option>`).join('');
  const select=(key,title,items)=>`<label>${title}<select name="${key}">${options(items)}</select></label>`;
  root.innerHTML=`<div class="section-title"><div><div class="eyebrow accent">Your tasting workbench</div><h2>Build your own chart</h2></div></div>
    <article class="card chart-builder"><p class="sub">Choose your axes, explore relationships, or focus on a whisky and its repeat pours. Every point starts with a recorded tasting.</p>
    <div class="builder-presets" aria-label="Whisky chart starting points">${Object.entries(presets).map(([key])=>`<button type="button" data-preset="${key}">${{relationship:'Score vs votes',bottles:'Compare whiskies',history:'Whisky over time',flavours:'Compare flavours'}[key]}</button>`).join('')}</div>
    <form class="builder-controls" aria-label="Custom whisky chart controls">
    ${select('scope','Data selection',[['filtered','Use analytics filters above'],['all','All archive tastings (including unscored)']])}
    ${select('whisky','Whisky focus',[['','All whiskies'],...[...new Set(archive.map(r=>r.name))].sort().map(n=>[n,n])])}
    ${select('type','Chart type',[['scatter','Scatter plot'],['bar','Bar chart'],['line','Line chart'],['histogram','Histogram']])}
    ${select('x','X axis',chartVariables.map(v=>[v.key,v.label]))}
    ${select('y','Y axis',[...chartVariables.filter(v=>v.numeric).map(v=>[v.key,v.label]),['count','Tasting count']])}
    ${select('aggregate','Summarise Y values',[['mean','Mean per tasting'],['median','Median'],['sum','Sum']])}
    ${select('minimum','Minimum tastings per group',[[1,'1+'],[2,'2+'],[3,'3+'],[5,'5+'],[10,'10+']])}
    ${select('order','Bar order',[['value','Highest Y first'],['axis','X axis order']])}
    ${select('limit','Bars to display',[[10,'10'],[20,'20'],[50,'50'],[Number.MAX_SAFE_INTEGER,'All groups']])}
    ${select('bins','Histogram bins',[[5,'5'],[10,'10'],[20,'20'],[30,'30']])}
    <button type="reset" class="quiet">Reset chart</button></form>
    <p class="builder-summary" role="status"></p><div class="builder-plot"></div>
    <p class="fine">Select or keyboard-activate a mark to inspect its tastings. Scores are not attendance-weighted. Missing numeric values are excluded, not treated as zero. Flavour and descriptor groups overlap; their counts must not be added together. Date lines connect recorded meetings, not estimates between them.</p>
    <details class="builder-data"><summary>Chart values and tasting details</summary><div class="builder-values"></div><div class="builder-tastings" aria-live="polite"></div></details></article>`;
  const form=root.querySelector('form'), plot=root.querySelector('.builder-plot'), details=root.querySelector('details');
  const set=(key,value)=>{c[key]=value;form.elements.namedItem(key).value=String(value);};
  function controls() {
    const numeric=variable(c.x).numeric;
    if (['scatter','histogram','line'].includes(c.type)&&!numeric) set('x',c.type==='line'?'date':'votes');
    if (c.type==='histogram') set('y','count');
    else if (c.type==='scatter'&&c.y==='count') set('y','avg');
    for (const option of form.elements.namedItem('x').options)
      option.disabled=c.type!=='bar'&&!variable(option.value).numeric;
    form.elements.namedItem('y').disabled=c.type==='histogram';
    form.elements.namedItem('y').querySelector('[value="count"]').disabled=c.type==='scatter';
    const grouped=c.type==='bar'||c.type==='line';
    for (const key of ['aggregate','minimum','order','limit','bins']) {
      const enabled=key==='bins'?c.type==='histogram':key==='order'||key==='limit'?c.type==='bar':grouped&&(key!=='aggregate'||c.y!=='count');
      form.elements.namedItem(key).disabled=!enabled;
    }
  }
  function showTastings() {
    const page=detailRecords.slice(detailPage*20,(detailPage+1)*20);
    root.querySelector('.builder-tastings').innerHTML=`<p>${detailRecords.length} tasting${detailRecords.length===1?'':'s'} in this mark</p><ul class="compact-list">${page.map(r=>`<li><span>${named(r)}<small>${esc(r.date)}</small></span><span>${r.avg==null?'Unscored':number(r.avg)} · ${r.votes} votes</span></li>`).join('')}</ul>${detailRecords.length>20?`<div class="pager"><button type="button" data-detail-page="-1" ${detailPage?'':'disabled'}>Previous tastings</button><span>Page ${detailPage+1} of ${Math.ceil(detailRecords.length/20)}</span><button type="button" data-detail-page="1" ${(detailPage+1)*20>=detailRecords.length?'disabled':''}>Next tastings</button></div>`:''}`;
  }
  function inspect(index) {
    detailRecords=result.points[index].records;detailPage=0;details.open=true;showTastings();
    const target=root.querySelector('.builder-tastings');target.tabIndex=-1;target.focus();
  }
  function draw() {
    controls();
    result=buildChart(c.scope==='all'?archive:filtered,c);
    const {points,total,skipped,hidden}=result;
    root.querySelector('.builder-summary').textContent=`${total} selected tastings · ${points.length} ${c.type==='scatter'?'points':c.type==='histogram'?'bins':'groups'} shown · ${skipped} excluded for missing axis values${['bar','line'].includes(c.type)&&c.y!=='count'?` · ${c.aggregate} ${variable(c.y).label.toLowerCase()} per group`:''}${hidden?` · ${hidden} groups outside the bar limit`:''}${c.minimum>1&&['bar','line'].includes(c.type)?` · groups require ${c.minimum}+ tastings`:''}${c.whisky?` · ${c.whisky}`:''}`;
    plot.innerHTML=points.length?chartSVG(result,c,esc):'<p class="empty">No chart data matches these settings. Clear the whisky focus, use all archive tastings, lower the group minimum, or broaden the analytics filters.</p>';
    root.querySelector('.builder-values').innerHTML=points.length?`<div class="table-wrap"><table><thead><tr><th>${c.type==='scatter'?'Whisky':esc(variable(c.x).label)}</th>${c.type==='scatter'?`<th>${esc(variable(c.x).label)}</th>`:''}<th>${c.type==='histogram'||c.y==='count'?'Tasting count':esc(variable(c.y).label)}</th><th>Sample / inspect</th></tr></thead><tbody>${points.map((p,i)=>`<tr><td>${esc(p.label)}</td>${c.type==='scatter'?`<td>${esc(label(c.x,p.x))}</td>`:''}<td>${number(p.y)}</td><td><button type="button" class="quiet" data-point="${i}">n=${p.count}</button></td></tr>`).join('')}</tbody></table></div>`:'';
    root.querySelector('.builder-tastings').innerHTML='';
  }
  for (const [key,value] of Object.entries(c)) set(key,value);
  form.onsubmit=e=>e.preventDefault();
  form.onchange=e=>{
    const {name,value}=e.target;
    if (!(name in c)) return;
    set(name,typeof defaults[name]==='number'?Number(value):value);draw();
  };
  form.onreset=e=>{e.preventDefault();for (const [key,value] of Object.entries(defaults)) set(key,value);draw();};
  root.onclick=e=>{
    const preset=e.target.closest('[data-preset]');
    if (preset) {for (const [key,value] of Object.entries(presets[preset.dataset.preset])) set(key,value);draw();return;}
    const point=e.target.closest('[data-point]');
    if (point) inspect(Number(point.dataset.point));
    const turn=e.target.closest('[data-detail-page]');
    if (turn) {detailPage+=Number(turn.dataset.detailPage);showTastings();}
  };
  plot.onkeydown=e=>{
    const point=e.target.closest('[data-point]');
    if (point&&(e.key==='Enter'||e.key===' ')) {e.preventDefault();inspect(Number(point.dataset.point));}
  };
  draw();
  return selection=>{filtered=selection;if(c.scope==='filtered') draw();};
}
