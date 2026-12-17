// TEST

// DayFlow v0.8-m99.7

const DAYFLOW_VERSION='v0.8-m99.7';
document.title=`DayFlow ${DAYFLOW_VERSION}`;
document.querySelector('.version').textContent=DAYFLOW_VERSION;

let legacyTasks=JSON.parse(localStorage.getItem('df6')||'[]');
let tasks=[...legacyTasks];
let currentUser=null,remoteTaskIds=new Set(),syncTimer=null,syncInProgress=false,syncAgain=false,taskChannel=null;
let refreshTimer=null,refreshRequested=false,editVersion=0,savedVersion=0,refreshVersion=0;
const supabaseSettings=window.DAYFLOW_SUPABASE||{};
function dayFlowAuthStorage(storage,sessionKey,now=()=>new Date()){
 async function readSession(){
  const value=await storage.getItem(sessionKey);
  if(value===null)return null;
  const entry=JSON.parse(value);
  if(entry.expiresAt>now().getTime())return entry;
  await storage.removeItem(sessionKey);
  return null;
 }
 function sessionId(value){
  const payload=JSON.parse(value).access_token.split('.')[1];
  return JSON.parse(atob(payload.replace(/-/g,'+').replace(/_/g,'/'))).session_id;
 }
 return {
  async getItem(key){return key===sessionKey?(await readSession())?.value??null:storage.getItem(key);},
  async setItem(key,value){
   if(key!==sessionKey)return storage.setItem(key,value);
   const id=sessionId(value);
   const previous=await readSession();
   const expiration=now();
   const day=expiration.getDate();
   expiration.setDate(1);
   expiration.setMonth(expiration.getMonth()+4);
   const lastDay=new Date(expiration.getFullYear(),expiration.getMonth()+1,0).getDate();
   expiration.setDate(Math.min(day,lastDay));
   const expiresAt=previous&&previous.id===id?previous.expiresAt:expiration.getTime();
   await storage.setItem(key,JSON.stringify({id,expiresAt,value}));
  },
  removeItem(key){return storage.removeItem(key);},
 };
}
function dayFlowSessionStore(fallback){
 const database=new Promise((resolve,reject)=>{
  const request=indexedDB.open('dayflow-auth',1);
  request.onupgradeneeded=()=>request.result.createObjectStore('sessions');
  request.onsuccess=()=>resolve(request.result);
  request.onerror=()=>reject(request.error);
  request.onblocked=()=>reject(new Error('DayFlow session storage is blocked.'));
 }).catch(()=>null);
 async function run(mode,operation){
  const db=await database;
  if(!db)return undefined;
  return new Promise((resolve,reject)=>{
   const transaction=db.transaction('sessions',mode);
   const request=operation(transaction.objectStore('sessions'));
   transaction.oncomplete=()=>resolve(request.result??null);
   transaction.onabort=()=>reject(transaction.error);
  });
 }
 return {
  async getItem(key){
   const value=await run('readonly',store=>store.get(key));
   return value??fallback.getItem(key);
  },
  async setItem(key,value){
   const result=await run('readwrite',store=>store.put(value,key));
   if(result===undefined)fallback.setItem(key,value);
   else fallback.removeItem(key);
  },
  async removeItem(key){
   await run('readwrite',store=>store.delete(key));
   fallback.removeItem(key);
  },
 };
}
const supabaseClient=window.supabase&&supabaseSettings.url&&supabaseSettings.publishableKey
 ?createDayFlowClient():null;
function createDayFlowClient(){
 const storageKey=`dayflow:auth:${new URL(supabaseSettings.url).hostname}`;
 return window.supabase.createClient(supabaseSettings.url,supabaseSettings.publishableKey,{
  auth:{storageKey,storage:dayFlowAuthStorage(dayFlowSessionStore(localStorage),storageKey),persistSession:true,autoRefreshToken:true},
  global:{fetch(input,options){
   if(String(input).includes('/auth/v1/token?grant_type=password')){
    const timeout=AbortSignal.timeout(15000);
    const signal=options?.signal?AbortSignal.any([options.signal,timeout]):timeout;
    return fetch(input,{...options,signal});
   }
   return fetch(input,options);
  }},
 });
}
const usesAndroidAgenda=/Android/i.test(navigator.userAgent)||matchMedia('(max-width:599px) and (pointer:coarse)').matches;
document.body.classList.toggle('android',usesAndroidAgenda);
let t=new Date(),y=t.getFullYear(),m=t.getMonth(),sel=new Date(t);
let mobileAgendaStart=new Date(t);
mobileAgendaStart.setHours(0,0,0,0);
let mobileAgendaDayCount=10,mobileAgendaObserver=null;
let editingAppointmentId=null,clearInboxAfterSave=false,editorReturnFocus=null;
let ignoreTaskClickUntil=0;
let lastTouchPointerDown=0;

function setSyncStatus(message,state=''){
 const status=document.getElementById('syncStatus');
 if(status){status.textContent=message;status.dataset.state=state;}
}
function deduplicateSeededTimeSlots(){
 const deduplicatedTitles=new Set(['dr. john','swim class','take the trash in','take the trash out']);
 const occupiedSlots=new Set();
 const originalCount=tasks.length;
 tasks=tasks.filter(task=>{
  const normalizedTitle=task.title.trim().toLocaleLowerCase();
  if(isWeeklyOccurrence(task)||!deduplicatedTitles.has(normalizedTitle)||!task.date)return true;
  const slot=`${normalizedTitle}|${task.date}|${task.time??'all-day'}`;
  if(occupiedSlots.has(slot))return false;
  occupiedSlots.add(slot);
  return true;
 });
 return originalCount-tasks.length;
}
function snapshotStorageKey(){return `dayflow:snapshots:${currentUser?.id||'device'}`;}
function createTaskSnapshot(reason,snapshotTasks=tasks){
 if(!snapshotTasks.length)return;
 try{
  const snapshots=JSON.parse(localStorage.getItem(snapshotStorageKey())||'[]');
  snapshots.unshift({createdAt:new Date().toISOString(),reason,tasks:snapshotTasks});
  localStorage.setItem(snapshotStorageKey(),JSON.stringify(snapshots.slice(0,10)));
 }catch(error){console.warn('Could not create DayFlow snapshot',error);}
}
function cacheAccountTasks(){
 try{localStorage.setItem(`df6:${currentUser.id}`,JSON.stringify(tasks));}
 catch(error){console.warn('Could not cache DayFlow tasks on this device',error);}
}
function save(){
 createTaskSnapshot('change');
 deduplicateSeededTimeSlots();
 if(currentUser)cacheAccountTasks();
 else localStorage.setItem('df6',JSON.stringify(tasks));
 if(!currentUser){for(const task of tasks)if(task.listCopy)window.completeDayFlowListPaste?.(task.listCopy);return;}
 editVersion++;
 clearTimeout(syncTimer);setSyncStatus('Saving…','pending');syncTimer=setTimeout(syncTasks,250);
}
function scheduleRemoteRefresh(){
 refreshRequested=true;
 clearTimeout(refreshTimer);
 if(syncInProgress||editVersion!==savedVersion)return;
 refreshTimer=setTimeout(()=>loadRemoteTasks().catch(error=>console.error('Could not refresh DayFlow tasks',error)),350);
}
function taskToRow(task){return {id:String(task.id),user_id:currentUser.id,title:task.title,date:task.date||null,start_time:task.time==null?null:toTimeValue(task.time),end_time:task.endTime==null?null:toTimeValue(task.endTime),notes:task.notes||'',color:task.color||'#2f80ed',reminder_enabled:Boolean(task.reminderEnabled),reminder_minutes:Number(task.reminderMinutes)||45,reminder_email:task.reminderEmail!==false,reminder_push:Boolean(task.reminderPush),timezone:task.timezone||Intl.DateTimeFormat().resolvedOptions().timeZone||'UTC'};}
function rowToTask(row){
 const date=row.date?row.date.split('-').map(Number).join('-'):null;
 return {id:row.id,title:row.title,date,time:row.start_time?.slice(0,5)??null,endTime:row.end_time?.slice(0,5)??null,notes:row.notes||'',color:row.color||'#2f80ed',reminderEnabled:Boolean(row.reminder_enabled),reminderMinutes:Number(row.reminder_minutes)||45,reminderEmail:row.reminder_email!==false,reminderPush:Boolean(row.reminder_push),timezone:row.timezone||'UTC'};
}
async function syncTasks(){
 if(!supabaseClient||!currentUser)return;
 if(syncInProgress){syncAgain=true;return;}
 syncInProgress=true;
 const user=currentUser,version=editVersion;
 try{
  deduplicateSeededTimeSlots();
  const rows=tasks.map(taskToRow);
  const currentIds=new Set(rows.map(row=>row.id));
  if(rows.length){
   const {error}=await supabaseClient.from('tasks').upsert(rows,{onConflict:'user_id,id'});
   if(error)throw error;
   if(user!==currentUser)return;
   for(const id of currentIds)remoteTaskIds.add(id);
  }
  const deleted=[...remoteTaskIds].filter(id=>!currentIds.has(id));
  if(deleted.length){
   const {error}=await supabaseClient.from('tasks').delete().eq('user_id',user.id).in('id',deleted);
   if(error)throw error;
   if(user!==currentUser)return;
  }
  remoteTaskIds=currentIds;
  cacheAccountTasks();
  if(legacyTasks.length){
   localStorage.setItem('df6:legacy-backup',JSON.stringify(legacyTasks));
   legacyTasks=[];
   localStorage.removeItem('df6');
  }
  for(const task of tasks)if(task.listCopy&&rows.some(row=>row.id===String(task.id)))window.completeDayFlowListPaste?.(task.listCopy);
  savedVersion=version;
  if(editVersion===savedVersion)setSyncStatus('Synced','ok');
 }catch(error){
  console.error('DayFlow sync failed',error);
  if(user===currentUser)setSyncStatus('Sync failed','error');
 }finally{
  syncInProgress=false;
  if(syncAgain){syncAgain=false;syncTasks();}
  else if(refreshRequested&&currentUser&&editVersion===savedVersion)scheduleRemoteRefresh();
 }
}
function renderEverything(){renderInbox();drawCal();renderSelectedDay();renderMobileAgenda();if(!calendarLayoutPanel.hidden)renderCalendarLayout();if(!schedulePanel.hidden)renderSchedule();if(!rowsPanel.hidden)renderRows();if(!weekPanel.hidden)renderWeek();}
async function loadRemoteTasks(){
 if(syncInProgress||editVersion!==savedVersion){refreshRequested=true;return;}
 refreshRequested=false;
 const user=currentUser,version=editVersion,request=++refreshVersion;
 setSyncStatus('Loading…','pending');
 const data=[];
 const pageSize=1000;
 let total;
 do{
  const offset=data.length;
  const {data:page,count,error}=await supabaseClient.from('tasks')
   .select('*',offset===0?{count:'exact'}:undefined)
   .eq('user_id',user.id).order('created_at').order('id').range(offset,offset+pageSize-1);
  if(user!==currentUser||request!==refreshVersion)return;
  if(syncInProgress||version!==editVersion){scheduleRemoteRefresh();return;}
  if(error){setSyncStatus('Load failed','error');throw error;}
  if(offset===0)total=count;
  data.push(...page);
  if(!page.length)break;
 }while(data.length<total);
 remoteTaskIds=new Set((data||[]).map(row=>row.id));
 if(data?.length){
  const remoteTasks=data.map(rowToTask);
  if(legacyTasks.length){
   const merged=new Map(legacyTasks.map(task=>[String(task.id),task]));
   remoteTasks.forEach(task=>merged.set(String(task.id),task));
   tasks=[...merged.values()];
   deduplicateSeededTimeSlots();
   renderEverything();
   await syncTasks();
 }else{
   createTaskSnapshot('before remote refresh');
   tasks=remoteTasks;
   const duplicatesRemoved=deduplicateSeededTimeSlots();
   cacheAccountTasks();
   renderEverything();
   if(duplicatesRemoved)await syncTasks();else setSyncStatus('Synced','ok');
  }
 }
 else if(tasks.length)await syncTasks();
 else setSyncStatus('Synced','ok');
 runAllDayRollover();
}

