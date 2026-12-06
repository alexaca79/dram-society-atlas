import {toCSV} from './insights.mjs?v=b2078ec2f87e8a7fd01b98cb4ec34960bb9df248';

export const minimumRatingRows=20;

const category=value=>value ? String(value) : 'Unassigned';
const number=value=>Number.isFinite(value)?value:-1;
const typeLabel=value=>value&&value!=='unknown'?value.replaceAll('-',' ').replace(/\b\w/g,c=>c.toUpperCase()):'Unassigned';
const featureColumns=families=>[
  {key:'abv',label:'ABV (%)',kind:'number',value:r=>number(r.abv),print:v=>v<0?'':v},
  {key:'ageYears',label:'Age (years; 0 = no statement)',kind:'number',
    value:r=>Number.isFinite(r.ageYears)?r.ageYears:r.ageStatement==='nas'?0:-1,print:v=>v<0?'':v===0?'NAS':v},
  {key:'ageStatement',label:'Age statement',kind:'category',
    value:r=>r.ageStatement==='years'?'Age stated':r.ageStatement==='nas'?'No age statement':'Unknown'},
  {key:'origin',label:'Origin / style',kind:'category',value:r=>category(r.origin)},
  {key:'distillery',label:'Distillery',kind:'category',value:r=>category(r.distillery)},
  {key:'category',label:'Whisky type',kind:'category',value:r=>typeLabel(r.category)},
  {key:'bottlingType',label:'Bottling type',kind:'category',value:r=>typeLabel(r.bottlingType)},
  {key:'caskFinish',label:'Named cask / finish',kind:'boolean',value:r=>r.cask||r.finish?1:0},
  {key:'blind',label:'Blind tasting flag',kind:'boolean',value:r=>r.blind?1:0},
  {key:'year',label:'Tasting year',kind:'number',value:r=>Number(r.date?.slice(0,4))||-1},
  {key:'familyCount',label:'Flavour family count',kind:'number',value:r=>Object.keys(r.profile||{}).length},
  ...[...new Set(families)].map(family=>({
    key:`flavour:${family}`,label:`${family} flavour`,kind:'boolean',
    value:r=>Object.hasOwn(r.profile||{},family)?1:0
  }))
];

export function buildRatingDataset(records, field, families) {
  const columns=featureColumns(families||[]);
  const rows=[];
  let unscored=0, unprofiled=0;
  records.forEach((record,index)=>{
    if (!Number.isFinite(record?.[field])) {unscored++;return;}
    if (!Object.keys(record.profile||{}).length) {unprofiled++;return;}
    rows.push({
      id:record.id??record.index??index,
      name:record.name||'Unassigned',
      date:record.date||'',
      score:record[field],
      values:Object.fromEntries(columns.map(feature=>[feature.key,feature.value(record)]))
    });
  });
  rows.sort((a,b)=>String(a.id).localeCompare(String(b.id))||a.date.localeCompare(b.date)||a.name.localeCompare(b.name));
  const features=columns.filter(feature=>new Set(rows.map(row=>row.values[feature.key])).size>1);
  return {field,columns,features,rows,unscored,unprofiled,excluded:records.length-rows.length};
}

export function ratingDatasetKey(dataset) {
  return JSON.stringify([
    dataset.field,
    dataset.excluded,
    dataset.features.map(feature=>feature.key),
    dataset.rows.map(row=>[row.id,row.score,Object.values(row.values)]),
  ]);
}

function hash(text) {
  let value=2166136261;
  for (let i=0;i<text.length;i++) {
    value^=text.charCodeAt(i);
    value=Math.imul(value,16777619);
  }
  return value>>>0;
}

function random(seed) {
  let state=seed>>>0;
  return ()=>{
    state+=0x6d2b79f5;
    let t=state;
    t=Math.imul(t^(t>>>15),t|1);
    t^=t+Math.imul(t^(t>>>7),t|61);
    return ((t^(t>>>14))>>>0)/4294967296;
  };
}

function statsFor(rows,indices) {
  let sum=0, squares=0;
  for (const index of indices) {
    const value=rows[index].score;
    sum+=value;squares+=value*value;
  }
  const count=indices.length, mean=count?sum/count:null;
  return {count,sum,squares,mean,sse:count?Math.max(0,squares-sum*sum/count):0};
}

