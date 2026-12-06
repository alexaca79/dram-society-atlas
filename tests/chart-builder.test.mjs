import {test} from 'node:test';
import assert from 'node:assert/strict';
import {buildChart,chartValues,chartVariables,geographyBucket,groupStats,metricLabel,niceTicks,chartTable,chartSVG} from '../site/chart-builder.mjs';
import {toCSV} from '../site/insights.mjs';

const rows=[
  {name:'Repeat',date:'2025-01-03',avg:0,votes:0,distillery:'A',country:'Scotland',region:'Islay',category:'single-malt',origin:'Islay',profile:{Oak:['oak','honey'],Sweet:['honey']},blind:true},
  {name:'Repeat',date:'2024-01-03',avg:80,votes:10,distillery:'A',country:'Scotland',region:'Islay',category:'single-malt',origin:'Islay',profile:{Oak:['oak']},blind:true},
  {name:'Other',date:'2025-02-03',avg:100,votes:20,distillery:null,origin:'',profile:{},blind:true},
  {name:'Unscored',date:'2025-02-03',avg:null,votes:0,distillery:'B',country:'Canada',region:'Manitoba',category:'single-malt',origin:'Canada',profile:{},blind:false}
];
test('scatter keeps zeros and omits only missing values; whisky focus includes repeat pours',()=>{
  const result=buildChart(rows,{type:'scatter',x:'votes',y:'avg',whisky:'Repeat'});
  assert.deepEqual(result.points.map(p=>[p.x,p.y]),[[0,0],[10,80]]);
  assert.equal(result.total,2);
  assert.equal(buildChart(rows,{}).skipped,1);
  assert.equal(buildChart(rows,{whisky:'No match'}).points.length,0);
});
test('group summaries are per tasting, not vote weighted, with counts and minimums',()=>{
  const c={type:'bar',x:'name',y:'avg'};
  const result=buildChart(rows,c);
  assert.equal(result.points.find(p=>p.label==='Repeat').y,40);
  assert.equal(result.skipped,1);
  assert.deepEqual(buildChart(rows,{...c,minimum:2}).points.map(p=>[p.label,p.y,p.count]),[['Repeat',40,2]]);
  assert.equal(buildChart(rows,{...c,aggregate:'sum'}).points.find(p=>p.label==='Repeat').y,80);
  assert.equal(buildChart(rows,{...c,aggregate:'median'}).points.find(p=>p.label==='Repeat').y,40);
  assert.equal(buildChart(rows,{...c,y:'count'}).points.reduce((n,p)=>n+p.y,0),4);
});
test('family and descriptor groups overlap without duplicating a tasting within a group',()=>{
  assert.deepEqual(chartValues(rows[0],'descriptor'),['oak','honey']);
  const result=buildChart(rows,{type:'bar',x:'descriptor',y:'count'});
  assert.equal(result.points.find(p=>p.label==='honey').count,1);
  assert.equal(result.points.find(p=>p.label==='oak').count,2);
  assert.equal(result.skipped,2);
  assert.equal(chartValues(rows[2],'distillery')[0],'Unassigned');
});
test('region and region-to-distillery dimensions preserve geographic hierarchy',()=>{
  assert.deepEqual(chartValues(rows[0],'region'),['Islay']);
  assert.deepEqual(chartValues(rows[0],'regionDistillery'),['Islay → A']);
  assert.deepEqual(chartValues(rows[2],'regionDistillery'),['Unassigned → Unassigned distillery']);
  const result=buildChart(rows,{type:'bar',x:'regionDistillery',y:'count'});
  assert.deepEqual(result.points.map(p=>[p.label,p.count]),[
    ['Islay → A',2],['Canada → B',1],['Unassigned → Unassigned distillery',1]
  ]);
});
test('geography uses Scotch regions, Bourbon for US bourbon, and countries elsewhere',()=>{
  const bucket=(country,region,category,origin='')=>geographyBucket({country,region,category,origin});
  assert.equal(bucket('Scotland','Speyside','single-malt'),'Speyside');
  assert.equal(bucket('Scotland','','blended'),'Scotland');
  assert.equal(bucket('United States','Kentucky','bourbon'),'Bourbon');
  assert.equal(bucket('United States','Kentucky','unknown','Bourbon'),'Bourbon');
  assert.equal(bucket('United States','Kentucky','rye'),'United States');
  assert.equal(bucket('United States','Washington','single-malt'),'United States');
  assert.equal(bucket('Canada','Manitoba','blended'),'Canada');
  assert.equal(bucket('India','','single-malt'),'India');
  assert.equal(bucket('Japan','Tohoku','single-malt'),'Japan');
});
test('date and year lines are chronological regardless of bar sorting; limits are explicit',()=>{
  const result=buildChart(rows,{type:'line',x:'date',y:'avg',limit:1});
  assert.deepEqual(result.points.map(p=>new Date(p.x).toISOString().slice(0,10)),['2024-01-03','2025-01-03','2025-02-03']);
  const limited=buildChart(rows,{type:'bar',x:'name',y:'count',limit:1});
  assert.equal(limited.points.length,1);
  assert.equal(limited.hidden,2);
});
test('histograms count every finite observation once, including max boundary and constant values',()=>{
  const result=buildChart(rows,{type:'histogram',x:'avg',bins:5});
  assert.deepEqual(result.points.map(p=>p.y),[1,0,0,0,2]);
  assert.equal(result.points.at(-1).end,100);
  assert.equal(result.skipped,1);
  const constant=buildChart([rows[0],rows[3]],{type:'histogram',x:'votes'});
  assert.equal(constant.points.length,1);
  assert.equal(constant.points[0].y,2);
  assert.equal(buildChart([rows[3]],{type:'histogram',x:'avg'}).points.length,0);
});
test('all recorded axis variables work with appropriate chart types',()=>{
  for (const v of chartVariables) {
    assert.ok(buildChart(rows,{type:'bar',x:v.key,y:'count'}).points.length);
    if (v.numeric) assert.ok(buildChart(rows,{type:'scatter',x:v.key,y:'avg'}).points.length);
  }
  assert.throws(()=>buildChart(rows,{type:'scatter',x:'name'}),/numeric/);
  assert.throws(()=>buildChart(rows,{type:'line',x:'family'}),/numeric or date/);
  assert.throws(()=>buildChart(rows,{type:'histogram',x:'source'}),/numeric/);
  assert.throws(()=>buildChart(rows,{limit:0}),/positive/);
});