function key(d){return `${d.getFullYear()}-${d.getMonth()+1}-${d.getDate()}`;}
function runAllDayRollover(now=new Date()){
 if(now.getHours()<23||(now.getHours()===23&&now.getMinutes()<45))return;
 const sourceDate=key(now);
 const rolloverKey=`dayflow:all-day-rollover:${currentUser?.id||'device'}`;
 if(localStorage.getItem(rolloverKey)===sourceDate)return;
 const tomorrow=new Date(now.getFullYear(),now.getMonth(),now.getDate()+1);
 let moved=false;
 tasks.forEach(task=>{
  if(task.date===sourceDate&&task.time==null){task.date=key(tomorrow);moved=true;}
 });
 localStorage.setItem(rolloverKey,sourceDate);
 if(moved){save();renderEverything();}
}
function daysFromToday(date){
 const today=new Date();
 const dateUtc=Date.UTC(date.getFullYear(),date.getMonth(),date.getDate());
 const todayUtc=Date.UTC(today.getFullYear(),today.getMonth(),today.getDate());
 return Math.round((dateUtc-todayUtc)/86400000);
}

function compareTaskTitles(a,b){
 return a.title.localeCompare(b.title,undefined,{sensitivity:'base',numeric:true});
}

function compareTaskStartTimes(a,b){
 return timeToMinutes(a.time)-timeToMinutes(b.time)||compareTaskTitles(a,b);
}

function compareTaskSchedule(a,b){
 if(!a.date&&!b.date)return compareTaskTitles(a,b);
 if(!a.date)return 1;
 if(!b.date)return -1;
 const [aYear,aMonth,aDay]=a.date.split('-').map(Number);
 const [bYear,bMonth,bDay]=b.date.split('-').map(Number);
 const dateDifference=Date.UTC(aYear,aMonth-1,aDay)-Date.UTC(bYear,bMonth-1,bDay);
 if(dateDifference)return dateDifference;
 const aMinutes=a.time==null?-1:timeToMinutes(a.time);
 const bMinutes=b.time==null?-1:timeToMinutes(b.time);
 return aMinutes-bMinutes||compareTaskTitles(a,b);
}

function seedWeeklyItemsOnce(weekday,title,seedKey,time=null,endTime=null){
 if(localStorage.getItem(seedKey))return;
 const start=new Date(2026,6,11,12);
 const firstDate=new Date(start);
 firstDate.setDate(start.getDate()+(weekday-start.getDay()+7)%7);
 const yearEnd=new Date(2026,11,31,12);
 for(const date=new Date(firstDate);date<=yearEnd;date.setDate(date.getDate()+7)){
  const dateValue=key(date);
  if(tasks.some(task=>task.title===title&&task.date===dateValue&&task.time===time))continue;
  tasks.push({id:String(Date.now()+Math.random()),title,date:dateValue,time,endTime,notes:'',color:'#2f80ed'});
 }
 save();
 localStorage.setItem(seedKey,'1');
}

seedWeeklyItemsOnce(1,'Take the trash out','df_seed_trash_mondays_2026_once');
seedWeeklyItemsOnce(2,'Take the trash in','df_seed_trash_tuesdays_2026_once');
seedWeeklyItemsOnce(2,'Dr. John','df_seed_dr_john_tuesdays_2026_once','10:00','11:30');
seedWeeklyItemsOnce(4,'Swim class','df_seed_swim_class_thursdays_2026_once','15:20','15:40');
if(deduplicateSeededTimeSlots())save();

function createTaskElement(task,tagName='div',draggable=false){
 const element=document.createElement(tagName);
 element.className=`task${task.date?' appointment':''}`;
 element.dataset.taskId=task.id;
 const title=document.createElement('span');
 title.textContent=task.title;
 element.append(title);
 if(task.notes?.trim()){
  const noteIndicator=document.createElement('span');
  noteIndicator.className='note-indicator';
  noteIndicator.textContent='✎';
  noteIndicator.title='Has notes';
  noteIndicator.setAttribute('aria-label','Has notes');
  title.append(noteIndicator);
 }
 if(task.date&&task.time!==null&&task.time!==undefined){
  const timeDetails=document.createElement('span');
  timeDetails.className='task-time-details';
  const time=document.createElement('span');
  time.className='task-time';
  time.textContent=formatTimeRange(task.time,task.endTime);
  timeDetails.append(time);
  const minutesUntil=document.createElement('span');
  minutesUntil.className='minutes-until';
  minutesUntil.dataset.date=task.date;
  minutesUntil.dataset.startTime=toTimeValue(task.time);
  minutesUntil.title='Minutes until start';
  minutesUntil.setAttribute('aria-label','Minutes until start');
  const remaining=minutesUntilStart(minutesUntil.dataset.startTime);
  const isToday=task.date===key(new Date());
  minutesUntil.textContent=isToday&&remaining>0?String(remaining):'';
  minutesUntil.hidden=!isToday||remaining<=0;
  timeDetails.append(minutesUntil);
  element.append(timeDetails);
 }
 element.style.setProperty('--appointment-color',task.color||(task.date?'#2f80ed':'#ccd5df'));
 element.tabIndex=0;
 element.setAttribute('role','button');
 element.onclick=()=>{
  if(Date.now()>=ignoreTaskClickUntil)openAppointmentEditor(task);
 };
 element.onkeydown=event=>{
  if(event.key==='Enter'||event.key===' '){event.preventDefault();openAppointmentEditor(task);}
 };
 if(draggable){
  element.draggable=true;
  element.ondragstart=event=>{
   if(Date.now()-lastTouchPointerDown<1000){event.preventDefault();return;}
   event.dataTransfer.effectAllowed='move';
   event.dataTransfer.setData('id',task.id);
  };
 }
 return element;
}

function renderInbox(){
 inbox.innerHTML='';
 tasks.filter(x=>!x.date).sort(compareTaskTitles).forEach(x=>{
  inbox.append(createTaskElement(x,'li',true));
 });
}

function renderAllDay(){
 allDay.innerHTML='';
 tasks.filter(x=>x.date===key(sel)&&!x.time).sort(compareTaskTitles).forEach(x=>{
   allDay.append(createTaskElement(x,'div',true));
 });
}

function renderSelectedDay(){
 const dateLabel=document.createElement('span');
 dateLabel.textContent=sel.toDateString();
 const dayOffset=document.createElement('span');
 dayOffset.className='day-title-offset';
 dayOffset.textContent=String(daysFromToday(sel));
 dayOffset.title='Days from today';
 dayTitle.replaceChildren(dateLabel,dayOffset);
 renderAllDay();
 renderTimeline();
 updateCurrentHourLabels();
}

function drawCal(){
 monthTitle.textContent=new Date(y,m).toLocaleString('default',{month:'long',year:'numeric'});
 calendar.innerHTML='';
 ['Mon','Tue','Wed','Thu','Fri','Sat','Sun'].forEach(n=>{let e=document.createElement('div');e.className='dow';e.textContent=n;calendar.append(e);});
 let first=(new Date(y,m,1).getDay()+6)%7,days=new Date(y,m+1,0).getDate();
 for(let i=0;i<first;i++)calendar.append(document.createElement('div'));
 for(let d=1;d<=days;d++){
   let c=document.createElement('div');c.className='day';
   c.dataset.date=`${y}-${m+1}-${d}`;
   if(sel.getFullYear()==y&&sel.getMonth()==m&&sel.getDate()==d)c.classList.add('selected');
   c.innerHTML="<b>"+d+"</b>";
   let k=`${y}-${m+1}-${d}`;
   if(k===key(new Date()))c.classList.add('today');
   if(tasks.some(x=>x.date===k)){let dot=document.createElement('div');dot.className='dot';c.append(dot);}
   c.onclick=()=>{sel=new Date(y,m,d);drawCal();renderSelectedDay();}
   c.ondragover=e=>e.preventDefault();
   c.ondrop=e=>{
      e.preventDefault();
      e.stopPropagation();
      let id=e.dataTransfer.getData('id');
      let task=tasks.find(a=>a.id===id);
      if(task){
        task.date=k;
        sel=new Date(y,m,d);
        finishScheduleMove();
      }
   };
   calendar.append(c);
 }
}
function addInboxTask(){
 const title=newTask.value.trim();
 if(!title)return;
 tasks.push({id:String(Date.now()+Math.random()),title,date:null,time:null});
 newTask.value='';
 save();
 renderInbox();
}
addBtn.onclick=()=>openNat();
document.getElementById('manualAddBtn').onclick=()=>{addInboxTask();newTask.focus();};
newTask.addEventListener('keydown',event=>{
 if(event.key==='Enter'){event.preventDefault();addInboxTask();}
});
const androidNav=document.getElementById('androidNav');
const androidAdd=document.getElementById('androidAdd');
const androidCal=document.getElementById('androidCal');
const androidList=document.getElementById('androidList');
const androidRows=document.createElement('button');
androidRows.id='androidRows';androidRows.type='button';androidRows.textContent='Rw';
androidRows.setAttribute('aria-pressed','false');
const androidSchedule=document.getElementById('androidSchedule');
const androidFind=document.getElementById('androidFind');
const androidAbout=document.getElementById('androidAbout');
const androidAddForm=document.getElementById('androidAddForm');
const androidNewTask=document.getElementById('androidNewTask');
const androidSearchForm=document.getElementById('androidSearchForm');
const androidSearch=document.getElementById('androidSearch');
const androidSearchCancel=document.getElementById('androidSearchCancel');
const androidPanel=document.getElementById('androidPanel');
const desktopFindBtn=document.getElementById('desktopFindBtn');
const desktopSearchDialog=document.getElementById('desktopSearchDialog');
const desktopSearch=document.getElementById('desktopSearch');
const desktopSearchResults=document.getElementById('desktopSearchResults');
const scheduleBtn=document.getElementById('scheduleBtn');
const schedulePanel=document.getElementById('schedulePanel');
const scheduleList=document.getElementById('scheduleList');
const scheduleCloseBtn=document.getElementById('scheduleCloseBtn');
const rowsPanel=document.getElementById('rowsPanel');
const rowsList=document.getElementById('rowsList');
const rowsNextItem=document.getElementById('rowsNextItem');
const rowsNextMinutes=document.getElementById('rowsNextMinutes');
document.getElementById('rowsCloseBtn').onclick=()=>setRowsOpen(false);
let androidPickerMonth=new Date(mobileAgendaStart.getFullYear(),mobileAgendaStart.getMonth(),1);
const rowsBtn=document.getElementById('rowsBtn');
const calendarLayoutPanel=document.getElementById('calendarLayoutPanel');
const calendarLayoutTitle=document.getElementById('calendarLayoutTitle');
const calendarLayout=document.getElementById('calendarLayout');
const calendarLayoutScroll=document.getElementById('calendarLayoutScroll');
const calendarLayoutWeekdays=document.getElementById('calendarLayoutWeekdays');
const calendarLayoutWeekdaysScroll=document.getElementById('calendarLayoutWeekdaysScroll');
const calendarLayoutPrev=document.getElementById('calendarLayoutPrev');
const calendarLayoutNext=document.getElementById('calendarLayoutNext');
const mainLayout=document.querySelector('.layout');
let calendarLayoutMonth=new Date(t.getFullYear(),t.getMonth(),1);

const weekPanel=document.getElementById('weekPanel');
const weekGrid=document.getElementById('weekGrid');
const weekBtn=document.getElementById('weekBtn');
const androidWeek=document.createElement('button');
androidWeek.type='button';
androidWeek.textContent='Week';
let weekStart;

function weekDate(offset){
 const date=new Date(weekStart);
 date.setDate(date.getDate()+offset);
 return date;
}

function weekTimeLabel(task){
 const clock=time=>{
  const minutes=timeToMinutes(time),hour=Math.floor(minutes/60);
  return (hour%12||12)+':'+String(minutes%60).padStart(2,'0')+(hour<12?'am':'pm');
 };
 if(task.time==null)return '';
 const start=clock(task.time);
 if(task.endTime==null)return start;
 const end=clock(task.endTime);
 return (start.slice(-2)===end.slice(-2)?start.slice(0,-2):start)+'–'+end;
}

