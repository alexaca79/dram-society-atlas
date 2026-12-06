export function meetingRecap(records, date) {
  const pours=records.filter(r=>r.date===date);
  const scored=pours.filter(r=>Number.isFinite(r.avg));
  const best=scored.length?Math.max(...scored.map(r=>r.avg)):null;
  return {pours, scored:scored.length, votes:pours.reduce((s,r)=>s+r.votes,0),
    mean:scored.length?scored.reduce((s,r)=>s+r.avg,0)/scored.length:null,
    leaders:scored.filter(r=>r.avg===best)};
}

export function sourceKind(r) {
  if (!Object.keys(r.profile).length) return 'Missing';
  return r.sourceKind || (r.source?'Producer':'Club notes');
}

export const sourceKinds=['Club notes','Other club tasting','Producer','Retailer','Independent review','Catalogue match','Verified research','Missing'];

export function historicalCoverage(records) {
  const bins=new Map();
  for (const r of records) {
    const year=r.date.slice(0,4);
    if (!bins.has(year)) bins.set(year,{year,total:0,...Object.fromEntries(sourceKinds.map(k=>[k,0]))});
    const bin=bins.get(year); bin.total++; bin[sourceKind(r)]++;
  }
  return [...bins.values()].sort((a,b)=>a.year.localeCompare(b.year));
}

export function rankedSlice(records, field, mode) {
  if (!records.length || mode==='all') return records;
  const direction=mode==='bottom'?1:-1;
  const ordered=[...records].sort((a,b)=>direction*(a[field]-b[field]));
  const limit=mode==='top10'?Math.min(10,ordered.length):Math.ceil(ordered.length/4);
  const cutoff=ordered[limit-1][field];
  return ordered.filter(r=>direction*(r[field]-cutoff)<=0);
}

export const gap=r=>Number.isFinite(r.mine)&&Number.isFinite(r.avg)?r.mine-r.avg:null;
export const signed=n=>n==null?'—':`${n>0?'+':''}${n.toFixed(1)}`;

export function toCSV(rows) {
  const cell=v=>{
    if (typeof v==='number') return String(v);
    const text=String(v??'');
    const safe=/^\s*[=+\-@]|^[\t\r\n]/.test(text)?"'"+text:text;
    return `"${safe.replaceAll('"','""')}"`;
  };
  return '\uFEFF'+rows.map(row=>row.map(cell).join(',')).join('\r\n');
}

export function ratingsCSV(records) {
  return toCSV([['Whisky','Meeting','Distillery','Blind','Blind basis','My score','Club average','Difference','Families','Profile source'],
    ...records.map(r=>[r.name,r.date,r.distillery,r.blind?'Yes':'No',r.blindBasis||'unflagged',r.mine,r.avg,gap(r)==null?null:Number(gap(r).toFixed(2)),Object.keys(r.profile).join('; '),sourceKind(r)])]);
}

export function compareRows(rows, field, sort) {
  const copy=[...rows];
  const gapSort=sort==='above'||sort==='below';
  return copy.sort((a,b)=>{
    if (gapSort) {
      const x=gap(a),y=gap(b);
      if (x==null || y==null) return Number(x==null)-Number(y==null);
      const diff=sort==='above'?y-x:x-y;
      if (diff) return diff;
    }
    if (sort==='recent') return b.date.localeCompare(a.date)||a.name.localeCompare(b.name);
    return (sort==='lowest'?a[field]-b[field]:b[field]-a[field])||b.votes-a.votes||a.name.localeCompare(b.name);
  });
}