test('blind flag is a two-state chart grouping with explicit labels',()=>{
  assert.deepEqual(chartValues(rows[0],'blind'),['Blind']);
  assert.deepEqual(chartValues(rows[3],'blind'),['Not flagged blind']);
  const result=buildChart(rows,{type:'bar',x:'blind',y:'count',sort:'axis'});
  assert.deepEqual(result.points.map(point=>[point.label,point.y]),[
    ['Blind',3],['Not flagged blind',1],
  ]);
});

const esc=s=>String(s).replace(/[&<>"]/g,ch=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'})[ch]);
const pours=[['A',70,'2020-01-01'],['A',80,'2020-01-11'],['A',90,'2020-01-21'],['B',84,'2021-01-01'],['B',85,'2021-01-01'],['B',86,'2021-01-01'],['C',95,'2022-06-01']]
  .map(([distillery,avg,date],i)=>({name:`${distillery}${i}`,date,avg,votes:i+1,distillery,origin:'Islay',profile:{}}));
const bar={type:'bar',x:'distillery',y:'avg'};
const order=(config)=>buildChart(pours,{...bar,...config}).points.map(p=>p.label);

test('group statistics use sample standard deviation and interpolated quartiles',()=>{
  const s=groupStats([9,2,4,4,4,5,5,7]);
  assert.equal(s.count,8);assert.equal(s.mean,5);assert.equal(s.median,4.5);
  assert.ok(Math.abs(s.sd-Math.sqrt(32/7))<1e-12);
  assert.deepEqual([s.q1,s.q3,s.iqr,s.min,s.max],[4,5.5,1.5,2,9]);
  assert.deepEqual(groupStats([7]),{count:1,sum:7,mean:7,median:7,sd:null,q1:7,q3:7,iqr:null,min:7,max:7});
  assert.equal(groupStats([]),null);
});
test('bars can summarise each group by percentile, extremes or spread',()=>{
  const value=(aggregate,label)=>buildChart(pours,{...bar,aggregate}).points.find(p=>p.label===label)?.y;
  assert.deepEqual(['q1','median','q3','min','max'].map(a=>value(a,'A')),[75,80,85,70,90]);
  assert.equal(value('sd','A'),10);
  assert.ok(Math.abs(value('sd','B')-1)<1e-12);
  const spread=buildChart(pours,{...bar,aggregate:'sd'});
  assert.equal(spread.insufficient,1);
  assert.equal(value('sd','C'),undefined);
  const a=buildChart(pours,bar).points.find(p=>p.label==='A');
  assert.equal(a.stats.sd,10);assert.equal(a.stats.count,3);
  assert.equal(buildChart(pours,{...bar,y:'count'}).points[0].stats,null);
});
test('bars sort by value, spread, sample size or axis; single tastings sort last by spread',()=>{
  assert.deepEqual(order({}),['C','B','A']);
  assert.deepEqual(order({sort:'value-asc'}),['A','B','C']);
  assert.deepEqual(order({sort:'sd-desc'}),['A','B','C']);
  assert.deepEqual(order({sort:'sd-asc'}),['B','A','C']);
  assert.deepEqual(order({sort:'iqr-desc'}),['A','B','C']);
  assert.deepEqual(order({sort:'count-desc'}),['A','B','C']);
  assert.deepEqual(order({sort:'axis-desc'}),['C','B','A']);
  const limited=buildChart(pours,{...bar,sort:'sd-asc',limit:1});
  assert.deepEqual([limited.points[0].label,limited.hidden],['B',2]);
  assert.throws(()=>buildChart(pours,{...bar,sort:'random'}),/sort/);
  assert.throws(()=>buildChart(pours,{...bar,variation:'whiskers'}),/variation/);
  assert.throws(()=>buildChart(pours,{...bar,axis:'log'}),/axis/);
  assert.throws(()=>buildChart(pours,{...bar,aggregate:'mode'}),/aggregation/);
});
test('chart tables expose every spread statistic and format date measures',()=>{
  const table=chartTable(buildChart(pours,{...bar,sort:'axis'}),bar);
  assert.equal(table.head[1],'Mean club score');
  assert.deepEqual(table.rows[0],['A',80,3,80,10,75,80,85,70,90]);
  assert.deepEqual(table.rows[2].slice(0,5),['C',95,1,95,null]);
  const dates={...bar,y:'date',sort:'axis'};
  assert.equal(chartTable(buildChart(pours,dates),dates).rows[0][1],'2020-01-11');
  const days={...dates,aggregate:'sd'};
  assert.equal(chartTable(buildChart(pours,days),days).rows[0][1],10);
  assert.equal(metricLabel(days),'Standard deviation of meeting date (days)');
  assert.equal(metricLabel({type:'bar',y:'avg',aggregate:'q1'}),'25th percentile club score');
  const scatter={type:'scatter',x:'votes',y:'avg'};
  assert.deepEqual(chartTable(buildChart(pours,scatter),scatter).head,['Whisky','Meeting','Vote count','Club score']);
  assert.equal(toCSV([['=SUM(A1)',1.5,null]]),'\uFEFF"\'=SUM(A1)",1.5,""');
});
test('nice axis ticks cover the data and counts stay whole',()=>{
  assert.deepEqual(niceTicks(0,100),[0,20,40,60,80,100]);
  assert.deepEqual(niceTicks(70,95),[70,75,80,85,90,95]);
  assert.deepEqual(niceTicks(0,3,true),[0,1,2,3]);
  const flat=niceTicks(5,5);
  assert.ok(flat[0]<5&&flat.at(-1)>5);
});
test('every chart type and variation renders finite SVG with marks only for multi-tasting groups',()=>{
  const configs=[{type:'scatter',x:'votes',y:'avg'},{type:'histogram',x:'avg'},{...bar,y:'count'},{type:'line',x:'date',y:'avg'},{...bar,aggregate:'sd'},{...bar,y:'date'}];
  for (const variation of ['both','sd','iqr','box','range','none'])
    for (const axis of ['zero','fit']) configs.push({...bar,variation,axis},{type:'line',x:'year',y:'avg',variation,axis});
  for (const config of configs) {
    const svg=chartSVG(buildChart(pours,config),{...bar,variation:'both',sort:'value-desc',limit:20,minimum:1,axis:'zero',bins:10,aggregate:'mean',...config},esc);
    assert.doesNotMatch(svg,/NaN|undefined|Infinity/,JSON.stringify(config));
  }
  const full={...bar,variation:'both',aggregate:'mean',axis:'zero'};
  const both=chartSVG(buildChart(pours,full),full,esc);
  assert.equal(both.match(/class="builder-box"/g).length,2);
  assert.equal(both.match(/class="builder-sd"/g).length,2);
  assert.equal(both.match(/<rect class="builder-mark"/g).length,3);
  const zoomed={...full,axis:'fit'};
  const dots=chartSVG(buildChart(pours,zoomed),zoomed,esc);
  assert.equal(dots.match(/<circle class="builder-mark"/g).length,3);
  assert.doesNotMatch(dots,/<rect class="builder-mark"/);
  const none={...full,variation:'none'};
  assert.doesNotMatch(chartSVG(buildChart(pours,none),none,esc),/builder-spread/);
  const sd={...full,aggregate:'sd'};
  assert.doesNotMatch(chartSVG(buildChart(pours,sd),sd,esc),/builder-spread/);
});