function renderWeek(){
 const label=date=>date.toLocaleDateString(undefined,{month:'short',day:'numeric'});
 document.getElementById('weekTitle').textContent=label(weekStart)+' – '+label(weekDate(6))+', '+weekDate(6).getFullYear();
 const cell=(className,text='')=>{
  const el=document.createElement('div');
  el.className=className;el.textContent=text;
  return el;
 };
 function itemButton(task){
  const button=document.createElement('button');
  button.type='button';
  button.textContent=task.title;
  const time=weekTimeLabel(task);
  if(time){
   button.append(document.createTextNode(' '));
   const range=document.createElement('span');
   range.textContent=time;
   button.append(range);
  }
  button.onclick=()=>openAppointmentEditor(task);
  return button;
 }
 const days=Array.from({length:7},(_,i)=>{
  const date=weekDate(i),dayKey=key(date);
  return {date,dayKey,items:tasks.filter(task=>task.date===dayKey)};
 });
 // Share grid lines across days. A crowded slot can grow without covering the next event.
 const starts=days.flatMap(day=>day.items.filter(task=>task.time!=null).map(task=>timeToMinutes(task.time)));
 const firstHour=starts.length?Math.floor(Math.min(...starts)/60):0;
 const marks=new Set(starts);
 for(let h=firstHour;h<24;h++)marks.add(h*60);
 const minutes=[...marks].sort((a,b)=>a-b);
 const tracks=minutes.map((minute,i)=>'minmax('+((minutes[i+1]??1440)-minute)*1.3+'px,auto)');
 weekGrid.style.gridTemplateRows='44px auto '+tracks.join(' ');
 const hours=cell('week-hours');
 minutes.forEach((minute,i)=>{
  if(minute%60)return;
  const h=minute/60;
  const hour=cell('',(h%12||12)+(h<12?' AM':' PM'));
  hour.style.gridRow=String(i+1);
  hours.append(hour);
 });
 const cells=[cell('week-heading week-axis','Time'),cell('week-axis','All day'),hours];
 const today=key(new Date());
 for(const {date,dayKey,items} of days){
  const heading=cell('week-heading',date.toLocaleDateString(undefined,{weekday:'short',day:'numeric',month:'short'}));
  if(dayKey===today)heading.classList.add('today');
  const allDay=cell('week-allday'),column=cell('week-column');
  allDay.onclick=event=>{
   if(event.target===allDay)openAppointmentEditor(null,{date:dayKey,time:null,allDay:true});
  };
  const slots=new Map();
  for(const task of items){
   if(task.time==null){allDay.append(itemButton(task));continue;}
   const start=timeToMinutes(task.time);
   if(!slots.has(start))slots.set(start,cell('week-slot'));
   slots.get(start).append(itemButton(task));
  }
  const times=[...slots.keys()].sort((a,b)=>a-b);
  times.forEach((start,i)=>{
   const slot=slots.get(start);
   const end=times[i+1];
   slot.style.gridRow=(minutes.indexOf(start)+1)+' / '+(end==null?-1:minutes.indexOf(end)+1);
   column.append(slot);
  });
  minutes.forEach((minute,i)=>{
   if(minute%60)return;
   const line=cell('week-line');
   const next=minutes.indexOf(minute+60);
   line.style.gridRow=(i+1)+' / '+(next===-1?-1:next+1);
   line.onclick=()=>openAppointmentEditor(null,{date:dayKey,time:minute/60,allDay:false});
   column.append(line);
  });
  cells.push(heading,allDay,column);
 }
 weekGrid.replaceChildren(...cells);
}

function showWeek(date){
 weekStart=new Date(date);
 weekStart.setHours(0,0,0,0);
 weekStart.setDate(weekStart.getDate()-(weekStart.getDay()+6)%7);
 renderWeek();
 const scroll=weekGrid.parentElement;
 const column=weekGrid.querySelector('.week-column');
 scroll.scrollTop=0;
 scroll.scrollLeft=Math.max(0,((date.getDay()+6)%7+.5)*column.offsetWidth-(scroll.clientWidth-weekGrid.firstElementChild.offsetWidth)/2);
}

function toggleWeek(){
 const open=weekPanel.hidden;
 setScheduleOpen(false);
 closeAndroidPanel();showAndroidButtons();
 if(!open)return;
 weekPanel.hidden=false;mainLayout.hidden=true;
 weekBtn.setAttribute('aria-pressed','true');
 androidWeek.setAttribute('aria-pressed','true');
 showWeek(usesAndroidAgenda?mobileAgendaStart:sel);
 window.scrollTo(0,0);
}
weekBtn.onclick=androidWeek.onclick=document.getElementById('weekClose').onclick=toggleWeek;
document.getElementById('weekPrev').onclick=()=>{weekStart=weekDate(-7);renderWeek();};
document.getElementById('weekNext').onclick=()=>{weekStart=weekDate(7);renderWeek();};
document.getElementById('weekToday').onclick=()=>showWeek(new Date());

function openScheduleDate(date){
 const [year,month,day]=date.split('-').map(Number);
 sel=new Date(year,month-1,day);
 y=year;m=month-1;
 mobileAgendaStart=new Date(sel);
 mobileAgendaDayCount=10;
 setScheduleOpen(false);
 drawCal();renderSelectedDay();renderMobileAgenda();
 requestAnimationFrame(()=>usesAndroidAgenda?document.getElementById('mobileAgenda').scrollIntoView({block:'start'}):document.querySelector('.day-panel').scrollIntoView({block:'start'}));
}

function renderSchedule(){
 scheduleList.replaceChildren();
 const todayKey=key(new Date());
 const upcoming=tasks.filter(task=>task.date&&compareDateKeys(task.date,todayKey)>=0).sort(compareTaskSchedule);
 if(!upcoming.length){const empty=document.createElement('p');empty.className='schedule-empty';empty.textContent='No upcoming calendar items.';scheduleList.append(empty);return;}
 const groups=new Map();
 upcoming.forEach(task=>{if(!groups.has(task.date))groups.set(task.date,[]);groups.get(task.date).push(task);});
 groups.forEach((dayTasks,dateKey)=>{
  const [year,month,dayNumber]=dateKey.split('-').map(Number),date=new Date(year,month-1,dayNumber);
  const section=document.createElement('section');section.className='schedule-day';
  const heading=document.createElement('button');heading.type='button';heading.className='schedule-date';
  const label=document.createElement('span');label.textContent=date.toLocaleDateString(undefined,{weekday:'long',month:'long',day:'numeric',year:'numeric'});
  const offset=document.createElement('span');offset.className='schedule-date-offset';offset.textContent=dateKey===todayKey?'Today':String(daysFromToday(date));
  heading.append(label,offset);heading.onclick=()=>openScheduleDate(dateKey);
  const items=document.createElement('div');items.className='schedule-items';
  dayTasks.forEach(task=>{
   const item=document.createElement('button');item.type='button';item.className='schedule-item';item.style.setProperty('--appointment-color',task.color||'#2f80ed');
   const time=document.createElement('span');time.className='schedule-item-time';time.textContent=task.time==null?'All day':formatTimeRange(task.time,task.endTime);
   const title=document.createElement('span');title.className='schedule-item-title';title.textContent=task.title;
   item.append(time,title);item.onclick=()=>openAppointmentEditor(task);items.append(item);
  });
  section.append(heading,items);scheduleList.append(section);
 });
}

function formatRowsTime(time){
 const [hour,minute]=time.split(':').map(Number);
 return `${hour%12||12}${minute?`:${String(minute).padStart(2,'0')}`:''}`;
}

function updateRowsNextItem(now=new Date()){
 let next=null,nextStart=Infinity;
 tasks.forEach(task=>{
  if(!task.date||task.time==null)return;
  const [year,month,day]=task.date.split('-').map(Number),[hour,minute]=task.time.split(':').map(Number);
  const start=new Date(year,month-1,day,hour,minute).getTime();
  if(start>now.getTime()&&start<nextStart){next=task;nextStart=start;}
 });
 rowsNextItem.textContent=next?` - ${formatRowsTime(next.time)} ${next.title}`:'';
 rowsNextItem.title=next?`${next.date} ${formatTime(next.time)} ${next.title}`:'';
 rowsNextMinutes.textContent=next?`  ${Math.ceil((nextStart-now.getTime())/60000)}`:'';
}

function renderRows(){
 updateRowsNextItem();
 rowsList.replaceChildren();
 const monday=new Date();monday.setHours(0,0,0,0);monday.setDate(monday.getDate()-(monday.getDay()+6)%7);
 const dated=tasks.filter(task=>task.date&&compareDateKeys(task.date,key(monday))>=0).sort(compareTaskSchedule);
 const lastDate=new Date(monday);lastDate.setDate(lastDate.getDate()+6);
 if(dated.length){const [year,month,day]=dated[dated.length-1].date.split('-').map(Number);const lastItem=new Date(year,month-1,day);if(lastItem>lastDate)lastDate.setTime(lastItem.getTime());}
 const table=document.createElement('table');table.className='rows-table';table.setAttribute('aria-label','Items in date and start time order');
 const body=document.createElement('tbody');
 const groups=new Map();
 for(const date=new Date(monday);date<=lastDate;date.setDate(date.getDate()+1))groups.set(key(date),[]);
 dated.forEach(task=>{if(!groups.has(task.date))groups.set(task.date,[]);groups.get(task.date).push(task);});
 groups.forEach((dayTasks,dateKey)=>{
  const [year,month,day]=dateKey.split('-').map(Number),date=new Date(year,month-1,day);
  if(date.getDay()===1){
   const weekEnd=new Date(date);weekEnd.setDate(weekEnd.getDate()+6);
   const monthLabel=value=>`${value.toLocaleDateString('en-US',{month:'short'})}.`;
   const spacer=document.createElement('tr');spacer.className='rows-week-gap';
   const gap=document.createElement('th');gap.className='rows-month';gap.scope='row';
   gap.textContent=date.getMonth()===weekEnd.getMonth()?monthLabel(date):`${monthLabel(date)} - ${monthLabel(weekEnd)}`;
   spacer.append(gap,document.createElement('td'));body.append(spacer);
  }
  const row=document.createElement('tr');
  if(dateKey===key(new Date()))row.className='rows-today';
  const heading=document.createElement('th');heading.scope='row';heading.className='rows-date';
  heading.textContent=`${day}   ${date.toLocaleDateString('en-US',{weekday:'short'})}`;
  heading.title=date.toLocaleDateString(undefined,{year:'numeric',month:'long',day:'numeric'});
  const cell=document.createElement('td');cell.className='rows-items';
  dayTasks.sort((a,b)=>a.time==null?(b.time==null?compareTaskTitles(a,b):1):b.time==null?-1:compareTaskStartTimes(a,b));
  dayTasks.forEach((task,index)=>{
   if(index)cell.append(document.createTextNode(',  '));
   const item=document.createElement('button');item.type='button';item.className='rows-item';
   const time=task.time==null?'':`${formatRowsTime(task.time)}${task.endTime?`\u2013${formatRowsTime(task.endTime)}`:''}`;
   item.textContent=time?`${task.title} ${time}`:task.title;item.onclick=()=>openAppointmentEditor(task);cell.append(item);
  });
  row.append(heading,cell);body.append(row);
 });
 table.append(body);rowsList.append(table);
}

function setRowsOpen(open){
 if(open){setScheduleOpen(false);setCalendarLayoutOpen(false);}
 rowsPanel.hidden=!open;mainLayout.hidden=open;
 rowsBtn.setAttribute('aria-pressed',String(open));androidRows.setAttribute('aria-pressed',String(open));
 if(open){closeAndroidPanel();showAndroidButtons();renderRows();rowsPanel.scrollIntoView({block:'start'});}
 else (usesAndroidAgenda?androidAbout:rowsBtn).focus();
}

function compareDateKeys(a,b){
 const [ay,am,ad]=a.split('-').map(Number),[by,bm,bd]=b.split('-').map(Number);
 return Date.UTC(ay,am-1,ad)-Date.UTC(by,bm-1,bd);
}

function setScheduleOpen(open){
 weekPanel.hidden=true;
 weekBtn.setAttribute('aria-pressed','false');androidWeek.setAttribute('aria-pressed','false');
 rowsPanel.hidden=true;
 schedulePanel.hidden=!open;mainLayout.hidden=open;calendarLayoutPanel.hidden=true;
 scheduleBtn.setAttribute('aria-pressed',String(open));androidSchedule.setAttribute('aria-pressed',String(open));rowsBtn.setAttribute('aria-pressed','false');androidRows.setAttribute('aria-pressed','false');
 if(open){closeAndroidPanel();showAndroidButtons();renderSchedule();schedulePanel.scrollIntoView({block:'start'});}
}

