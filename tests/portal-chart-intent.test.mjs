import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {DatabaseSync} from "node:sqlite";
import worker from "../portal/worker.mjs";
import {chartDefaults,validateChartIntent} from "../portal/chart-intent.mjs";

function database() {
  const db = new DatabaseSync(":memory:");
  db.exec(readFileSync(new URL("../portal/migrations/0004_chart_intent.sql", import.meta.url), "utf8"));
  return {
    prepare(sql) {
      const statement = db.prepare(sql);
      return {
        bind(...params) {
          return {
            first: async () => statement.get(...params) ?? null,
            all: async () => ({results: statement.all(...params)}),
            run: async () => ({meta: {changes: Number(statement.run(...params).changes)}}),
          };
        },
      };
    },
    close: () => db.close(),
  };
}

test("chart intent validation rejects fields and combinations the workbench cannot apply", () => {
  const intent={chart:{...chartDefaults,type:"bar",x:"regionDistillery",y:"avg"},explanation:"Scores by region and distillery."};
  assert.equal(validateChartIntent(intent).chart.x,"regionDistillery");
  const displayLabels=validateChartIntent({
    chart:{...chartDefaults,type:"Grouped comparison bar chart",x:"region → distillery",y:"average club score",aggregate:"average",limit:"20"},
  }).chart;
  assert.deepEqual([displayLabels.type,displayLabels.x,displayLabels.y,displayLabels.aggregate,displayLabels.limit],
    ["bar","regionDistillery","avg","mean",20]);
  const regional=validateChartIntent({chart:{...chartDefaults}},"Compare average club scores by region and distillery").chart;
  assert.deepEqual([regional.type,regional.x,regional.y],["bar","regionDistillery","avg"]);
  const timeline=validateChartIntent({chart:{...chartDefaults,type:"line",x:"name"}},"Show Glenmorangie Signet scores over time").chart;
  assert.deepEqual([timeline.type,timeline.x,timeline.variation],["line","date","none"]);
  const blind=validateChartIntent({chart:{...chartDefaults}},"Compare average scores for blind and non-blind tastings").chart;
  assert.deepEqual([blind.type,blind.x,blind.y],["bar","blind","avg"]);
  assert.equal(validateChartIntent({chart:{...chartDefaults,x:"Blind tasting flag"}}).chart.x,"blind");
  assert.throws(()=>validateChartIntent({...intent,unexpected:true}),/unsupported response/);
  assert.throws(()=>validateChartIntent({chart:{...chartDefaults,type:"scatter",x:"name",y:"avg"}}),/numeric axes/);
});

test("public chart assistant accepts two representative prompts, then enforces its daily cap", async t => {
  const DB=database(); t.after(()=>DB.close());
  const calls=[];
  const env={
    DB, PUBLIC_SITE_ORIGIN:"https://alexaca79.github.io", CHART_INTENT_DAILY_LIMIT:2,
    AI:{run:async (model,input)=>{
      calls.push({model,input});
      const prompt=JSON.parse(input.messages[1].content).request;
      if (prompt.includes("region")) return {response:JSON.stringify({
        chart:{...chartDefaults,x:"regionDistillery",sort:"axis"},
        explanation:"Mean club score for each region and distillery.",
      })};
      return {choices:[{message:{content:JSON.stringify({
        chart:{...chartDefaults,type:"line",x:"date",variation:"none",whisky:"Glenmorangie Signet"},
        explanation:"Club score for Glenmorangie Signet over time.",
      })}}]};
    }},
  };
  const request=async (prompt, origin=env.PUBLIC_SITE_ORIGIN, extra={})=>{
    const response=await worker.fetch(new Request("https://portal.example/api/chart-intent",{
      method:"POST",headers:{origin,"content-type":"application/json"},
      body:JSON.stringify({prompt,...extra}),
    }),env,{waitUntil(){}});
    return {status:response.status,headers:response.headers,data:await response.json()};
  };
  const preflight=await worker.fetch(new Request("https://portal.example/api/chart-intent",{
    method:"OPTIONS",headers:{origin:env.PUBLIC_SITE_ORIGIN,"access-control-request-method":"POST"},
  }),env,{waitUntil(){}});
  assert.equal(preflight.status,204);
  assert.equal(preflight.headers.get("access-control-allow-origin"),env.PUBLIC_SITE_ORIGIN);
  assert.equal((await request("x".repeat(241))).status,400);
  assert.equal(calls.length,0);
  const region=await request("Compare average scores by region and distillery");
  assert.equal(region.status,200);
  assert.equal(region.data.chart.x,"regionDistillery");
  assert.equal(region.headers.get("access-control-allow-origin"),env.PUBLIC_SITE_ORIGIN);
  const overTime=await request("Show Glenmorangie Signet over time");
  assert.equal(overTime.status,200);
  assert.deepEqual(
    [overTime.data.chart.type,overTime.data.chart.x,overTime.data.chart.whisky],
    ["line","date","Glenmorangie Signet"]
  );
  assert.equal((await request("Show a third chart")).status,429);
  assert.equal(calls.length,2);
  assert.equal((await request("Blocked by origin","https://evil.example")).status,403);
});
