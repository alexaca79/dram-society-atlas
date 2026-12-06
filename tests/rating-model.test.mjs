import {test} from 'node:test';
import assert from 'node:assert/strict';
import {analyzeRatings,buildRatingDataset,ratingDatasetCSV,ratingDatasetKey,ratingImportanceSVG} from '../site/rating-model.mjs';

const row=(index,smoke,score)=>({
  id:`t${index}`,name:smoke?'Smoky whisky':'Fruit whisky',date:'2025-06-01',
  avg:score,mine:score,abv:46,ageStatement:'nas',ageYears:null,origin:'Scotland',
  distillery:'Example',category:'single-malt',bottlingType:'official',cask:'',finish:'',
  profile:smoke?{Smoke:['peat'],Other:['note']}:{Fruit:['pear'],Other:['note']},
  blind:Math.floor(index/2)%2===0
});
const rows=Array.from({length:40},(_,index)=>row(index,index%2===0,index%2===0?90:60));

test('rating dataset retains real zero scores and excludes only unscored or unprofiled rows',()=>{
  const input=[
    {...row(0,false,0),name:'Zero, "Pour"'},
    {...row(1,true,null)},
    {...row(2,true,88),profile:{}}
  ];
  const dataset=buildRatingDataset(input,'avg',['Smoke']);
  assert.equal(dataset.rows.length,1);
  assert.equal(dataset.rows[0].score,0);
  assert.equal(dataset.rows[0].values['flavour:Smoke'],0);
  assert.equal(dataset.rows[0].values.blind,1);
  assert.deepEqual([dataset.unscored,dataset.unprofiled],[1,1]);
  const csv=ratingDatasetCSV(dataset);
  assert.match(csv,/\"Zero, \"\"Pour\"\"\"/);
  assert.match(csv,/,0,/);
  assert.match(csv,/"Blind tasting flag"/);
  assert.match(csv,/"No","Yes",2025/);
});

test('blind flag participates in the model dataset when it varies',()=>{
  const dataset=buildRatingDataset(rows,'avg',['Smoke']);
  assert.ok(dataset.columns.find(feature=>feature.key==='blind'));
  assert.ok(dataset.features.find(feature=>feature.key==='blind'));
  assert.deepEqual(new Set(dataset.rows.map(row=>row.values.blind)),new Set([0,1]));
});

test('random forest finds the variable that separates held-out ratings',()=>{
  const result=analyzeRatings(rows,'avg',['Smoke']);
  assert.equal(result.status,'ready');
  assert.equal(result.variables[0].key,'flavour:Smoke');
  assert.ok(result.variables[0].importance>99);
  assert.match(result.root.question,/Smoke is present/);
  assert.equal(result.root.left.mean,60);
  assert.equal(result.root.right.mean,90);
  assert.ok(result.quality.rmse<result.quality.baselineRmse);
  assert.ok(result.quality.r2>.5);
  const svg=ratingImportanceSVG(result,value=>value);
  assert.match(svg,/Smoke flavour/);
  assert.doesNotMatch(svg,/NaN|undefined|Infinity/);
});

test('tree analysis is deterministic and reports samples that cannot support a model',()=>{
  const first=analyzeRatings(rows,'avg',['Smoke']), second=analyzeRatings(rows,'avg',['Smoke']);
  assert.deepEqual(
    first.variables.map(({key,importance,rawIncrease})=>({key,importance,rawIncrease})),
    second.variables.map(({key,importance,rawIncrease})=>({key,importance,rawIncrease}))
  );
  const reversed=analyzeRatings([...rows].reverse(),'avg',['Smoke']);
  assert.deepEqual(
    first.variables.map(({key,importance,rawIncrease})=>({key,importance,rawIncrease})),
    reversed.variables.map(({key,importance,rawIncrease})=>({key,importance,rawIncrease}))
  );
  assert.equal(analyzeRatings(rows.slice(0,19),'avg',['Smoke']).status,'insufficient');
  assert.equal(analyzeRatings(rows.map((r,index)=>({...r,avg:80+index*0})),'avg',['Smoke']).status,'constant');
});

test('model dataset keys stay current only while the model input is unchanged',()=>{
  const original=buildRatingDataset(rows,'avg',['Smoke']);
  assert.equal(ratingDatasetKey(original),ratingDatasetKey(buildRatingDataset([...rows].reverse(),'avg',['Smoke'])));
  assert.notEqual(ratingDatasetKey(original),ratingDatasetKey(buildRatingDataset(rows.map((row,index)=>index?row:{...row,avg:89}),'avg',['Smoke'])));
  assert.notEqual(ratingDatasetKey(original),ratingDatasetKey(buildRatingDataset([...rows,{...row(40,true,91),profile:{}}],'avg',['Smoke'])));
});