scheduleBtn.onclick=()=>setScheduleOpen(schedulePanel.hidden);
androidSchedule.onclick=()=>setScheduleOpen(schedulePanel.hidden);
scheduleCloseBtn.onclick=()=>setScheduleOpen(false);

function renderCalendarLayout(){
 const year=calendarLayoutMonth.getFullYear(),month=calendarLayoutMonth.getMonth();
 const todayStart=new Date();todayStart.setHours(0,0,0,0);
 calendarLayoutTitle.textContent=calendarLayoutMonth.toLocaleDateString(undefined,{month:'long',year:'numeric'});
 calendarLayout.replaceChildren();
 calendarLayoutWeekdays.replaceChildren();
 ['Mon','Tue','Wed','Thu','Fri','Sat','Sun'].forEach(label=>{const heading=document.createElement('div');heading.className='dow';heading.textContent=label;calendarLayoutWeekdays.append(heading);});
 const first=new Date(year,month,1);
 first.setDate(first.getDate()-((first.getDay()+6)%7));
 const last=new Date(year,month+1,0);
 last.setDate(last.getDate()+(7-(last.getDay()||7)));
 for(const weekStart=new Date(first);weekStart<=last;weekStart.setDate(weekStart.getDate()+7)){
  const week=document.createElement('div');week.className='calendar-layout-week';
  for(let offset=0;offset<7;offset++){
   const date=new Date(weekStart);date.setDate(weekStart.getDate()+offset);
   const dateKey=key(date),day=document.createElement('div');day.className='calendar-layout-day';
   day.dataset.date=dateKey;
   if(date.getMonth()!==month)day.classList.add('outside-month');
   if(date<todayStart)day.classList.add('past');
   if(dateKey===key(new Date()))day.classList.add('today');
   day.title=`Add an item on ${date.toLocaleDateString()}`;
   day.onclick=()=>openAppointmentEditor(null,{date:dateKey,time:null,allDay:true});
   const number=document.createElement('b');number.className='calendar-layout-date';number.textContent=String(date.getDate());day.append(number);
   const dayOffset=document.createElement('span');dayOffset.className='calendar-layout-day-offset';dayOffset.textContent=String(daysFromToday(date));day.append(dayOffset);
   tasks.filter(task=>task.date===dateKey).sort(compareTaskSchedule).forEach(task=>{
    const item=document.createElement('button');item.type='button';item.className='calendar-layout-item';item.style.setProperty('--appointment-color',task.color||'#2f80ed');
    if(task.time!=null){const time=document.createElement('span');time.className='calendar-layout-item-time';time.textContent=formatTimeRange(task.time,task.endTime);item.append(time);}
    const itemTitle=document.createElement('span');itemTitle.className='calendar-layout-item-title';itemTitle.textContent=task.title;item.append(itemTitle);
    item.onclick=event=>{event.stopPropagation();openAppointmentEditor(task);};day.append(item);
   });
   week.append(day);
  }
  calendarLayout.append(week);
 }
}

function setCalendarLayoutOpen(open){
 if(open)setScheduleOpen(false);
 rowsPanel.hidden=true;
 calendarLayoutPanel.hidden=!open;mainLayout.hidden=open;rowsBtn.setAttribute('aria-pressed','false');androidRows.setAttribute('aria-pressed','false');
 if(open){
  closeAndroidPanel();showAndroidButtons();
  const today=new Date();calendarLayoutMonth=new Date(today.getFullYear(),today.getMonth(),1);renderCalendarLayout();
  calendarLayoutPanel.scrollIntoView({block:'start'});
  requestAnimationFrame(()=>{
   const weekday=usesAndroidAgenda?0:(today.getDay()+6)%7;
   const firstWeekDays=calendarLayout.querySelector('.calendar-layout-week')?.children;
   const columnWidth=firstWeekDays?.length>1?firstWeekDays[1].offsetLeft-firstWeekDays[0].offsetLeft:150;
   const todayCell=calendarLayout.querySelector('.calendar-layout-day.today');
   todayCell?.scrollIntoView({block:'start',inline:'nearest'});
   calendarLayoutScroll.scrollLeft=columnWidth*weekday;
  });
 }
}

calendarLayoutScroll.addEventListener('scroll',()=>{calendarLayoutWeekdaysScroll.scrollLeft=calendarLayoutScroll.scrollLeft;},{passive:true});

rowsBtn.onclick=()=>setRowsOpen(rowsPanel.hidden);
androidRows.onclick=()=>setRowsOpen(rowsPanel.hidden);
function openLog(){window.location.assign('https://esemmelman.github.io/log/');}
androidList.onclick=()=>{closeAndroidPanel();window.openDayFlowPage(androidList);};
const listBtn=document.getElementById('listBtn');
listBtn.onclick=()=>window.openDayFlowPage(listBtn);
function renderCalendarLayoutFromFirst(){
 renderCalendarLayout();
 requestAnimationFrame(()=>{
  const firstWeekDays=calendarLayout.querySelector('.calendar-layout-week')?.children;
  const columnWidth=firstWeekDays?.length>1?firstWeekDays[1].offsetLeft-firstWeekDays[0].offsetLeft:150;
  const firstWeekday=usesAndroidAgenda?0:(new Date(calendarLayoutMonth.getFullYear(),calendarLayoutMonth.getMonth(),1).getDay()+6)%7;
  calendarLayoutScroll.scrollLeft=columnWidth*firstWeekday;
  calendarLayoutWeekdaysScroll.scrollLeft=calendarLayoutScroll.scrollLeft;
  calendarLayoutPanel.scrollIntoView({block:'start'});
 });
}
calendarLayoutPrev.onclick=()=>{calendarLayoutMonth.setMonth(calendarLayoutMonth.getMonth()-1);renderCalendarLayoutFromFirst();};
calendarLayoutNext.onclick=()=>{calendarLayoutMonth.setMonth(calendarLayoutMonth.getMonth()+1);renderCalendarLayoutFromFirst();};

function closeAndroidPanel(){
 androidPanel.hidden=true;
 androidPanel.classList.remove('android-search-results-panel');
 androidPanel.replaceChildren();
}

function showAndroidButtons(){
 document.body.classList.remove('android-searching');
 androidAddForm.hidden=true;
 androidSearchForm.hidden=true;
 androidNav.hidden=false;
}

androidAdd.onclick=()=>{closeAndroidPanel();openNat();};
function openAndroidManualAdd(){
 closeAndroidPanel();
 androidNav.hidden=true;
 androidSearchForm.hidden=true;
 androidAddForm.hidden=false;
 androidNewTask.focus();
}
androidAddForm.addEventListener('submit',event=>{
 event.preventDefault();
 if(!androidNewTask.value.trim())return;
 newTask.value=androidNewTask.value;
 addInboxTask();
 androidNewTask.value='';
 androidNewTask.blur();
 showAndroidButtons();
});
document.getElementById('androidAddCancel').onclick=()=>{showAndroidButtons();androidAbout.focus();};

function searchResultDetail(task){
 if(!task.date)return 'Inbox';
 const [year,month,date]=task.date.split('-').map(Number);
 const day=new Date(year,month-1,date).toLocaleDateString(undefined,{weekday:'short',month:'short',day:'numeric',year:'numeric'});
 return task.time!=null?`${day} · ${formatTimeRange(task.time,task.endTime)}`:`${day} · All Day`;
}

function renderSearchResults(searchInput,container,onSelect){
 container.replaceChildren();
 const query=searchInput.value.trim().toLocaleLowerCase();
 if(!query){
  const message=document.createElement('p');
  message.className='search-message';
  message.textContent='Type to search all tasks.';
  container.append(message);
  return;
 }
 const matches=tasks.filter(task=>`${task.title} ${task.notes||''}`.toLocaleLowerCase().includes(query)).sort(compareTaskSchedule);
 if(!matches.length){
  const message=document.createElement('p');
  message.className='search-message';
  message.textContent='No matching tasks.';
  container.append(message);
  return;
 }
 const results=document.createElement('div');
 results.className='search-results';
 matches.forEach(task=>{
  const result=document.createElement('button');
  result.type='button';
  result.className='search-result';
  const heading=document.createElement('span');
  heading.className='search-result-heading';
  const title=document.createElement('strong');
  title.textContent=task.title;
  heading.append(title);
  if(task.date){
   const [year,month,date]=task.date.split('-').map(Number);
   const dayOffset=document.createElement('span');
   dayOffset.className='search-result-offset';
   dayOffset.textContent=String(daysFromToday(new Date(year,month-1,date)));
   dayOffset.title='Days from today';
   heading.append(dayOffset);
  }
  const detail=document.createElement('small');
  detail.textContent=searchResultDetail(task);
  result.append(heading,detail);
  result.onclick=()=>onSelect(task);
  results.append(result);
 });
 container.append(results);
}

function updateAndroidSearchToolbarHeight(){
 const height=document.querySelector('.toolbar').getBoundingClientRect().height;
 document.body.style.setProperty('--android-search-toolbar-height',`${height}px`);
}

// Keep results below the actual toolbar, including font and orientation changes.
const androidSearchToolbarObserver=new ResizeObserver(()=>{
 if(document.body.classList.contains('android-searching'))updateAndroidSearchToolbarHeight();
});
androidSearchToolbarObserver.observe(document.querySelector('.toolbar'));

function renderAndroidSearchResults(){
 androidPanel.hidden=false;
 androidPanel.classList.add('android-search-results-panel');
 renderSearchResults(androidSearch,androidPanel,task=>{
  if(task.date){
   const [year,month,date]=task.date.split('-').map(Number);
   mobileAgendaStart=new Date(year,month-1,date);
   mobileAgendaDayCount=10;
   renderMobileAgenda();
  }
  androidSearch.value='';
  closeAndroidPanel();
  showAndroidButtons();
  openAppointmentEditor(task);
 });
}

androidFind.onclick=()=>{
 closeAndroidPanel();
 document.body.classList.add('android-searching');
 androidNav.hidden=true;
 androidSearchForm.hidden=false;
 updateAndroidSearchToolbarHeight();
 androidSearch.value='';
 renderAndroidSearchResults();
 androidSearch.focus({preventScroll:true});
};
androidSearch.addEventListener('input',renderAndroidSearchResults);
androidSearchForm.addEventListener('submit',event=>{
 event.preventDefault();
 renderAndroidSearchResults();
});
androidSearchCancel.onclick=()=>{
 androidSearch.value='';
 androidSearch.blur();
 closeAndroidPanel();
 showAndroidButtons();
};

function closeDesktopSearch(){
 desktopSearchDialog.hidden=true;
 desktopSearch.value='';
 desktopSearchResults.replaceChildren();
 desktopFindBtn.focus();
}
function renderDesktopSearchResults(){
 renderSearchResults(desktopSearch,desktopSearchResults,task=>{
  closeDesktopSearch();
  openAppointmentEditor(task);
 });
}
desktopFindBtn.onclick=()=>{
 desktopSearchDialog.hidden=false;
 renderDesktopSearchResults();
 desktopSearch.focus();
};
desktopSearch.addEventListener('input',renderDesktopSearchResults);
desktopSearchDialog.querySelectorAll('[data-search-cancel]').forEach(element=>element.onclick=closeDesktopSearch);
document.addEventListener('keydown',event=>{
 if(event.key==='Escape'&&!desktopSearchDialog.hidden){event.preventDefault();closeDesktopSearch();}
});

function renderAndroidCalendar(){
 androidPanel.hidden=false;
 androidPanel.replaceChildren();
 const header=document.createElement('div');
 header.className='android-calendar-header';
 const previous=document.createElement('button');
 previous.type='button';
 previous.textContent='<';
 const title=document.createElement('h2');
 title.textContent=androidPickerMonth.toLocaleDateString(undefined,{month:'long',year:'numeric'});
 const next=document.createElement('button');
 next.type='button';
 next.textContent='>';
 previous.onclick=()=>{androidPickerMonth.setMonth(androidPickerMonth.getMonth()-1);renderAndroidCalendar();};
 next.onclick=()=>{androidPickerMonth.setMonth(androidPickerMonth.getMonth()+1);renderAndroidCalendar();};
 header.append(previous,title,next);
 const grid=document.createElement('div');
 grid.className='android-calendar-grid';
 ['Mon','Tue','Wed','Thu','Fri','Sat','Sun'].forEach(label=>{
  const weekday=document.createElement('b');
  weekday.textContent=label;
  grid.append(weekday);
 });
 const year=androidPickerMonth.getFullYear();
 const month=androidPickerMonth.getMonth();
 const firstWeekday=(new Date(year,month,1).getDay()+6)%7;
 for(let blank=0;blank<firstWeekday;blank++)grid.append(document.createElement('span'));
 const days=new Date(year,month+1,0).getDate();
 for(let date=1;date<=days;date++){
  const button=document.createElement('button');
  button.type='button';
  button.textContent=String(date);
  const dateValue=`${year}-${month+1}-${date}`;
  if(dateValue===key(new Date()))button.classList.add('today');
  if(tasks.some(task=>task.date===dateValue)){
   button.classList.add('has-items');
   button.setAttribute('aria-label',`${date}, has scheduled items`);
  }
  button.onclick=()=>{
   mobileAgendaStart=new Date(year,month,date);
   mobileAgendaDayCount=10;
   closeAndroidPanel();
   renderMobileAgenda();
   document.getElementById('mobileAgenda').scrollIntoView({block:'start'});
  };
 grid.append(button);
 }
 enableHorizontalMonthSwipe(grid);
 androidPanel.append(header,grid);
}

