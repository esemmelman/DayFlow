const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const source=fs.readFileSync('app.js','utf8');
const context=vm.createContext({atob});
vm.runInContext(source.slice(source.indexOf('function dayFlowAuthStorage('),source.indexOf('const supabaseClient=')),context);

function session(id,token){
 const claims=Buffer.from(JSON.stringify({session_id:id})).toString('base64url');
 return JSON.stringify({access_token:`header.${claims}.signature`,refresh_token:token});
}

test('DayFlow retains its own sign-in across reloads and refreshes for four calendar months',()=>{
 const entries=new Map();
 const storage={getItem:key=>entries.get(key)??null,setItem:(key,value)=>entries.set(key,value),removeItem:key=>entries.delete(key)};
 const key='dayflow:auth:example';
 const sharedKey='sb-example-auth-token';
 const start=new Date(2026,9,31,12);
 let now=start;
 const open=()=>context.dayFlowAuthStorage(storage,key,()=>new Date(now));
 const original=session('first','original');
 const refreshed=session('first','refreshed');
 storage.setItem(sharedKey,session('list','other app'));
 open().setItem(key,original);
 storage.removeItem(sharedKey);
 assert.equal(open().getItem(key),original);
 now=new Date(2027,1,28,11,59);
 open().setItem(key,refreshed);
 assert.equal(open().getItem(key),refreshed);
 now=new Date(2027,1,28,12);
 assert.equal(open().getItem(key),null);
 assert.equal(storage.getItem(key),null);
 const next=session('second','signed in again');
 open().setItem(key,next);
 assert.equal(open().getItem(key),next);
 open().removeItem(key);
 assert.equal(open().getItem(key),null);
});