const splitMatches=(split,value)=>split.kind==='category'?value===split.value:value<=split.threshold;

function partition(rows,indices,split) {
  const left=[],right=[];
  for (const index of indices) (splitMatches(split,rows[index].values[split.feature.key])?left:right).push(index);
  return {left,right};
}

function bestFeatureSplit(rows,indices,feature,minLeaf,parentSse) {
  let best=null;
  const accept=split=>{
    if (split.leftCount<minLeaf||split.rightCount<minLeaf||split.gain<=1e-9) return;
    if (!best||split.gain>best.gain+1e-9||
        (Math.abs(split.gain-best.gain)<=1e-9&&String(split.value??split.threshold)<String(best.value??best.threshold))) best=split;
  };
  const n=indices.length;
  if (feature.kind==='category') {
    const groups=new Map();
    for (const index of indices) {
      const value=rows[index].values[feature.key], score=rows[index].score;
      const group=groups.get(value)||{count:0,sum:0,squares:0};
      group.count++;group.sum+=score;group.squares+=score*score;groups.set(value,group);
    }
    const total=statsFor(rows,indices);
    for (const [value,left] of groups) {
      const right={count:n-left.count,sum:total.sum-left.sum,squares:total.squares-left.squares};
      const sse=Math.max(0,left.squares-left.sum*left.sum/left.count)+Math.max(0,right.squares-right.sum*right.sum/right.count);
      accept({feature,kind:'category',value,leftCount:left.count,rightCount:right.count,gain:Math.max(0,parentSse-sse)});
    }
    return best;
  }
  const ordered=indices.map(index=>({index,value:rows[index].values[feature.key],score:rows[index].score}))
    .sort((a,b)=>a.value-b.value||a.index-b.index);
  const total=statsFor(rows,indices);
  let left={count:0,sum:0,squares:0};
  for (let i=0;i<ordered.length-1;i++) {
    const sample=ordered[i];
    left.count++;left.sum+=sample.score;left.squares+=sample.score*sample.score;
    if (sample.value===ordered[i+1].value) continue;
    const right={count:n-left.count,sum:total.sum-left.sum,squares:total.squares-left.squares};
    const sse=Math.max(0,left.squares-left.sum*left.sum/left.count)+
      Math.max(0,right.squares-right.sum*right.sum/right.count);
    accept({feature,kind:'number',threshold:(sample.value+ordered[i+1].value)/2,
      leftCount:left.count,rightCount:right.count,gain:Math.max(0,parentSse-sse)});
  }
  return best;
}

function bestSplit(rows,indices,features,minLeaf) {
  const parent=statsFor(rows,indices);
  let best=null;
  for (const feature of features) {
    const split=bestFeatureSplit(rows,indices,feature,minLeaf,parent.sse);
    if (!split) continue;
    if (!best||split.gain>best.gain+1e-9||
        (Math.abs(split.gain-best.gain)<=1e-9&&feature.label.localeCompare(best.feature.label)<0)) best=split;
  }
  return best;
}

function sampled(features,amount,rng) {
  const copy=[...features];
  for (let i=copy.length-1;i>0;i--) {
    const j=Math.floor(rng()*(i+1));
    [copy[i],copy[j]]=[copy[j],copy[i]];
  }
  return copy.slice(0,amount);
}

function growTree(rows,indices,features,minLeaf,maxDepth,rng,depth=0) {
  const stats=statsFor(rows,indices);
  const leaf={mean:stats.mean,count:stats.count};
  if (depth>=maxDepth||indices.length<minLeaf*2||stats.sse<=1e-9) return leaf;
  const candidates=sampled(features,Math.max(1,Math.ceil(Math.sqrt(features.length))),rng);
  const split=bestSplit(rows,indices,candidates,minLeaf);
  if (!split) return leaf;
  const children=partition(rows,indices,split);
  return {...leaf,split,left:growTree(rows,children.left,features,minLeaf,maxDepth,rng,depth+1),
    right:growTree(rows,children.right,features,minLeaf,maxDepth,rng,depth+1)};
}