function enableHorizontalMonthSwipe(element){
 let swipe=null;
 element.onpointerdown=event=>{
  if(!event.isPrimary)return;
  swipe={id:event.pointerId,x:event.clientX,y:event.clientY};
  try{element.setPointerCapture(event.pointerId);}catch{}
 };
 element.onpointerup=event=>{
  if(!swipe||event.pointerId!==swipe.id)return;
  const deltaX=event.clientX-swipe.x,deltaY=event.clientY-swipe.y;
  swipe=null;
  if(Math.abs(deltaX)<50||Math.abs(deltaX)<=Math.abs(deltaY)*1.25)return;
  event.preventDefault();
  androidPickerMonth.setMonth(androidPickerMonth.getMonth()+(deltaX>0?-1:1));
  renderAndroidCalendar();
 };
 element.onpointercancel=()=>{swipe=null;};
}

androidCal.onclick=()=>{
 if(!weekPanel.hidden){toggleWeek();return;}
 if(!rowsPanel.hidden){setRowsOpen(false);renderMobileAgenda();return;}
 if(!schedulePanel.hidden){
  setScheduleOpen(false);
  renderMobileAgenda();
  requestAnimationFrame(()=>document.getElementById('mobileAgenda').scrollIntoView({block:'start'}));
  return;
 }
 if(!calendarLayoutPanel.hidden){
  setCalendarLayoutOpen(false);
  closeAndroidPanel();
  renderMobileAgenda();
  requestAnimationFrame(()=>document.getElementById('mobileAgenda').scrollIntoView({block:'start'}));
  return;
 }
 if(!androidPanel.hidden&&androidPanel.querySelector('.android-calendar-grid')){
  closeAndroidPanel();
  return;
 }
 moveToToday();
 androidPickerMonth=new Date(mobileAgendaStart.getFullYear(),mobileAgendaStart.getMonth(),1);
 renderAndroidCalendar();
 requestAnimationFrame(()=>androidPanel.scrollIntoView({block:'start'}));
};

androidAbout.onclick=()=>{
 if(!androidPanel.hidden&&androidPanel.querySelector('.android-more')){closeAndroidPanel();return;}
 androidPanel.hidden=false;
 const more=document.createElement('div');more.className='android-more';
 const account=document.createElement('button');account.type='button';account.textContent='Account';account.onclick=()=>{closeAndroidPanel();openAuthDialog();};
 const add=document.createElement('button');add.type='button';add.textContent='Add';add.onclick=openAndroidManualAdd;
 const about=document.createElement('div');
 about.className='android-about';
 about.textContent=`DayFlow ${DAYFLOW_VERSION}`;
 const log=document.createElement('button');log.type='button';log.textContent='Log';log.onclick=openLog;
 const weather=document.createElement('button');
 weather.type='button';weather.textContent='Wthr';weather.setAttribute('aria-haspopup','dialog');
 weather.onclick=()=>document.getElementById('weatherBtn').click();
 more.append(account,add,log,androidRows,androidWeek,weather,about);androidPanel.replaceChildren(more);
 requestAnimationFrame(()=>androidPanel.scrollIntoView({block:'start'}));
};
prev.onclick=()=>{m--;if(m<0){m=11;y--;}drawCal();}
next.onclick=()=>{m++;if(m>11){m=0;y++;}drawCal();}
function moveToToday(){
 t=new Date();
 y=t.getFullYear();
 m=t.getMonth();
 sel=new Date(t);
 mobileAgendaStart=new Date(t);
 mobileAgendaStart.setHours(0,0,0,0);
 mobileAgendaDayCount=10;
 calendarLayoutMonth=new Date(t.getFullYear(),t.getMonth(),1);
 drawCal();
 renderSelectedDay();
 renderMobileAgenda();
 if(!calendarLayoutPanel.hidden)renderCalendarLayout();
}

todayBtn.onclick=()=>{moveToToday();if(!weekPanel.hidden)showWeek(sel);};
for(let h=6;h<=22;h++){
 let r=document.createElement('div');
 r.className='hour';
 let time=document.createElement('div');
 time.className='time';
 time.textContent=formatTime(h);
 let slot=document.createElement('div');
 slot.className='slot';
 slot.dataset.hour=String(h);
 enableSlotPaste(slot);
 let addButton=addSlotButton(slot);
 r.append(time,addButton,slot);
 timeline.append(r);
}
renderInbox();
drawCal();
renderSelectedDay();
renderMobileAgenda();
// v0.7 foundation: timeline drag/drop to be implemented from this codebase.


// v0.7 milestone: timeline drop targets
document.querySelectorAll('.slot').forEach(slot=>{
  slot.addEventListener('dragover',e=>e.preventDefault());
  slot.addEventListener('drop',e=>{
    e.preventDefault();
    const id=e.dataTransfer.getData('id');
    const task=tasks.find(t=>t.id===id);
    if(task){
      moveTaskToTime(task,key(sel),Number(slot.dataset.hour));
      finishScheduleMove();
    }
  });
});

const allDayDropZone=allDay.closest('.allday');
allDayDropZone.addEventListener('dragover',event=>event.preventDefault());
allDayDropZone.addEventListener('drop',event=>{
 event.preventDefault();
 const task=tasks.find(item=>item.id===event.dataTransfer.getData('id'));
 if(!task)return;
 task.date=key(sel);
 task.time=null;
 task.endTime=null;
 finishScheduleMove();
});

function renderMobileAgenda(){
 const agenda=document.getElementById('mobileAgenda');
 if(!agenda)return;
 mobileAgendaObserver?.disconnect();
 agenda.replaceChildren();
 const start=new Date(mobileAgendaStart);
 const yearEnd=new Date(start.getFullYear(),11,31);
 const startUtc=Date.UTC(start.getFullYear(),start.getMonth(),start.getDate());
 const endUtc=Date.UTC(yearEnd.getFullYear(),yearEnd.getMonth(),yearEnd.getDate());
 const daysRemaining=Math.floor((endUtc-startUtc)/86400000)+1;
 const daysToRender=Math.max(0,Math.min(mobileAgendaDayCount,daysRemaining));
 for(let offset=0;offset<daysToRender;offset++){
  const date=new Date(start);
  date.setDate(start.getDate()+offset);
  const dateKey=key(date);
  const day=document.createElement('section');
  day.className='agenda-day';
  day.dataset.date=dateKey;

  const heading=document.createElement('h2');
  heading.className='agenda-day-title';
  const dateLabel=date.toLocaleDateString(undefined,{weekday:'long',month:'short',day:'numeric'});
  const headingDate=document.createElement('span');
  headingDate.textContent=dateLabel;
  const headingOffset=document.createElement('span');
  headingOffset.className='agenda-day-offset';
  headingOffset.textContent=String(daysFromToday(date));
  heading.append(headingDate,headingOffset);
  day.append(heading);

  const allDayZone=document.createElement('div');
  allDayZone.className='allday';
  allDayZone.dataset.date=dateKey;
  const allDayHeader=document.createElement('div');
  allDayHeader.className='allday-header';
  const allDayLabel=document.createElement('b');
  allDayLabel.textContent='All Day';
  const allDayAdd=document.createElement('button');
  allDayAdd.type='button';
  allDayAdd.textContent='+';
  allDayAdd.setAttribute('aria-label',`Add all-day appointment on ${dateLabel}`);
  allDayAdd.onclick=()=>openAppointmentEditor(null,{date:dateKey,time:null,allDay:true});
  allDayHeader.append(allDayLabel,allDayAdd);
  allDayZone.append(allDayHeader);
  tasks.filter(task=>task.date===dateKey&&task.time==null).sort(compareTaskTitles).forEach(task=>{
   allDayZone.append(createTaskElement(task,'div',true));
  });
  allDayZone.addEventListener('dragover',event=>event.preventDefault());
  allDayZone.addEventListener('drop',event=>{
   event.preventDefault();
   const task=tasks.find(item=>item.id===event.dataTransfer.getData('id'));
   if(!task)return;
   task.date=dateKey;
   task.time=null;
   task.endTime=null;
   finishScheduleMove();
  });
  day.append(allDayZone);

  const timeline=document.createElement('div');
  for(let hour=6;hour<=22;hour++){
   const row=document.createElement('div');
   row.className='hour';
   row.dataset.date=dateKey;
   const time=document.createElement('div');
   time.className='time';
   time.textContent=formatTime(hour);
   const add=document.createElement('button');
   add.type='button';
   add.className='add-slot';
   add.textContent='+';
   add.setAttribute('aria-label',`Add appointment at ${time.textContent} on ${dateLabel}`);
   add.onclick=()=>openAppointmentEditor(null,{date:dateKey,time:hour,allDay:false});
   const slot=document.createElement('div');
   slot.className='slot';
   slot.dataset.date=dateKey;
   slot.dataset.hour=String(hour);
   enableSlotPaste(slot);
   const appointments=tasks.filter(task=>task.date===dateKey&&task.time!=null&&taskOccupiesHour(task,hour)).sort(compareTaskStartTimes);
   if(appointments.length){
    const items=document.createElement('div');
    items.className='appointments';
    appointments.forEach(task=>items.append(createTaskElement(task,'div',true)));
    slot.append(items);
   }
   slot.addEventListener('dragover',event=>event.preventDefault());
   slot.addEventListener('drop',event=>{
    event.preventDefault();
    const task=tasks.find(item=>item.id===event.dataTransfer.getData('id'));
    if(!task)return;
    moveTaskToTime(task,dateKey,hour);
    finishScheduleMove();
   });
   row.append(time,add,slot);
   timeline.append(row);
  }
  day.append(timeline);
  agenda.append(day);
 }
 updateCurrentHourLabels();
 if(daysToRender<daysRemaining){
  const sentinel=document.createElement('div');
  sentinel.className='agenda-load-more';
  sentinel.textContent='Loading more days…';
  agenda.append(sentinel);
  mobileAgendaObserver=new IntersectionObserver(entries=>{
   if(!entries.some(entry=>entry.isIntersecting))return;
   mobileAgendaObserver.disconnect();
   mobileAgendaDayCount=Math.min(daysRemaining,mobileAgendaDayCount+10);
   renderMobileAgenda();
  },{rootMargin:'600px 0px'});
  mobileAgendaObserver.observe(sentinel);
 }
}

function timeToMinutes(time){
 const [hour,minute]=toTimeValue(time).split(':').map(Number);
 return hour*60+minute;
}

function taskOccupiesHour(task,hour){
 const start=timeToMinutes(task.time);
 const end=task.endTime?timeToMinutes(task.endTime):start+60;
 if(end<=start)return hour===Math.floor(start/60);
 const slotStart=hour*60;
 return slotStart<end&&slotStart+60>start;
}

function minutesToTime(minutes){
 const bounded=Math.max(0,Math.min(1439,minutes));
 return `${String(Math.floor(bounded/60)).padStart(2,'0')}:${String(bounded%60).padStart(2,'0')}`;
}

function moveTaskToTime(task,date,hour){
 const duration=task.time!=null&&task.endTime
  ?Math.max(1,timeToMinutes(task.endTime)-timeToMinutes(task.time))
  :60;
 const start=hour*60;
 task.date=date;
 task.time=minutesToTime(start);
 task.endTime=minutesToTime(start+duration);
}

function finishScheduleMove(){
 save();
 renderInbox();
 drawCal();
 renderSelectedDay();
 renderMobileAgenda();
}

