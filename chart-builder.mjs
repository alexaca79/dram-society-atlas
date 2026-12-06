import {sourceKind,toCSV} from './insights.mjs?v=b2078ec2f87e8a7fd01b98cb4ec34960bb9df248';

export const chartVariables=[
  {key:'avg',label:'Club score',numeric:true},
  {key:'votes',label:'Vote count',numeric:true},
  {key:'year',label:'Tasting year',numeric:true},
  {key:'date',label:'Meeting date',numeric:true},
  {key:'families',label:'Flavour family count',numeric:true},
  {key:'name',label:'Whisky'},
  {key:'distillery',label:'Distillery'},
  {key:'region',label:'Region / country'},
  {key:'regionDistillery',label:'Region / country → Distillery'},
  {key:'origin',label:'Origin / style'},
  {key:'blind',label:'Blind tasting flag'},
  {key:'family',label:'Flavour family'},
  {key:'descriptor',label:'Tasting descriptor'},
  {key:'source',label:'Flavour evidence'}
];
const variable=key=>chartVariables.find(v=>v.key===key);
export const aggregates={mean:'Mean',median:'Median (50th percentile)',q1:'25th percentile',q3:'75th percentile',min:'Minimum',max:'Maximum',sd:'Standard deviation',sum:'Sum'};
export const variations={both:'25–75% box + mean ± 1 SD',sd:'Mean ± 1 standard deviation',iqr:'25th to 75th percentile',box:'Box plot: min, quartiles, max',range:'Minimum to maximum',none:'No variation marks'};
export const sorts={'value-desc':'Highest value first','value-asc':'Lowest value first','sd-desc':'Most variable first (SD)','sd-asc':'Most consistent first (SD)','iqr-desc':'Widest 25–75% spread first','count-desc':'Most tastings first','axis':'X axis: A–Z / low to high','axis-desc':'X axis: Z–A / high to low'};
const spreadSorts=['sd-desc','sd-asc','iqr-desc'];
const locations=['mean','median','q1','q3','min','max'];
const phrases={mean:'Mean',median:'Median',q1:'25th percentile',q3:'75th percentile',min:'Lowest',max:'Highest',sd:'Standard deviation of',sum:'Total'};
const legends={
  both:'Box: 25th to 75th percentile, line at the median. Dark whiskers: mean ± 1 standard deviation.',
  sd:'Whiskers: mean ± 1 standard deviation; tick at the mean.',
  iqr:'Whiskers: 25th to 75th percentile; tick at the median.',
  box:'Box: 25th to 75th percentile, line at the median. Whiskers: lowest to highest value.',
  range:'Whiskers: lowest to highest value.'
};
const defaults={type:'scatter',x:'votes',y:'avg',aggregate:'mean',variation:'both',sort:'value-desc',limit:20,minimum:1,axis:'zero',bins:10,scope:'filtered',whisky:''};
const presets={
  relationship:{label:'Score vs votes',type:'scatter',x:'votes',y:'avg',axis:'fit'},
  bottles:{label:'Compare whiskies',type:'bar',x:'name',y:'avg'},
  history:{label:'Whisky over time',type:'line',x:'date',y:'avg',variation:'none',axis:'fit'},
  flavours:{label:'Flavour score spread',type:'bar',x:'family',y:'avg',aggregate:'median',variation:'box',axis:'fit'},
  spread:{label:'Most variable distilleries',type:'bar',x:'distillery',y:'avg',sort:'sd-desc',minimum:3,axis:'fit'},
  regions:{label:'Region / country → distillery',type:'bar',x:'regionDistillery',y:'avg',sort:'axis',axis:'fit'},
  blind:{label:'Blind vs not flagged',type:'bar',x:'blind',y:'avg',sort:'axis',axis:'fit'}
};
const number=n=>Number.isInteger(n)?String(n):n.toFixed(2);
const label=(key,value)=>key==='date'?new Date(value).toISOString().slice(0,10):typeof value==='number'?number(value):String(value);
const spreadOn=c=>['bar','line'].includes(c.type)&&c.y!=='count'&&c.variation!=='none'&&locations.includes(c.aggregate);
const round=v=>Number(v.toFixed(4));