function predict(tree,row,index,override=null) {
  let node=tree;
  while (node.split) {
    const feature=node.split.feature;
    const value=override?.key===feature.key?override.values[index]:row.values[feature.key];
    node=splitMatches(node.split,value)?node.left:node.right;
  }
  return node.mean;
}

function oobStats(rows,trees,override=null) {
  const sums=new Float64Array(rows.length), counts=new Uint16Array(rows.length);
  for (const tree of trees) {
    for (let i=0;i<rows.length;i++) {
      if (tree.inBag[i]) continue;
      sums[i]+=predict(tree.root,rows[i],i,override);counts[i]++;
    }
  }
  let squared=0, absolute=0, count=0;
  for (let i=0;i<rows.length;i++) {
    if (!counts[i]) continue;
    const error=rows[i].score-sums[i]/counts[i];
    squared+=error*error;absolute+=Math.abs(error);count++;
  }
  return {mse:count?squared/count:null,rmse:count?Math.sqrt(squared/count):null,
    mae:count?absolute/count:null,covered:count};
}

function shuffled(values,rng) {
  const result=[...values];
  for (let i=result.length-1;i>0;i--) {
    const j=Math.floor(rng()*(i+1));
    [result[i],result[j]]=[result[j],result[i]];
  }
  if (result.every((value,index)=>value===values[index])&&new Set(values).size>1)
    result.push(result.shift());
  return result;
}

function rounded(value) {
  if (!Number.isFinite(value)) return '';
  if (Math.abs(value)>=1000) return String(Math.round(value));
  return Number.isInteger(value)?String(value):value.toFixed(1);
}

function describeSplit(rows,indices,split) {
  if (!split) return null;
  const children=partition(rows,indices,split);
  let question,leftLabel,rightLabel;
  if (split.kind==='category') {
    question=`${split.feature.label} is ${split.value}`;
    leftLabel=String(split.value);
    rightLabel=`Another ${split.feature.label.toLowerCase()}`;
  } else if (split.feature.kind==='boolean') {
    question=`${split.feature.label.replace(/ flavour$/,'')} is present`;
    leftLabel='Absent';rightLabel='Present';
  } else {
    question=`${split.feature.label} is ${rounded(split.threshold)} or lower`;
    leftLabel=`${rounded(split.threshold)} or lower`;rightLabel=`Above ${rounded(split.threshold)}`;
  }
  return {
    key:split.feature.key,label:split.feature.label,question,gain:split.gain,
    left:{label:leftLabel,...statsFor(rows,children.left)},
    right:{label:rightLabel,...statsFor(rows,children.right)}
  };
}

