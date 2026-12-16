const {test}=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const source=require('node:fs').readFileSync('app.js','utf8');
function setup(tasks){
 const element=()=>({children:[],style:{},classList:{add(){}},setAttribute(){},
  append(child){this.children.push(child);},replaceChildren(...children){this.children=children;},
  querySelector(){return this.children[5];},get firstElementChild(){return this.children[0];}});
 const grid=element();
 grid.parentElement={};
 const context=vm.createContext({tasks,document:{createElement:element,getElementById:id=>id==='weekGrid'?grid:element()},
  formatTimeRange:start=>start,toTimeValue:value=>value});
 for(const [start,end] of [['function key(','function runAllDayRollover('],['function timeToMinutes(','function taskOccupiesHour('],['const weekPanel=','function openScheduleDate(']]){
  vm.runInContext(source.slice(source.indexOf(start),source.indexOf(end)),context);
 }
 context.showWeek(new Date(2027,0,3));
 return {grid,context};
}

test('Sunday opens the prior Monday across New Year and uses local clock minutes',()=>{
 const {grid}=setup([
  {date:'2026-12-28',time:null,title:'Holiday'},
  {date:'2027-1-3',time:'09:30',title:'Meeting'},
  {date:'2027-1-4',time:'12:00',title:'Next week'}
 ]);
 assert.equal(grid.children.length,24);
 assert.equal(grid.children[2].children.length,24);
 assert.equal(grid.children[4].children[0].textContent,'Holiday');
 const meeting=grid.children[23].children[0];
 assert.equal(meeting.textContent,'Meeting');
 assert.equal(parseFloat(meeting.style.top)*14.4,570);
 assert.equal(grid.children[5].children.length,0);
});

test('overlaps use separate lanes until the group ends',()=>{
 const {context}=setup([]);
 const events=context.weekLanes([{time:'00:00',endTime:'01:00'},{time:'00:30',endTime:'00:55'},{time:'01:00'}]);
 assert.deepEqual(Array.from(events,e=>[e.lane,e.count]),[[0,2],[1,2],[0,1]]);
});