let touchDrag=null,swipeDelete=null;

async function finishSwipeDelete(event,cancelled=false){
 if(!swipeDelete||event.pointerId!==swipeDelete.pointerId)return;
 const swipe=swipeDelete;
 swipeDelete=null;
 if(swipe.scrolling){ignoreTaskClickUntil=Date.now()+500;return;}
 if(!swipe.active)return;
 ignoreTaskClickUntil=Date.now()+500;
 swipe.element.style.transition='transform .18s ease, opacity .18s ease';
 const shouldDelete=!cancelled&&swipe.element.getBoundingClientRect().left<=1;
 swipe.element.style.transform='';
 swipe.element.style.opacity='';
 setTimeout(()=>{swipe.element.style.transition='';},180);
 if(shouldDelete&&await confirmTaskDeletion(swipe.taskId))refreshAppointments();
}

function positionTouchGhost(event){
 if(!touchDrag?.ghost)return;
 touchDrag.currentX=event.clientX;
 touchDrag.currentY=event.clientY;
 touchDrag.ghost.style.left=`${event.clientX}px`;
 touchDrag.ghost.style.top=`${event.clientY}px`;
 updateTouchDropTarget();
}

function updateTouchDropTarget(){
 if(!touchDrag?.active)return;
 const target=document.elementFromPoint(touchDrag.currentX,touchDrag.currentY);
 const dropTarget=target?.closest('.hour,.allday,.day')||null;
 if(dropTarget===touchDrag.dropTarget)return;
 touchDrag.dropTarget?.classList.remove('touch-drop-target');
 touchDrag.dropTarget=dropTarget;
 touchDrag.dropTarget?.classList.add('touch-drop-target');
}

function runTouchAutoScroll(){
 if(!touchDrag?.active)return;
 let scrollAmount=0;
 if(touchDrag.currentY<72)scrollAmount=-12;
 else if(touchDrag.currentY>window.innerHeight-72)scrollAmount=12;
 if(scrollAmount){
  window.scrollBy(0,scrollAmount);
  updateTouchDropTarget();
 }
 touchDrag.scrollFrame=requestAnimationFrame(runTouchAutoScroll);
}

function endTouchDrag(event,shouldDrop){
 if(!touchDrag||event.pointerId!==touchDrag.pointerId)return;
 clearTimeout(touchDrag.timer);
 const drag=touchDrag;
 touchDrag=null;
 if(drag.active){
  cancelAnimationFrame(drag.scrollFrame);
  drag.dropTarget?.classList.remove('touch-drop-target');
  ignoreTaskClickUntil=Date.now()+500;
  drag.ghost.remove();
  document.body.classList.remove('touch-dragging');
  if(shouldDrop){
   const x=event.clientX??drag.currentX;
   const y=event.clientY??drag.currentY;
   const target=document.elementFromPoint(x,y);
   const task=tasks.find(item=>item.id===drag.taskId);
   if(task&&target){
    const hour=target.closest('.hour');
    const slot=target.closest('.slot')||hour?.querySelector('.slot');
    const allDayZone=target.closest('.allday');
    const day=target.closest('.day');
    if(slot){
     moveTaskToTime(task,slot.dataset.date||key(sel),Number(slot.dataset.hour));
     finishScheduleMove();
    }else if(allDayZone){
     task.date=allDayZone.dataset.date||key(sel);
     task.time=null;
     task.endTime=null;
     finishScheduleMove();
    }else if(day?.dataset.date){
     task.date=day.dataset.date;
     const [year,month,date]=day.dataset.date.split('-').map(Number);
     sel=new Date(year,month-1,date);
     finishScheduleMove();
    }
   }
  }
 }
}

document.addEventListener('pointerdown',event=>{
 if(event.pointerType==='mouse'||event.button!==0)return;
 lastTouchPointerDown=Date.now();
 const taskElement=event.target.closest('.task[draggable="true"]');
 if(!taskElement)return;
 const startX=event.clientX,startY=event.clientY;
 touchDrag={pointerId:event.pointerId,taskId:null,startX,startY,currentX:startX,currentY:startY,active:false,ghost:null,dropTarget:null,scrollFrame:null,timer:null};
 const taskId=taskElement.closest('[data-task-id]')?.dataset.taskId;
 touchDrag.taskId=taskId;
 swipeDelete={pointerId:event.pointerId,taskId,startX,startY,lastY:startY,currentX:startX,active:false,scrolling:false,element:taskElement};
 try{taskElement.setPointerCapture(event.pointerId);}catch{}
 touchDrag.timer=setTimeout(()=>{
 if(!touchDrag||touchDrag.pointerId!==event.pointerId)return;
  touchDrag.active=true;
  touchDrag.ghost=taskElement.cloneNode(true);
  touchDrag.ghost.classList.add('touch-drag-ghost');
  document.body.append(touchDrag.ghost);
  document.body.classList.add('touch-dragging');
  positionTouchGhost(event);
  touchDrag.scrollFrame=requestAnimationFrame(runTouchAutoScroll);
 },350);
});

document.addEventListener('pointermove',event=>{
 if(swipeDelete&&event.pointerId===swipeDelete.pointerId){
  const deltaX=event.clientX-swipeDelete.startX;
  const deltaY=event.clientY-swipeDelete.startY;
  if(swipeDelete.scrolling||(!swipeDelete.active&&!touchDrag?.active&&Math.abs(deltaY)>8&&Math.abs(deltaY)>Math.abs(deltaX)*1.2)){
   swipeDelete.scrolling=true;
   if(touchDrag){clearTimeout(touchDrag.timer);touchDrag=null;}
   event.preventDefault();
   window.scrollBy(0,swipeDelete.lastY-event.clientY);
   swipeDelete.lastY=event.clientY;
   return;
  }
  if(swipeDelete.active||(deltaX<-8&&Math.abs(deltaX)>Math.abs(deltaY)*1.2)){
   swipeDelete.active=true;
   swipeDelete.currentX=event.clientX;
   if(touchDrag){
    clearTimeout(touchDrag.timer);
    if(touchDrag.active){
     cancelAnimationFrame(touchDrag.scrollFrame);
     touchDrag.dropTarget?.classList.remove('touch-drop-target');
     touchDrag.ghost?.remove();
     document.body.classList.remove('touch-dragging');
    }
    touchDrag=null;
   }
   event.preventDefault();
   swipeDelete.element.style.transform=`translateX(${Math.min(0,deltaX)}px)`;
   swipeDelete.element.style.opacity=String(Math.max(.25,1-Math.max(0,-deltaX)/window.innerWidth));
   return;
  }
 }
 if(!touchDrag||event.pointerId!==touchDrag.pointerId)return;
 if(!touchDrag.active){
  if(Math.hypot(event.clientX-touchDrag.startX,event.clientY-touchDrag.startY)>18){
   clearTimeout(touchDrag.timer);
   touchDrag=null;
  }
  return;
 }
 event.preventDefault();
 touchDrag.currentX=event.clientX;
 touchDrag.currentY=event.clientY;
 positionTouchGhost(event);
},{passive:false});

document.addEventListener('pointerup',event=>{
 endTouchDrag(event,true);
 finishSwipeDelete(event);
});
document.addEventListener('pointercancel',event=>{
 endTouchDrag(event,false);
 finishSwipeDelete(event,true);
});
document.addEventListener('contextmenu',event=>{
 if(touchDrag?.active&&event.target.closest('.task'))event.preventDefault();
});

function renderTimeline(){
 document.querySelectorAll('.slot').forEach(slot=>slot.replaceChildren());
 tasks.filter(x=>x.date===key(sel)&&x.time!=null).sort(compareTaskStartTimes).forEach(task=>{
  for(let hour=6;hour<=22;hour++){
   if(!taskOccupiesHour(task,hour))continue;
   const slot=document.querySelector(`.day-panel .slot[data-hour="${hour}"]`);
   if(slot){
      let items = slot.querySelector(".appointments");

if (!items) {
    items = document.createElement("div");
    items.className = "appointments";
    slot.appendChild(items);
}

items.appendChild(createTaskElement(task,'div',true));
   }
  }
 });
}

// v0.7-m2 milestone

function addScheduled(time){
 openAppointmentEditor(null,{date:key(sel),time,allDay:time===null});
}

function enableSlotPaste(slot){
 slot.tabIndex=0;
 slot.setAttribute('aria-label','Time slot. Long press to paste a copied item.');
 const addText=value=>{
  const text=value.trim();
  if(!text)return false;
  const [title,...notes]=text.split(/\r?\n/);
  tasks.push({id:crypto.randomUUID(),title:title.trim(),notes:notes.join('\n'),listCopy:window.getDayFlowListCopy?.(text),
   date:slot.dataset.date||key(sel),time:toTimeValue(Number(slot.dataset.hour)),endTime:toTimeValue(Number(slot.dataset.hour)+0.5),color:'#2f80ed'});
  save();
  renderEverything();
  return true;
 };
 let timer=null,startX=0,startY=0,menu=null;
 const cancelHold=()=>{clearTimeout(timer);timer=null;};
 const showPaste=()=>{
  cancelHold();
  if(menu)return;
  menu=document.createElement('dialog');
  menu.className='slot-paste-menu';
  const label=document.createElement('p');
  label.textContent=`Add copied item at ${formatTime(Number(slot.dataset.hour))} on ${slot.dataset.date||key(sel)}`;
  const paste=document.createElement('button');
  paste.type='button';paste.textContent='Paste copied item';
  const fallback=document.createElement('textarea');
  fallback.hidden=true;fallback.placeholder='Long press here and choose Paste';
  fallback.setAttribute('aria-label','Paste copied item here');
  const status=document.createElement('p');status.setAttribute('role','status');
  const cancel=document.createElement('button');cancel.type='button';cancel.textContent='Cancel';
  const finish=text=>{if(addText(text))menu.close();else status.textContent='The clipboard is empty.';};
  paste.onclick=async()=>{
   try{finish(await navigator.clipboard.readText());}
   catch{status.textContent='Long press the field below and choose Paste.';fallback.hidden=false;fallback.focus();}
  };
  fallback.addEventListener('paste',event=>{
   const text=event.clipboardData?.getData('text/plain');
   if(text){event.preventDefault();finish(text);}
  });
  cancel.onclick=()=>menu.close();
  menu.addEventListener('close',()=>{menu.remove();menu=null;});
  menu.append(label,paste,cancel,status,fallback);
  document.body.append(menu);menu.showModal();
 };
 slot.addEventListener('pointerdown',event=>{
  if(event.target.closest('.task')||event.button!==0)return;
  cancelHold();startX=event.clientX;startY=event.clientY;
  timer=setTimeout(showPaste,550);
 });
 slot.addEventListener('pointermove',event=>{
  if(Math.hypot(event.clientX-startX,event.clientY-startY)>10)cancelHold();
 });
 for(const name of ['pointerup','pointercancel','pointerleave'])slot.addEventListener(name,cancelHold);
 slot.addEventListener('contextmenu',event=>{
  if(event.target.closest('.task'))return;
  event.preventDefault();showPaste();
 });
 slot.addEventListener('click',event=>{
  if(!event.target.closest('.task'))slot.focus();
 });
 slot.addEventListener('paste',event=>{
  if(event.target!==slot)return;
  const text=event.clipboardData?.getData('text/plain');
  if(!text?.trim())return;
  event.preventDefault();addText(text);
 });
}

function addSlotButton(slot){
 const btn=document.createElement('button');
 btn.type='button';
 btn.className='add-slot';
 btn.textContent='+';
 btn.onclick=()=>{
  const clickedHour=Number(slot.dataset.hour);
  addScheduled(clickedHour);
 };
 return btn;
}

const allDayButton=document.getElementById('addAllDay');
if(allDayButton)allDayButton.onclick=()=>addScheduled(null);