export function analyzeRatings(records, field, families, options={}) {
  const dataset=buildRatingDataset(records,field,families);
  const minimum=options.minimumRows??minimumRatingRows;
  if (dataset.rows.length<minimum)
    return {status:'insufficient',reason:`Need ${minimum} scored, profiled tastings; ${dataset.rows.length} are available.`,dataset};
  if (!dataset.features.length)
    return {status:'no-variables',reason:'The available whisky variables do not vary in this selection.',dataset};
  const all=dataset.rows.map((_,index)=>index), overall=statsFor(dataset.rows,all);
  if (overall.sse<=1e-9)
    return {status:'constant',reason:'Every available score is the same, so there is no rating variation to explain.',dataset};
  const minLeaf=Math.max(3,Math.min(8,Math.floor(dataset.rows.length/50)+2));
  const root=bestSplit(dataset.rows,all,dataset.features,minLeaf);
  if (!root)
    return {status:'no-split',reason:'No variable has enough observations on both sides of a useful tree split.',dataset};
  const seed=hash(`${field}|${dataset.rows.map(r=>`${r.id}|${r.score}|${Object.values(r.values).join('|')}`).join(';')}`);
  const rng=random(seed), treeCount=options.treeCount??24, maxDepth=options.maxDepth??4;
  const trees=[];
  for (let t=0;t<treeCount;t++) {
    const sample=Array.from({length:dataset.rows.length},()=>Math.floor(rng()*dataset.rows.length));
    const inBag=new Uint8Array(dataset.rows.length);
    for (const index of sample) inBag[index]=1;
    trees.push({root:growTree(dataset.rows,sample,dataset.features,minLeaf,maxDepth,rng),inBag});
  }
  const oob=oobStats(dataset.rows,trees), permutations=options.permutations??3;
  let denominator=0;
  const variables=dataset.features.map((feature,featureIndex)=>{
    let permutedMse=0;
    for (let repeat=0;repeat<permutations;repeat++) {
      const rngPermutation=random(hash(`${seed}|${feature.key}|${repeat}`));
      const values=shuffled(dataset.rows.map(row=>row.values[feature.key]),rngPermutation);
      permutedMse+=oobStats(dataset.rows,trees,{key:feature.key,values}).mse;
    }
    permutedMse/=permutations;
    const rawIncrease=Math.sqrt(permutedMse)-oob.rmse;
    denominator+=Math.max(0,rawIncrease);
    const fullSplit=bestFeatureSplit(dataset.rows,all,feature,minLeaf,overall.sse);
    return {key:feature.key,label:feature.label,rawIncrease,rmseIncrease:Math.max(0,rawIncrease),
      order:featureIndex,best:describeSplit(dataset.rows,all,fullSplit)};
  });
  for (const variable of variables)
    variable.importance=denominator?100*variable.rmseIncrease/denominator:0;
  variables.sort((a,b)=>b.importance-a.importance||b.rawIncrease-a.rawIncrease||a.order-b.order);
  const baselineSquared=Array.from({length:dataset.rows.length},(_,index)=>(dataset.rows[index].score-overall.mean)**2)
    .reduce((sum,value)=>sum+value,0)/dataset.rows.length;
  return {
    status:'ready',dataset,minLeaf,treeCount,variables,
    root:describeSplit(dataset.rows,all,root),
    quality:{
      ...oob,baselineRmse:Math.sqrt(baselineSquared),
      baselineMae:dataset.rows.reduce((sum,row)=>sum+Math.abs(row.score-overall.mean),0)/dataset.rows.length,
      r2:baselineSquared?1-oob.mse/baselineSquared:null
    }
  };
}

export function ratingDatasetTable(dataset) {
  const target=dataset.field==='mine'?'Your score':'Club average';
  return [[
    'Tasting ID','Whisky','Meeting',target,
    ...dataset.columns.map(feature=>feature.label)
  ],...dataset.rows.map(row=>[
    row.id,row.name,row.date,row.score,
    ...dataset.columns.map(feature=>{
      const value=row.values[feature.key];
      if (feature.print) return feature.print(value);
      if (feature.kind==='boolean') return value?'Yes':'No';
      return value;
    })
  ])];
}

export function ratingDatasetCSV(dataset) {
  return toCSV(ratingDatasetTable(dataset));
}

export function ratingImportanceSVG(analysis,esc) {
  const variables=analysis.variables.filter(variable=>variable.importance>0.01).slice(0,8);
  if (!variables.length) return '';
  const maximum=Math.max(...variables.map(variable=>variable.importance));
  const height=38+variables.length*37;
  const body=variables.map((variable,index)=>{
    const y=29+index*37,width=500*variable.importance/maximum;
    const label=variable.label.length>31?`${variable.label.slice(0,28)}…`:variable.label;
    return `<text class="importance-name" x="222" y="${y+12}" text-anchor="end">${esc(label)}</text>`+
      `<rect class="importance-track" x="235" y="${y}" width="500" height="17" rx="3"/>`+
      `<rect class="importance-bar" x="235" y="${y}" width="${width.toFixed(1)}" height="17" rx="3">`+
      `<title>${esc(variable.label)}: ${variable.importance.toFixed(1)}% of positive held-out impact</title></rect>`+
      `<text class="importance-value" x="747" y="${y+12}">${variable.importance.toFixed(1)}%</text>`;
  }).join('');
  return `<svg class="importance-chart" viewBox="0 0 800 ${height}" role="img" aria-label="Tree model variable importance, ranked by positive held-out impact"><title>Relative rating variable importance</title>${body}</svg>`;
}
