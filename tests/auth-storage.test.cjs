const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const source=fs.readFileSync('app.js','utf8');
const context=vm.createContext({atob});
vm.runInContext(source.slice(source.indexOf('function dayFlowAuthStorage('),source.indexOf('const supabaseClient=')),context);

test('sign-in can be retried after saving the session throws',async()=>{
 const button={disabled:false};
 const authError={};
 const errors=[];
 let submit;
 let attempts=0;
 const authPassword={value:'test password'};
 const formContext=vm.createContext({
  authForm:{querySelector:()=>button,addEventListener:(_event,handler)=>{submit=handler;}},
  authEmail:{value:'test@example.com'},authPassword,authError,
  closeAuthDialog(){authError.textContent='';},
  console:{error:(_label,error)=>errors.push(error.name)},
  supabaseClient:{auth:{async signInWithPassword(){
   if(++attempts===1)throw new DOMException('Storage full','QuotaExceededError');
   return {error:null};
  }}},
 });
 vm.runInContext(source.slice(source.indexOf("authForm.addEventListener('submit'"),source.indexOf('signUpBtn.onclick=')),formContext);
 const event={preventDefault(){}};
 await submit(event);
 assert.deepEqual(errors,['QuotaExceededError']);
 assert.match(authError.textContent,/Try again/);
 assert.equal(button.disabled,false);
 await submit(event);
 assert.equal(authError.textContent,'');
 assert.equal(authPassword.value,'');
});

function session(id,token){
 const claims=Buffer.from(JSON.stringify({session_id:id})).toString('base64url');
 return JSON.stringify({access_token:`header.${claims}.signature`,refresh_token:token});
}

test('DayFlow retains its own sign-in across reloads and refreshes for four calendar months',async()=>{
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
 await open().setItem(key,original);
 storage.removeItem(sharedKey);
 assert.equal(await open().getItem(key),original);
 now=new Date(2027,1,28,11,59);
 await open().setItem(key,refreshed);
 assert.equal(await open().getItem(key),refreshed);
 now=new Date(2027,1,28,12);
 assert.equal(await open().getItem(key),null);
 assert.equal(storage.getItem(key),null);
 const next=session('second','signed in again');
 await open().setItem(key,next);
 assert.equal(await open().getItem(key),next);
 await open().removeItem(key);
 assert.equal(await open().getItem(key),null);
});