// Date spreads are shown in days; date locations as ISO dates.
function formats(c) {
  const dateY=c.y==='date';
  const location=v=>v==null?null:dateY?label('date',v):round(v);
  const spread=v=>v==null?null:round(dateY?v/864e5:v);
  const value=v=>c.type==='histogram'||c.y==='count'?v:c.type==='scatter'||locations.includes(c.aggregate)?location(v):c.aggregate==='sd'?spread(v):round(v);
  return {location,spread,value,show:v=>v==null?'n/a':typeof v==='number'?number(v):v};
}

function quantile(sorted,p) {
  const pos=(sorted.length-1)*p, lo=Math.floor(pos), hi=Math.ceil(pos);
  return sorted[lo]+(sorted[hi]-sorted[lo])*(pos-lo);
}

// Sample SD (n - 1); percentiles interpolate linearly, matching Excel PERCENTILE.INC.
export function groupStats(values) {
  const v=[...values].sort((a,b)=>a-b), n=v.length;
  if (!n) return null;
  const sum=v.reduce((a,b)=>a+b,0), mean=sum/n;
  const sd=n>1?Math.sqrt(v.reduce((s,x)=>s+(x-mean)**2,0)/(n-1)):null;
  const q1=quantile(v,.25), q3=quantile(v,.75);
  return {count:n,sum,mean,median:quantile(v,.5),sd,q1,q3,iqr:n>1?q3-q1:null,min:v[0],max:v[n-1]};
}

export function metricLabel(c) {
  c={...defaults,...c};
  if (c.type==='histogram'||c.y==='count') return 'Tasting count';
  const name=variable(c.y).label;
  return c.type==='scatter'?name:`${phrases[c.aggregate]} ${name.toLowerCase()}${c.y==='date'&&c.aggregate==='sd'?' (days)':''}`;
}

export function niceTicks(lo,hi,integer=false) {
  if (!(hi>lo)) {const pad=Math.abs(lo)*.05||1; lo-=pad; hi+=pad;}
  let step=10**Math.floor(Math.log10((hi-lo)/4));
  const ratio=(hi-lo)/4/step;
  step*=ratio>=7.5?10:ratio>=3.5?5:ratio>=1.5?2:1;
  if (integer) step=Math.max(1,step);
  const start=Math.floor(lo/step)*step, ticks=[Number(start.toFixed(10))];
  while (ticks.at(-1)<hi-step*1e-9) ticks.push(Number((start+ticks.length*step).toFixed(10)));
  return ticks;
}

export function geographyBucket(r) {
  const country=r.country?.trim(), region=r.region?.trim();
  if (country==='Scotland') return region || country;
  if (country==='United States' && (r.category==='bourbon' || r.origin?.trim()==='Bourbon')) return 'Bourbon';
  return country || region || r.origin?.trim() || 'Unassigned';
}

export function chartValues(r,key) {
  if (key==='year') return [Number(r.date.slice(0,4))];
  if (key==='date') return [Date.parse(`${r.date}T00:00:00Z`)];
  if (key==='families') return [Object.keys(r.profile).length];
  if (key==='family') return Object.keys(r.profile);
  if (key==='descriptor') return [...new Set(Object.values(r.profile).flat())];
  if (key==='source') return [sourceKind(r)];
  if (key==='region') return [geographyBucket(r)];
  if (key==='regionDistillery') return [`${geographyBucket(r)} → ${r.distillery || 'Unassigned distillery'}`];
  if (key==='blind') return [r.blind?'Blind':'Not flagged blind'];
  if (variable(key)?.numeric) return Number.isFinite(r[key])?[r[key]]:[];
  return [r[key] || 'Unassigned'];
}

