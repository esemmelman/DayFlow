const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const source=fs.readFileSync('app.js','utf8');

function setup(){
 const timers=new Map();
 const storage=new Map();
 const context={
  currentUser:{id:'owner'},tasks:[],legacyTasks:[],remoteTaskIds:new Set(),
  syncTimer:null,syncInProgress:false,syncAgain:false,
  refreshTimer:null,refreshRequested:false,editVersion:0,savedVersion:0,refreshVersion:0,
  setTimeout(callback,delay){const timer={};timers.set(timer,{callback,delay});return timer;},
  clearTimeout(timer){timers.delete(timer);},
  localStorage:{getItem:key=>storage.get(key),setItem:(key,value)=>storage.set(key,value)},
  document:{getElementById(){return null;}},
  toTimeValue:time=>time,isWeeklyOccurrence:()=>false,console,
 };
 vm.createContext(context);
 vm.runInContext(source.slice(source.indexOf('function setSyncStatus('),source.indexOf('function key(')),context);
 context.renderEverything=()=>{};
 context.runAllDayRollover=()=>{};
 return {context,async runTimer(delay){
  const entry=[...timers].find(([,timer])=>timer.delay===delay);
  assert.ok(entry,`Expected a ${delay} ms timer`);
  timers.delete(entry[0]);
  await entry[1].callback();
 }};
}

const existing={id:'existing',title:'Existing',date:null};
const appointment={id:'new',title:'Pickup appointment',date:'2026-12-11',time:'16:00'};

test('a realtime notification preserves the queued save and refreshes after it',async()=>{
 const {context,runTimer}=setup();
 let rows=[existing];
 context.supabaseClient={from:()=>({
  upsert:async values=>{rows=values;return {};},
  select:()=>({order:async()=>({data:rows})}),
 })};
 context.tasks.push(existing,appointment);
 context.save();
 context.scheduleRemoteRefresh();
 await runTimer(250);
 assert.equal(rows.find(row=>row.id==='new')?.start_time,'16:00');
 await runTimer(350);
 assert.equal(context.tasks.find(task=>task.id==='new')?.time,'16:00');
});

test('a stale refresh cannot replace edits made while the request was in flight',async()=>{
 const {context}=setup();
 let resolveRead;
 context.supabaseClient={from:()=>({select:()=>({order:()=>new Promise(resolve=>{resolveRead=resolve;})})})};
 const refresh=context.loadRemoteTasks();
 context.tasks.push(appointment);
 context.save();
 resolveRead({data:[existing]});
 await refresh;
 assert.equal(context.tasks[0],appointment);
});