const appointmentEditor=document.getElementById('appointmentEditor');
const appointmentForm=document.getElementById('appointmentForm');
const editorTaskTitle=document.getElementById('editorTaskTitle');
const editorDate=document.getElementById('editorDate');
const editorWeeklyOption=document.getElementById('editorWeeklyOption');
const editorWeekly=document.getElementById('editorWeekly');
const editorWeeklyLabel=document.getElementById('editorWeeklyLabel');
const editorRepeatThroughField=document.getElementById('editorRepeatThroughField');
const editorRepeatThrough=document.getElementById('editorRepeatThrough');
const editorAllDay=document.getElementById('editorAllDay');
const editorStartTime=document.getElementById('editorStartTime');
const editorEndTime=document.getElementById('editorEndTime');
const editorReminderEnabled=document.getElementById('editorReminderEnabled');
const editorReminderMinutes=document.getElementById('editorReminderMinutes');
const editorReminderEmail=document.getElementById('editorReminderEmail');
const editorNotes=document.getElementById('editorNotes');
const editorNoteLinks=document.getElementById('editorNoteLinks');
const editorNoteLinkList=document.getElementById('editorNoteLinkList');
const editorColor=document.getElementById('editorColor');
const editorDelete=document.getElementById('editorDelete');
const editorError=document.getElementById('editorError');

function noteUrls(text){
 const pattern=/(?:https?:\/\/|www\.)[^\s<>"']+|\b(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}(?:\/[^\s<>"']*)?/gi;
 const links=[];
 for(const match of text.matchAll(pattern)){
  if(match.index>0&&text[match.index-1]==='@')continue;
  const label=match[0].replace(/[.,!?;:\]\}]+$/,'').replace(/\)$/,value=>labelHasUnmatchedParen(match[0])?'':value);
  if(!label||links.some(link=>link.label===label))continue;
  links.push({label,href:/^https?:\/\//i.test(label)?label:`https://${label}`});
 }
 return links;
}

function labelHasUnmatchedParen(value){return (value.match(/\)/g)||[]).length>(value.match(/\(/g)||[]).length;}

function renderNoteLinks(){
 const links=noteUrls(editorNotes.value);
 editorNoteLinkList.replaceChildren(...links.map(link=>{
  const anchor=document.createElement('a');
  anchor.href=link.href;anchor.textContent=link.label;anchor.target='_blank';anchor.rel='noopener noreferrer';
  return anchor;
 }));
 editorNoteLinks.hidden=!links.length;
}

editorNotes.addEventListener('input',renderNoteLinks);

function toDateInput(dateValue){
 if(!dateValue)return '';
 const [year,month,day]=dateValue.split('-');
 return `${year}-${month.padStart(2,'0')}-${day.padStart(2,'0')}`;
}

function toDateKey(dateValue){
 if(!dateValue)return null;
 const [year,month,day]=dateValue.split('-').map(Number);
 return `${year}-${month}-${day}`;
}

function isWeeklyOccurrence(task){
 return String(task.id).startsWith('weekly:');
}

function weeklyDates(start,through){
 const dates=[];
 const date=new Date(start+'T12:00:00');
 const end=new Date(through+'T12:00:00');
 date.setDate(date.getDate()+7);
 while(date<=end){
  dates.push(key(date));
  date.setDate(date.getDate()+7);
 }
 return dates;
}

function updateEditorRecurrenceFields(){
 const date=editorDate.value;
 const existing=tasks.find(task=>task.id===editingAppointmentId);
 editorWeeklyOption.hidden=!date||Boolean(existing&&isWeeklyOccurrence(existing));
 const weekday=date?new Date(date+'T12:00:00').toLocaleDateString(undefined,{weekday:'long'}):'';
 editorWeeklyLabel.textContent=date?`Repeat every ${weekday}`:'Repeat weekly';
 const repeating=!editorWeeklyOption.hidden&&editorWeekly.checked;
 editorRepeatThroughField.hidden=!repeating;
 editorRepeatThrough.disabled=!repeating;
}

function toTimeValue(time){
 if(time===null||time===undefined)return '';
 if(typeof time==='number')return minutesToTime(Math.round(time*60));
 return time;
}

function timeHour(time){
 return Number(toTimeValue(time).slice(0,2));
}

function formatTime(time){
 const [hour,minute]=toTimeValue(time).split(':').map(Number);
 return `${hour%12||12}:${String(minute).padStart(2,'0')} ${hour<12?'AM':'PM'}`;
}

function formatTimeRange(start,end){
 return end?`${formatTime(start)}–${formatTime(end)}`:formatTime(start);
}

function minutesUntilStart(startTime,now=new Date()){
 const [hour,minute]=startTime.split(':').map(Number);
 const start=new Date(now.getFullYear(),now.getMonth(),now.getDate(),hour,minute);
 return Math.ceil((start-now)/60000);
}

function updateMinutesUntil(){
 if(!rowsPanel.hidden)updateRowsNextItem();
 const now=new Date();
 document.querySelectorAll('.minutes-until').forEach(element=>{
  const minutes=minutesUntilStart(element.dataset.startTime,now);
  const isToday=element.dataset.date===key(now);
  element.textContent=isToday&&minutes>0?String(minutes):'';
  element.hidden=!isToday||minutes<=0;
 });
}

function updateCurrentHourLabels(now=new Date()){
 const todayKey=key(now);
 const currentHour=now.getHours();
 document.querySelectorAll('.day-panel .hour').forEach(row=>{
  const hour=Number(row.querySelector('.slot')?.dataset.hour);
  row.querySelector('.time')?.classList.toggle('current-hour',key(sel)===todayKey&&hour===currentHour);
 });
 document.querySelectorAll('.agenda-day').forEach(day=>{
  day.querySelectorAll('.hour').forEach(row=>{
   const hour=Number(row.querySelector('.slot')?.dataset.hour);
   row.querySelector('.time')?.classList.toggle('current-hour',day.dataset.date===todayKey&&hour===currentHour);
  });
 });
}

setInterval(()=>{updateMinutesUntil();updateCurrentHourLabels();runAllDayRollover();},30000);
document.addEventListener('visibilitychange',()=>{
 if(!document.hidden){updateMinutesUntil();updateCurrentHourLabels();runAllDayRollover();}
});
runAllDayRollover();

function defaultEndTime(start){
 const value=toTimeValue(start);
 if(!value)return '';
 const [hour,minute]=value.split(':').map(Number);
 return minutesToTime(hour*60+minute+30);
}

function updateEditorTimeFields(){
 const disabled=editorAllDay.checked||!editorDate.value;
 editorStartTime.disabled=disabled;
 editorEndTime.disabled=disabled;
 const reminderUnavailable=disabled||!editorStartTime.value;
 editorReminderEnabled.disabled=reminderUnavailable;
 if(reminderUnavailable)editorReminderEnabled.checked=false;
 const reminderOptionsDisabled=reminderUnavailable||!editorReminderEnabled.checked;
 editorReminderMinutes.disabled=reminderOptionsDisabled;
 editorReminderEmail.disabled=reminderOptionsDisabled;
}

function openAppointmentEditor(task=null,defaults={}){
 editorReturnFocus=document.activeElement;
 editingAppointmentId=task?.id||null;
 appointmentForm.classList.toggle('is-editing',Boolean(task));
 clearInboxAfterSave=Boolean(defaults.clearInbox);
 const selectedTime=task?.time??defaults.time??null;
 editorTaskTitle.value=task?.title??defaults.title??'';
 editorDate.value=toDateInput(task?.date??defaults.date??null);
 editorWeekly.checked=false;
 editorRepeatThrough.value='';
 updateEditorRecurrenceFields();
 editorAllDay.checked=task?Boolean(task.date)&&task.time===null:Boolean(defaults.allDay);
 editorStartTime.value=toTimeValue(selectedTime);
 editorEndTime.value=task?.endTime??defaults.endTime??defaultEndTime(selectedTime);
 editorReminderEnabled.checked=Boolean(task?.reminderEnabled);
 editorReminderMinutes.value=task?.reminderEnabled?String(task.reminderMinutes??''):'';
 editorReminderEmail.checked=task?.reminderEmail!==false;
 editorNotes.value=task?.notes??'';
 renderNoteLinks();
 editorColor.value=task?.color??'#2f80ed';
 editorDelete.hidden=!task;
 editorDelete.textContent=task&&isWeeklyOccurrence(task)?'Delete occurrence':'Delete';
 editorError.textContent='';
 updateEditorTimeFields();
 appointmentEditor.hidden=false;
 editorTaskTitle.focus();
}

function closeAppointmentEditor(){
 appointmentEditor.hidden=true;
 editingAppointmentId=null;
 clearInboxAfterSave=false;
 if(editorReturnFocus&&typeof editorReturnFocus.focus==='function')editorReturnFocus.focus();
 editorReturnFocus=null;
}

function refreshAppointments(){
 save();
 renderInbox();
 drawCal();
 renderSelectedDay();
 renderMobileAgenda();
 if(!schedulePanel.hidden)renderSchedule();if(!rowsPanel.hidden)renderRows();if(!weekPanel.hidden)renderWeek();
}

appointmentForm.addEventListener('submit',event=>{
 event.preventDefault();
 const title=editorTaskTitle.value.trim();
 const date=toDateKey(editorDate.value);
 const isAllDay=editorAllDay.checked;
 const start=editorStartTime.value;
 const reminderEnabled=Boolean(date&&!isAllDay&&start&&editorReminderEnabled.checked);
 const reminderMinutes=Number(editorReminderMinutes.value);

 if(!title){editorError.textContent='Title is required.';return;}
 if(date&&!isAllDay&&!start){editorError.textContent='Choose a start time or mark this appointment all day.';return;}
 if(reminderEnabled&&(!Number.isInteger(reminderMinutes)||reminderMinutes<1||reminderMinutes>10080)){editorError.textContent='Enter the number of minutes before the appointment.';return;}

 const appointment={
  title,
  date,
  time:date&&!isAllDay?start:null,
  endTime:date&&!isAllDay?editorEndTime.value:null,
  notes:editorNotes.value.trim(),
  color:editorColor.value,
  reminderEnabled,
  reminderMinutes:reminderEnabled?reminderMinutes:45,
  reminderEmail:reminderEnabled&&editorReminderEmail.checked,
  reminderPush:false,
  timezone:Intl.DateTimeFormat().resolvedOptions().timeZone||'UTC'
 };
 if(reminderEnabled&&!appointment.reminderEmail){editorError.textContent='Choose email for this reminder.';return;}
 if(reminderEnabled&&!currentUser){editorError.textContent='Connect your DayFlow account before enabling reminders.';return;}
 const existing=tasks.find(task=>task.id===editingAppointmentId);
 if(!editorRepeatThrough.disabled){
  const dates=weeklyDates(editorDate.value,editorRepeatThrough.value);
  if(!dates.length){editorError.textContent='Choose a repeat-through date that includes at least one more occurrence.';return;}
  const seriesId=crypto.randomUUID();
  if(existing)Object.assign(existing,appointment,{id:`weekly:${seriesId}:${date}`});
  else tasks.push({id:`weekly:${seriesId}:${date}`,...appointment});
  for(const occurrenceDate of dates){
   tasks.push({id:`weekly:${seriesId}:${occurrenceDate}`,...appointment,date:occurrenceDate});
  }
 }
 else if(existing)Object.assign(existing,appointment);
 else tasks.push({id:String(Date.now()+Math.random()),...appointment});
 if(clearInboxAfterSave)newTask.value='';
 closeAppointmentEditor();
 refreshAppointments();
});

async function confirmTaskDeletion(taskId){
 const task=tasks.find(task=>task.id===taskId);
 if(!task)return false;
 const target=isWeeklyOccurrence(task)?`this occurrence of "${task.title}"`:`"${task.title}"`;
 if(!await requestConfirmation(`Delete ${target}? This cannot be undone.`))return false;
 const index=tasks.findIndex(task=>task.id===taskId);
 if(index<0)return false;
 tasks.splice(index,1);
 return true;
}

editorDelete.onclick=async()=>{
 if(!await confirmTaskDeletion(editingAppointmentId))return;
 closeAppointmentEditor();
 refreshAppointments();
};

editorAllDay.onchange=updateEditorTimeFields;
editorDate.onchange=()=>{updateEditorTimeFields();updateEditorRecurrenceFields();};
editorWeekly.onchange=updateEditorRecurrenceFields;
editorStartTime.onchange=updateEditorTimeFields;
editorReminderEnabled.onchange=updateEditorTimeFields;
appointmentEditor.querySelectorAll('[data-editor-cancel]').forEach(button=>button.onclick=closeAppointmentEditor);
document.addEventListener('keydown',event=>{
 if(event.key==='Escape'&&!appointmentEditor.hidden&&confirmationDialog.hidden)closeAppointmentEditor();
});