export function buildChart(records,config) {
  const c={...defaults,...config}, x=variable(c.x), y=variable(c.y);
  if (!x || (!y && c.y!=='count')) throw new Error('Choose a valid chart variable.');
  if (!['bar','line','scatter','histogram'].includes(c.type)) throw new Error('Choose a valid chart type.');
  if (!Object.hasOwn(aggregates,c.aggregate)) throw new Error('Choose a valid aggregation.');
  if (!Object.hasOwn(variations,c.variation)) throw new Error('Choose a valid variation display.');
  if (!Object.hasOwn(sorts,c.sort)) throw new Error('Choose a valid sort order.');
  if (!['zero','fit'].includes(c.axis)) throw new Error('Choose a valid axis range.');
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
    return {points,total:rows.length,skipped,hidden:0,insufficient:0};
  }
  if (c.type==='histogram') {
    const valid=rows.map(r=>({r,x:chartValues(r,c.x)[0]})).filter(p=>Number.isFinite(p.x));
    if (!valid.length) return {points:[],total:rows.length,skipped:rows.length,hidden:0,insufficient:0};
    const low=Math.min(...valid.map(p=>p.x)), high=Math.max(...valid.map(p=>p.x));
    const width=high===low?1:(high-low)/c.bins, count=high===low?1:c.bins;
    const points=Array.from({length:count},(_,i)=>({x:low+i*width,end:high===low?low:low+(i+1)*width,y:0,count:0,records:[],
      label:high===low?label(c.x,low):`${label(c.x,low+i*width)} to ${label(c.x,low+(i+1)*width)}${i===count-1?' (inclusive)':' (exclusive)'}`}));
    for (const p of valid) {
      const bin=points[Math.min(count-1,Math.floor((p.x-low)/width))];
      bin.y++;bin.count++;bin.records.push(p.r);
    }
    return {points,total:rows.length,skipped:rows.length-valid.length,hidden:0,insufficient:0};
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
  let insufficient=0;
  let points=[...groups.values()].filter(g=>g.values.length>=c.minimum).flatMap(g=>{
    const stats=groupStats(g.values), y=c.y==='count'?stats.count:stats[c.aggregate];
    if (y==null) {insufficient++;return [];}
    return [{x:g.x,y,count:stats.count,stats:c.y==='count'?null:stats,records:g.records,label:g.label}];
  });
  const axisSort=(a,b)=>x.numeric?a.x-b.x:a.label.localeCompare(b.label);
  // Single-tasting groups have no spread, so they sort last in either direction.
  const bySpread=(key,direction)=>(a,b)=>{
    const u=a.count>1?a.stats?.[key]:null, v=b.count>1?b.stats?.[key]:null;
    if (u==null||v==null) return Number(u==null)-Number(v==null);
    return direction*(u-v);
  };
  const comparators={'value-desc':(a,b)=>b.y-a.y,'value-asc':(a,b)=>a.y-b.y,'sd-desc':bySpread('sd',-1),'sd-asc':bySpread('sd',1),
    'iqr-desc':bySpread('iqr',-1),'count-desc':(a,b)=>b.count-a.count,'axis':axisSort,'axis-desc':(a,b)=>axisSort(b,a)};
  points.sort(c.type==='line'?axisSort:(a,b)=>comparators[c.sort](a,b)||b.count-a.count||axisSort(a,b));
  const hidden=c.type==='bar'?Math.max(0,points.length-c.limit):0;
  if (c.type==='bar') points=points.slice(0,c.limit);
  return {points,total:rows.length,skipped,hidden,insufficient};
}

export function chartTable(result,c) {
  c={...defaults,...c};
  const xName=variable(c.x).label, metric=metricLabel(c), f=formats(c);
  if (c.type==='scatter') return {head:['Whisky','Meeting',xName,metric],
    rows:result.points.map(p=>[p.label,p.records[0].date,c.x==='date'?label('date',p.x):round(p.x),f.value(p.y)])};
  if (c.type==='histogram'||c.y==='count') return {head:[c.type==='histogram'?`${xName} range`:xName,metric],rows:result.points.map(p=>[p.label,p.y])};
  return {head:[xName,metric,'Tastings','Mean',`Standard deviation${c.y==='date'?' (days)':''}`,'25th percentile','Median','75th percentile','Minimum','Maximum'],
    rows:result.points.map(({label:name,y,count,stats:s})=>[name,f.value(y),count,f.location(s.mean),f.spread(s.sd),f.location(s.q1),f.location(s.median),f.location(s.q3),f.location(s.min),f.location(s.max)])};
}

