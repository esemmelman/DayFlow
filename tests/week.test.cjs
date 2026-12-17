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
 const context=vm.createContext({tasks,document:{createTextNode:text=>({textContent:text}),createElement:element,getElementById:id=>id==='weekGrid'?grid:element()},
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
 assert.equal(grid.children[2].children.length,15);
 assert.equal(grid.children[2].children[0].textContent,'9 AM');
 assert.equal(grid.children[4].children[0].textContent,'Holiday');
 const slot=grid.children[23].children[0];
 assert.equal(slot.style.gridRow,'2 / -1');
 assert.equal(slot.children[0].textContent,'Meeting');
 assert.equal(slot.children[0].children[1].textContent,'9:30am');
 assert.equal(grid.parentElement.scrollTop,0);
});

test('blank week cells open the editor for the selected day and hour',()=>{
 const {grid,context}=setup([{date:'2027-1-3',time:'09:30',title:'Meeting'}]);
 const calls=[];
 context.openAppointmentEditor=(task,defaults)=>calls.push([task,{...defaults}]);
 const allDay=grid.children[4],hour=grid.children[5].children[0];
 assert.equal(hour.style.gridRow,'1 / 3');
 hour.onclick();
 allDay.onclick({target:allDay});
 allDay.onclick({target:{}});
 assert.deepEqual(calls,[
  [null,{date:'2026-12-28',time:9,allDay:false}],
  [null,{date:'2026-12-28',time:null,allDay:true}]
 ]);
});

test('same-time events stack and display only the recorded time range',()=>{
 const {grid,context}=setup([
  {date:'2026-12-28',time:'00:00',endTime:'01:30',title:'A'},
  {date:'2026-12-28',time:'00:00',title:'B'},
  {date:'2026-12-28',time:'00:15',title:'C'}
 ]);
 const slot=grid.children[5].children[0];
 assert.equal(slot.children.length,2);
 assert.equal(slot.style.gridRow,'1 / 2');
 assert.equal(slot.children[0].children[1].textContent,'12:00–1:30am');
 assert.equal(context.weekTimeLabel({time:'11:45',endTime:'12:15'}),'11:45am–12:15pm');
 assert.equal(context.weekTimeLabel({time:null}),'');
});