const accountBtn=document.getElementById('accountBtn'),authDialog=document.getElementById('authDialog'),authForm=document.getElementById('authForm');
const authEmail=document.getElementById('authEmail'),authPassword=document.getElementById('authPassword'),authError=document.getElementById('authError');
const toggleAuthPassword=document.getElementById('toggleAuthPassword');
function setAuthPasswordVisible(visible){
 authPassword.type=visible?'text':'password';
 toggleAuthPassword.setAttribute('aria-pressed',String(visible));
 toggleAuthPassword.setAttribute('aria-label',visible?'Hide password':'Show password');
 toggleAuthPassword.title=visible?'Hide password':'Show password';
}
toggleAuthPassword.onclick=()=>setAuthPasswordVisible(authPassword.type==='password');
const signUpBtn=document.getElementById('signUpBtn'),signOutBtn=document.getElementById('signOutBtn'),changePasswordBtn=document.getElementById('changePasswordBtn');
const changePasswordFields=document.getElementById('changePasswordFields'),newPassword=document.getElementById('newPassword'),confirmNewPassword=document.getElementById('confirmNewPassword'),saveNewPasswordBtn=document.getElementById('saveNewPasswordBtn'),cancelChangePasswordBtn=document.getElementById('cancelChangePasswordBtn');
const downloadBackupBtn=document.getElementById('downloadBackupBtn'),restoreBackupBtn=document.getElementById('restoreBackupBtn'),restoreSnapshotBtn=document.getElementById('restoreSnapshotBtn'),restoreBackupFile=document.getElementById('restoreBackupFile');
const notificationControls=document.getElementById('notificationControls'),enablePushBtn=document.getElementById('enablePushBtn'),pushStatus=document.getElementById('pushStatus');
const confirmationDialog=document.getElementById('confirmationDialog'),confirmationMessage=document.getElementById('confirmationMessage'),confirmationYes=document.getElementById('confirmationYes');
let confirmationResolver=null,confirmationReturnFocus=null;

function finishConfirmation(confirmed){
 if(!confirmationResolver)return;
 const resolve=confirmationResolver;
 confirmationResolver=null;
 confirmationDialog.hidden=true;
 resolve(confirmed);
 confirmationReturnFocus?.focus();
 confirmationReturnFocus=null;
}
function requestConfirmation(message){
 if(confirmationResolver)return Promise.resolve(false);
 confirmationMessage.textContent=message;
 confirmationReturnFocus=document.activeElement;
 confirmationDialog.hidden=false;
 confirmationYes.focus();
 return new Promise(resolve=>{confirmationResolver=resolve;});
}
confirmationYes.onclick=()=>finishConfirmation(true);
confirmationDialog.querySelectorAll('[data-confirm-no]').forEach(button=>button.onclick=()=>finishConfirmation(false));
document.addEventListener('keydown',event=>{
 if(event.key==='Escape'&&!confirmationDialog.hidden){event.preventDefault();finishConfirmation(false);}
});

function mergeRestoredTasks(imported){
 createTaskSnapshot('before backup restore');
 const merged=new Map(tasks.map(task=>[String(task.id),task]));
 imported.forEach(task=>merged.set(String(task.id),{...task,id:String(task.id)}));
 tasks=[...merged.values()];save();renderEverything();
}

downloadBackupBtn.onclick=async()=>{
 if(!await requestConfirmation('Do you want to download a backup now?'))return;
 const backup={format:'dayflow-backup',version:1,exportedAt:new Date().toISOString(),tasks};
 const blob=new Blob([JSON.stringify(backup,null,2)],{type:'application/json'});
 const url=URL.createObjectURL(blob),link=document.createElement('a');
 link.href=url;link.download=`dayflow-backup-${new Date().toISOString().slice(0,10)}.json`;
 document.body.append(link);link.click();link.remove();URL.revokeObjectURL(url);
 authError.textContent=`Backup downloaded with ${tasks.length} tasks.`;
};
restoreBackupBtn.onclick=async()=>{
 if(await requestConfirmation('Do you want to choose a backup file to restore?'))restoreBackupFile.click();
};
restoreSnapshotBtn.onclick=async()=>{
 if(!await requestConfirmation('Do you want to restore the latest device snapshot?'))return;
 const snapshots=JSON.parse(localStorage.getItem(snapshotStorageKey())||'[]');
 if(!snapshots.length){authError.textContent='No automatic snapshot is available on this device yet.';return;}
 mergeRestoredTasks(snapshots[0].tasks);
 authError.textContent=`Restored the latest device snapshot; ${tasks.length} total tasks.`;
};
restoreBackupFile.onchange=async()=>{
 const file=restoreBackupFile.files?.[0];
 if(!file)return;
 try{
  const parsed=JSON.parse(await file.text());
  const imported=Array.isArray(parsed)?parsed:parsed.tasks;
  if(!Array.isArray(imported)||imported.some(task=>!task||task.id==null||typeof task.title!=='string'))throw new Error('This is not a valid DayFlow backup.');
  mergeRestoredTasks(imported);
  authError.textContent=`Restored ${imported.length} tasks; ${tasks.length} total.`;
 }catch(error){authError.textContent=error.message||'Could not restore this backup.';}
 finally{restoreBackupFile.value='';}
};
function updateAccountUi(){
 accountBtn.textContent=currentUser?currentUser.email:'Connect';signOutBtn.hidden=!currentUser;changePasswordBtn.hidden=!currentUser;signUpBtn.hidden=Boolean(currentUser);
 authPassword.closest('label').hidden=Boolean(currentUser);authEmail.closest('label').hidden=Boolean(currentUser);
 authForm.querySelector('button[type="submit"]').hidden=Boolean(currentUser);
 notificationControls.hidden=!currentUser;
 if(currentUser)updatePushStatus();
 if(!currentUser)closeChangePasswordFields();
}
function urlBase64ToUint8Array(value){
 const padding='='.repeat((4-value.length%4)%4),base64=(value+padding).replace(/-/g,'+').replace(/_/g,'/');
 return Uint8Array.from(atob(base64),character=>character.charCodeAt(0));
}
async function getPushSubscription(){
 if(!('serviceWorker' in navigator)||!('PushManager' in window))return null;
 const registration=await navigator.serviceWorker.register(`service-worker.js?v=${DAYFLOW_VERSION}`);
 return registration.pushManager.getSubscription();
}
async function updatePushStatus(){
 if(!currentUser)return;
 if(!('serviceWorker' in navigator)||!('PushManager' in window)||!('Notification' in window)){pushStatus.textContent='Push notifications are not supported by this browser.';enablePushBtn.disabled=true;return;}
 if(!supabaseSettings.vapidPublicKey){pushStatus.textContent='Push notifications are disabled. Email reminders are available.';enablePushBtn.disabled=true;return;}
 try{
  const subscription=await getPushSubscription();
  pushStatus.textContent=subscription?'Push notifications are enabled on this device.':'Push notifications are not enabled on this device.';
  enablePushBtn.textContent=subscription?'Refresh push registration':'Enable push notifications';
  enablePushBtn.disabled=false;
 }catch(error){pushStatus.textContent=error.message||'Push notifications require a secure HTTPS connection.';enablePushBtn.disabled=true;}
}
enablePushBtn.onclick=async()=>{
 enablePushBtn.disabled=true;pushStatus.textContent='Enabling push notifications…';
 try{
  if(Notification.permission==='denied')throw new Error('Notifications are blocked in this browser’s settings.');
  const permission=Notification.permission==='default'?await Notification.requestPermission():Notification.permission;
  if(permission!=='granted')throw new Error('Notification permission was not granted.');
  const registration=await navigator.serviceWorker.register(`service-worker.js?v=${DAYFLOW_VERSION}`);
  let subscription=await registration.pushManager.getSubscription();
  if(!subscription)subscription=await registration.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:urlBase64ToUint8Array(supabaseSettings.vapidPublicKey)});
  const json=subscription.toJSON(),{error}=await supabaseClient.from('push_subscriptions').upsert({user_id:currentUser.id,endpoint:json.endpoint,p256dh:json.keys.p256dh,auth:json.keys.auth,user_agent:navigator.userAgent},{onConflict:'user_id,endpoint'});
  if(error)throw error;
  pushStatus.textContent='Push notifications are enabled on this device.';
 }catch(error){pushStatus.textContent=error.message||'Could not enable push notifications.';}
 finally{enablePushBtn.disabled=false;}
};
function closeChangePasswordFields(){changePasswordFields.hidden=true;newPassword.value='';confirmNewPassword.value='';}
changePasswordBtn.onclick=()=>{authError.textContent='';changePasswordFields.hidden=false;newPassword.focus();};
cancelChangePasswordBtn.onclick=closeChangePasswordFields;
saveNewPasswordBtn.onclick=async()=>{
 const password=newPassword.value;
 if(password.length<6){authError.textContent='The new password must be at least 6 characters.';newPassword.focus();return;}
 if(password!==confirmNewPassword.value){authError.textContent='The new passwords do not match.';confirmNewPassword.focus();return;}
 saveNewPasswordBtn.disabled=true;authError.textContent='Changing password…';
 const {error}=await supabaseClient.auth.updateUser({password});
 saveNewPasswordBtn.disabled=false;
 if(error){authError.textContent=error.message;return;}
 closeChangePasswordFields();authError.textContent='Password changed successfully.';
};
function openAuthDialog(){authError.textContent=supabaseClient?'':'Add your Supabase URL and publishable key to supabase-config.js first.';updateAccountUi();authDialog.hidden=false;if(!currentUser)authEmail.focus();}
function closeAuthDialog(){authDialog.hidden=true;authError.textContent='';setAuthPasswordVisible(false);closeChangePasswordFields();}
accountBtn.onclick=openAuthDialog;
authDialog.querySelectorAll('[data-auth-cancel]').forEach(button=>button.onclick=closeAuthDialog);
authForm.addEventListener('submit',async event=>{
 event.preventDefault();
 if(!supabaseClient)return openAuthDialog();
 const button=authForm.querySelector('button[type="submit"]');
 if(button.disabled)return;
 button.disabled=true;
 authError.textContent='Signing in…';
 try{
  const {error}=await supabaseClient.auth.signInWithPassword({email:authEmail.value.trim(),password:authPassword.value});
  if(error)authError.textContent=error.name==='AuthRetryableFetchError'?'Could not reach DayFlow. Try signing in again.':error.message;
  else{authPassword.value='';closeAuthDialog();}
 }catch(error){
  console.error('DayFlow sign-in failed',error);
  authError.textContent='Could not finish signing in. Try again.';
 }finally{button.disabled=false;}
});
signUpBtn.onclick=async()=>{
 if(!supabaseClient)return openAuthDialog();authError.textContent='Creating account…';
 const {data,error}=await supabaseClient.auth.signUp({email:authEmail.value.trim(),password:authPassword.value});
 authError.textContent=error?error.message:(data.session?'Account created.':'Check your email to confirm your account, then sign in.');
};
signOutBtn.onclick=async()=>{
 const {error}=await supabaseClient.auth.signOut({scope:'local'});
 if(error)authError.textContent=error.message;
 else closeAuthDialog();
};
async function applySession(session){
 const nextUser=session?.user||null;if(nextUser?.id===currentUser?.id)return;
 currentUser=nextUser;remoteTaskIds=new Set();
 clearTimeout(syncTimer);clearTimeout(refreshTimer);
 refreshRequested=false;editVersion=0;savedVersion=0;
 if(taskChannel){await supabaseClient.removeChannel(taskChannel);taskChannel=null;}
 updateAccountUi();
 if(!currentUser){tasks=[];renderEverything();setSyncStatus(supabaseClient?'Not signed in':'Local only');return;}
 const cachedTasks=localStorage.getItem(`df6:${currentUser.id}`);
 if(cachedTasks){tasks=JSON.parse(cachedTasks);deduplicateSeededTimeSlots();renderEverything();}
 try{
  await loadRemoteTasks();
  if(currentUser!==nextUser)return;
  taskChannel=supabaseClient.channel(`tasks:${currentUser.id}`).on('postgres_changes',{event:'*',schema:'public',table:'tasks',filter:`user_id=eq.${currentUser.id}`},scheduleRemoteRefresh).subscribe();
 }catch(error){console.error('Could not load DayFlow tasks',error);}
}
if(supabaseClient){
 supabaseClient.auth.onAuthStateChange((_event,session)=>setTimeout(()=>applySession(session),0));
 supabaseClient.auth.getSession().then(({data})=>applySession(data.session));
}else setSyncStatus('Local only');