function spreadValues(p,c) {
  const s=p.stats;
  if (!spreadOn(c)||!s||s.count<2) return [];
  return {sd:[s.mean-s.sd,s.mean+s.sd],iqr:[s.q1,s.q3],box:[s.min,s.max],range:[s.min,s.max],both:[s.q1,s.q3,s.mean-s.sd,s.mean+s.sd]}[c.variation];
}

// Draws spread marks along the value axis; `mid` is the mark's position on the other axis.
function spreadMarks(p,c,scale,mid,horizontal) {
  if (!spreadValues(p,c).length) return '';
  const s=p.stats, at=(v,cross)=>horizontal?`${scale(v)} ${cross}`:`${cross} ${scale(v)}`;
  const seg=(v1,c1,v2,c2)=>`M${at(v1,c1)}L${at(v2,c2)}`;
  const whisker=(lo,hi,cls,w=5)=>`<path class="${cls}" d="${seg(lo,mid,hi,mid)}${seg(lo,mid-w,lo,mid+w)}${seg(hi,mid-w,hi,mid+w)}"/>`;
  const tick=(v,cls,w)=>`<path class="${cls}" d="${seg(v,mid-w,v,mid+w)}"/>`;
  const box=()=>{
    const a=scale(s.q1), b=scale(s.q3), start=Math.min(a,b), size=Math.max(1,Math.abs(b-a));
    return horizontal?`<rect class="builder-box" x="${start}" y="${mid-7}" width="${size}" height="14"/>`:`<rect class="builder-box" x="${mid-7}" y="${start}" width="14" height="${size}"/>`;
  };
  const marks={
    sd:()=>whisker(s.mean-s.sd,s.mean+s.sd,'builder-sd')+tick(s.mean,'builder-sd',8),
    iqr:()=>whisker(s.q1,s.q3,'builder-iqr')+tick(s.median,'builder-median',8),
    box:()=>whisker(s.min,s.max,'builder-range')+box()+tick(s.median,'builder-median',7),
    range:()=>whisker(s.min,s.max,'builder-range'),
    both:()=>box()+tick(s.median,'builder-median',7)+whisker(s.mean-s.sd,s.mean+s.sd,'builder-sd',4)+
      `<circle class="builder-mean" ${horizontal?`cx="${scale(s.mean)}" cy="${mid}"`:`cx="${mid}" cy="${scale(s.mean)}"`} r="3"/>`
  };
  return `<g class="builder-spread" aria-hidden="true">${marks[c.variation]()}</g>`;
}

export function chartSVG(result,c,esc) {
  c={...defaults,...c};
  const {points}=result, f=formats(c), metric=metricLabel(c), title=`${metric} by ${variable(c.x).label}`;
  const counts=c.type==='histogram'||c.y==='count', fit=c.axis==='fit'&&c.type!=='histogram';
  const show=v=>f.show(f.value(v)), at=v=>f.show(f.location(v)), px=v=>Math.round(v*10)/10;
  const text=(x,y,s,extra='')=>`<text x="${x}" y="${y}" ${extra}>${esc(s)}</text>`;
  const tooltip=p=>{
    const s=p.stats, base=`${p.label}${c.type==='scatter'?` · ${variable(c.x).label}: ${label(c.x,p.x)}`:''} · ${metric}: ${show(p.y)} · ${p.count} tasting${p.count===1?'':'s'}`;
    if (!s) return base;
    return `${base} · mean ${at(s.mean)} · SD ${s.sd==null?'n/a (one tasting)':f.show(f.spread(s.sd))} · 25th–75th percentile ${at(s.q1)} to ${at(s.q3)} · median ${at(s.median)} · range ${at(s.min)} to ${at(s.max)}`;
  };
  const mark=(shape,attrs,p,i)=>`<${shape} class="builder-mark" ${attrs} data-point="${i}" tabindex="0" role="button" aria-label="${esc(tooltip(p))}"><title>${esc(tooltip(p))}</title></${shape}>`;
  const extent=points.flatMap(p=>[p.y,...spreadValues(p,c)]);
  const ticks=niceTicks(fit?Math.min(...extent):Math.min(0,...extent),fit?Math.max(...extent):Math.max(counts?1:0,...extent),counts);
  const lo=ticks[0], hi=ticks.at(-1), share=v=>(v-lo)/(hi-lo);
  const tickLabel=v=>{const t=f.value(v);return typeof t==='number'?String(round(t)):t;};
  const svg=(height,body)=>`<svg class="builder-svg" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 960 ${height}" role="group" aria-label="${esc(title)}"><title>${esc(title)}</title>${body}</svg>`;
  if (c.type==='bar') {
    const height=30+points.length*34+56, bottom=height-50, x=v=>px(255+share(v)*570), base=x(Math.min(Math.max(0,lo),hi));
    let body=ticks.map(t=>`<path class="builder-gridline" d="M${x(t)} 24V${bottom}"/>`+text(x(t),bottom+18,tickLabel(t),'text-anchor="middle"')).join('');
    body+=points.map((p,i)=>{
      const top=30+i*34, mid=top+11, name=p.label.length>32?p.label.slice(0,29)+'...':p.label;
      const shape=fit?`<path class="builder-track" d="M255 ${mid}H825"/>`+spreadMarks(p,c,x,mid,true)+mark('circle',`cx="${x(p.y)}" cy="${mid}" r="6"`,p,i)
        :mark('rect',`x="${Math.min(base,x(p.y))}" y="${top}" width="${Math.max(1,px(Math.abs(x(p.y)-base)))}" height="22" rx="3"`,p,i)+spreadMarks(p,c,x,mid,true);
      return text(240,top+15,name,'text-anchor="end"')+shape+text(835,top+15,`${show(p.y)} (n=${p.count})`);
    }).join('');
    return svg(height,body+text(540,height-8,metric,'text-anchor="middle"'));
  }
  const histogram=c.type==='histogram', xs=points.map(p=>p.x);
  const xmin=Math.min(...xs), xmax=histogram?points.at(-1).end:Math.max(...xs);
  const x=v=>px(80+(v-xmin)/(xmax-xmin||1)*820), y=v=>px(310-share(v)*255);
  let body=ticks.map(t=>`<path class="builder-gridline" d="M75 ${y(t)}H915"/>`+text(66,y(t)+4,tickLabel(t),'text-anchor="end"')).join('');
  if (histogram) {
    const step=820/points.length;
    body+=points.map((p,i)=>mark('rect',`x="${px(80+i*step+2)}" y="${y(p.y)}" width="${px(Math.max(1,step-4))}" height="${px(y(0)-y(p.y))}"`,p,i)).join('');
  } else {
    if (c.type==='line') body+=`<polyline class="builder-line" points="${points.map(p=>`${x(p.x)},${y(p.y)}`).join(' ')}"/>`;
    body+=points.map((p,i)=>(c.type==='line'?spreadMarks(p,c,y,x(p.x),false):'')+mark('circle',`cx="${x(p.x)}" cy="${y(p.y)}" r="${c.type==='scatter'?5:6}"`,p,i)).join('');
  }
  body+=Array.from({length:xmin===xmax?1:5},(_,i)=>{
    const v=xmin+(xmax-xmin)*i/4;
    return text(80+i*205,332,c.x==='date'?label(c.x,v):number(v),'text-anchor="middle"');
  }).join('')+text(490,365,variable(c.x).label,'text-anchor="middle"')+text(80,20,metric);
  return svg(380,body);
}

export function mountChartBuilder(root,archive,{esc,named,chartIntentURL='',blind=null}) {
  const c={...defaults};
  let filtered=archive, result, detailPage=0, detailRecords=[];
  const options=items=>items.map(([value,title])=>`<option value="${esc(value)}">${esc(title)}</option>`).join('');
  const select=(key,title,items)=>`<label>${title}<select name="${key}">${options(items)}</select></label>`;
  root.innerHTML=`<div class="section-title"><div><div class="eyebrow accent">Your tasting workbench</div><h2>Build your own chart</h2></div></div>
    <article class="card chart-builder"><p class="sub">Choose your axes, compare each group's typical score with its spread, sort by value or consistency, or focus on a whisky and its repeat pours. Every point starts with a recorded tasting.</p>
    ${blind?.caveat?`<p class="blind-caveat"><b>Blind tasting flag.</b> ${esc(blind.caveat)}</p>`:''}
    <form class="builder-ai" aria-label="Describe a whisky chart" ${chartIntentURL?'':'data-unavailable'}>
      <label for="chart-request">Describe the chart you want</label>
      <div class="builder-ai-row"><input id="chart-request" name="prompt" type="text" maxlength="240" required placeholder="e.g. Compare average club scores by region and distillery" ${chartIntentURL?'':'disabled'}><button type="submit" class="primary" ${chartIntentURL?'':'disabled'}>Build chart</button></div>
      <p class="builder-ai-status" role="status">${chartIntentURL?'Ask in plain language; the assistant only fills in the controls below.':'Natural-language chart building is available on the deployed site.'}</p>
    </form>
    <div class="builder-presets" aria-label="Whisky chart starting points">${Object.entries(presets).map(([key,p])=>`<button type="button" data-preset="${key}">${esc(p.label)}</button>`).join('')}</div>
    <form class="builder-controls" aria-label="Custom whisky chart controls">
    ${select('scope','Data selection',[['filtered','Use analytics filters above'],['all','All archive tastings (including unscored)']])}
    ${select('whisky','Whisky focus',[['','All whiskies'],...[...new Set(archive.map(r=>r.name))].sort().map(n=>[n,n])])}
    ${select('type','Chart type',[['scatter','Scatter plot'],['bar','Bar chart'],['line','Line chart'],['histogram','Histogram']])}
    ${select('x','X axis',chartVariables.map(v=>[v.key,v.label]))}
    ${select('y','Y axis',[...chartVariables.filter(v=>v.numeric).map(v=>[v.key,v.label]),['count','Tasting count']])}
    ${select('aggregate','Summarise Y per group',Object.entries(aggregates))}
    ${select('variation','Show variation',Object.entries(variations))}
    ${select('sort','Sort bars',Object.entries(sorts))}
    ${select('limit','Bars to display',[[10,'10'],[20,'20'],[50,'50'],[Number.MAX_SAFE_INTEGER,'All groups']])}
    ${select('minimum','Minimum tastings per group',[[1,'1+'],[2,'2+'],[3,'3+'],[5,'5+'],[10,'10+']])}
    ${select('axis','Value axis',[['zero','Start at zero'],['fit','Zoom to the data']])}
    ${select('bins','Histogram bins',[[5,'5'],[10,'10'],[20,'20'],[30,'30']])}
    <button type="reset" class="quiet">Reset chart</button></form>
    <div class="builder-meta"><p class="builder-summary" role="status"></p><a class="quiet" data-chart-download download="whisky-chart.csv" href="#">Download chart values (CSV)</a></div>
    <p class="builder-legend" hidden></p><div class="builder-plot"></div>
    <p class="fine">Select or keyboard-activate a mark to inspect its tastings. Variation marks show the spread between tastings in each group: sample standard deviation (n − 1) and 25th/75th percentiles interpolated like Excel PERCENTILE.INC. The archive keeps one club average per tasting, not individual ballots, so this is not the spread of members' scores for a single pour. Groups with one tasting have no spread and sort last by variability. Scores are not attendance-weighted. Missing numeric values are excluded, not treated as zero. Flavour and descriptor groups overlap; their counts must not be added together. Date lines connect recorded meetings, not estimates between them.</p>
    <details class="builder-data"><summary>Chart values, spread statistics and tasting details</summary><div class="builder-values"></div><div class="builder-tastings" aria-live="polite"></div></details></article>`;
  const form=root.querySelector('.builder-controls'), plot=root.querySelector('.builder-plot'), details=root.querySelector('details');
  const legend=root.querySelector('.builder-legend'), download=root.querySelector('[data-chart-download]');
  const aiForm=root.querySelector('.builder-ai'), aiStatus=root.querySelector('.builder-ai-status');
  const set=(key,value)=>{c[key]=value;form.elements.namedItem(key).value=String(value);};
  function controls() {
    if (['scatter','histogram','line'].includes(c.type)&&!variable(c.x).numeric) set('x',c.type==='line'?'date':'votes');
    if (c.type==='histogram') set('y','count');
    else if (c.type==='scatter'&&c.y==='count') set('y','avg');
    if (c.y==='count'&&spreadSorts.includes(c.sort)) set('sort','value-desc');
    for (const option of form.elements.namedItem('x').options)
      option.disabled=c.type!=='bar'&&!variable(option.value).numeric;
    form.elements.namedItem('y').querySelector('[value="count"]').disabled=c.type==='scatter';
    for (const option of form.elements.namedItem('sort').options)
      option.disabled=c.y==='count'&&spreadSorts.includes(option.value);
    const grouped=c.type==='bar'||c.type==='line', stats=grouped&&c.y!=='count';
    const enabled={y:c.type!=='histogram',aggregate:stats,variation:stats&&locations.includes(c.aggregate),sort:c.type==='bar',
      limit:c.type==='bar',minimum:grouped,axis:c.type!=='histogram',bins:c.type==='histogram'};
    for (const [key,on] of Object.entries(enabled)) form.elements.namedItem(key).disabled=!on;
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
    const {points,total,skipped,hidden,insufficient}=result, grouped=['bar','line'].includes(c.type);
    const summary=[`${total} selected tastings`,`${points.length} ${c.type==='scatter'?'points':c.type==='histogram'?'bins':'groups'} shown`,`${skipped} excluded for missing axis values`];
    if (grouped&&c.y!=='count') summary.push(`${metricLabel(c).toLowerCase()} per group`);
    if (c.type==='bar') summary.push(`sort: ${sorts[c.sort]}`);
    if (insufficient) summary.push(`${insufficient} single-tasting group${insufficient===1?' has':'s have'} no standard deviation`);
    if (hidden) summary.push(`${hidden} groups outside the bar limit`);
    if (c.minimum>1&&grouped) summary.push(`groups require ${c.minimum}+ tastings`);
    if (c.whisky) summary.push(c.whisky);
    root.querySelector('.builder-summary').textContent=summary.join(' · ');
    const spread=spreadOn(c)&&points.some(p=>p.count>1), dots=c.type==='bar'&&c.axis==='fit';
    const notes=[spread&&legends[c.variation],spread&&points.some(p=>p.count<2)&&'Groups with one tasting have no variation marks.',
      dots&&'Zoomed axis: dots mark each group value instead of bars, so small differences are visible without exaggerated bar lengths.'].filter(Boolean);
    legend.textContent=notes.join(' ');legend.hidden=!notes.length;
    plot.innerHTML=points.length?chartSVG(result,c,esc):'<p class="empty">No chart data matches these settings. Clear the whisky focus, use all archive tastings, lower the group minimum, or broaden the analytics filters.</p>';
    const table=chartTable(result,c), {show}=formats(c);
    root.querySelector('.builder-values').innerHTML=points.length?`<div class="table-wrap"><table><thead><tr>${table.head.map(h=>`<th>${esc(h)}</th>`).join('')}<th>Inspect</th></tr></thead><tbody>${table.rows.map((row,i)=>`<tr>${row.map(v=>`<td>${esc(show(v))}</td>`).join('')}<td><button type="button" class="quiet" data-point="${i}">n=${points[i].count}</button></td></tr>`).join('')}</tbody></table></div>`:'';
    download.hidden=!points.length;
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
  aiForm.onsubmit=async e=>{
    e.preventDefault();
    if (!chartIntentURL) return;
    const prompt=aiForm.elements.namedItem('prompt'), button=aiForm.querySelector('button');
    if (!prompt.value.trim()) return;
    const promptText=prompt.value.toLocaleLowerCase();
    const whiskyOptions=[...form.elements.namedItem('whisky').options].filter(option=>option.value);
    const namedMatches=whiskyOptions.filter(option=>promptText.includes(option.value.toLocaleLowerCase()));
    const longest=namedMatches.reduce((size,option)=>Math.max(size,option.value.length),0);
    const whiskyHints=namedMatches.filter(option=>option.value.length===longest);
    const whiskyHint=whiskyHints.length===1?whiskyHints[0].value:'';
    const original=button.textContent;
    button.disabled=true; prompt.disabled=true; aiForm.setAttribute('aria-busy','true');
    aiStatus.dataset.state='busy'; aiStatus.textContent='Building the chart…';
    try {
      const response=await fetch(chartIntentURL,{method:'POST',credentials:'omit',headers:{'content-type':'application/json'},
        body:JSON.stringify({prompt:prompt.value})});
      const result=await response.json().catch(()=>({}));
      if (!response.ok) throw new Error(result.error || `The chart assistant returned HTTP ${response.status}.`);
      if (!result.chart || typeof result.chart!=='object' || Array.isArray(result.chart))
        throw new Error('The chart assistant returned an unsupported chart.');
      const resolved={};
      for (const [key,value] of Object.entries(result.chart)) {
        if (!(key in defaults)) throw new Error(`The chart assistant returned an unsupported control: ${key}.`);
        const control=form.elements.namedItem(key);
        if (!control?.options) throw new Error(`The chart assistant cannot set ${key}.`);
        let selected=String(value);
        if (key==='whisky' && selected) {
          const normalized=selected.toLocaleLowerCase();
          const match=[...control.options].find(option=>option.value.toLocaleLowerCase()===normalized);
          if (!match) throw new Error(`No whisky named “${selected}” is in this archive. Try the exact archive name.`);
          selected=match.value;
        }
        if (![...control.options].some(option=>option.value===selected))
          throw new Error(`The chart assistant selected an unsupported ${key} value.`);
        resolved[key]=typeof defaults[key]==='number'?Number(selected):selected;
      }
      if (whiskyHint) resolved.whisky=whiskyHint;
      for (const [key,value] of Object.entries(resolved)) set(key,value);
      draw();
      aiStatus.dataset.state='success';
      aiStatus.textContent=result.explanation || 'Chart updated. Review the controls below to fine-tune it.';
    } catch (error) {
      aiStatus.dataset.state='error';
      aiStatus.textContent=`Could not build that chart: ${error.message}`;
    } finally {
      aiForm.removeAttribute('aria-busy'); button.disabled=false; prompt.disabled=false; button.textContent=original;
      prompt.focus();
    }
  };
  root.onclick=e=>{
    const link=e.target.closest('a[data-chart-download]');
    if (link) {
      const table=chartTable(result,c), url=URL.createObjectURL(new Blob([toCSV([table.head,...table.rows])],{type:'text/csv;charset=utf-8'}));
      link.download=`whisky-chart-${c.type}-${c.x}-${c.y}.csv`;link.href=url;setTimeout(()=>URL.revokeObjectURL(url),30000);return;
    }
    const preset=e.target.closest('[data-preset]');
    if (preset) {
      for (const [key,value] of Object.entries(defaults)) if (key!=='scope'&&key!=='whisky') set(key,value);
      for (const [key,value] of Object.entries(presets[preset.dataset.preset])) if (key!=='label') set(key,value);
      draw();return;
    }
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
