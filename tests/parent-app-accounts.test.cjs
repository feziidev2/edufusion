const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const ts=require('typescript');
const {randomBytes}=require('node:crypto');

test('Parent password setup/reset supports web and mobile login and preserves blocked accounts',{skip:!process.env.TEST_STAFF_REVIEW_DB},async()=>{
  process.loadEnvFile('.env.local');
  const db=await require('mysql2/promise').createConnection({host:process.env.DB_HOST,port:Number(process.env.DB_PORT||3306),user:process.env.DB_USER,password:process.env.DB_PASSWORD||'',database:process.env.DB_NAME,namedPlaceholders:true});
  await db.beginTransaction();
  const connection={query:db.query.bind(db),execute:db.execute.bind(db),beginTransaction:async()=>{},commit:async()=>{},rollback:async()=>{},release:()=>{}};
  let actor={id:0,name:'Regression test',role:'admin',email:'test@example.invalid'};
  const cache={};
  function load(file){
    if(cache[file])return cache[file];
    const out={};cache[file]=out;
    const code=ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,esModuleInterop:true}}).outputText;
    new Function('exports','require',code)(out,k=>{
      if(k==='server-only')return {};
      if(k==='next/server')return {NextResponse:{json:(body,options)=>{const response=Response.json(body,options);response.cookies={set:(name,value)=>response.headers.append('Set-Cookie',name+'='+value)};return response;}}};
      if(k==='@/lib/db')return {db:{...connection,getConnection:async()=>connection},query:async(sql,args)=>(await db.query(sql,args))[0]};
      if(k==='@/lib/auth')return {getSessionUser:async()=>actor};
      if(k.startsWith('@/'))return load(path.resolve('src',k.slice(2)+'.ts'));
      if(k.startsWith('.'))return load(path.resolve(path.dirname(file),k+'.ts'));
      return require(k);
    });return out;
  }
  const token=randomBytes(5).toString('hex');
  const email=`parent-${token}@example.invalid`;
  try {
    const [result]=await db.query(`INSERT INTO parent_accounts (family_code,full_name,email,phone,relationship,status,identity_verified)
      VALUES (?,'Guardian fixture',?,'0000000000','Guardian','Verified',1)`,['TEST-'+token,email]);
    const id=result.insertId;
    const api=load(path.resolve('src/app/api/parent-app-accounts/route.ts'));
    const mutate=(password,headers={})=>api.POST(new Request('http://localhost/api/parent-app-accounts',{method:'POST',headers:{'Content-Type':'application/json',...headers},body:JSON.stringify({parentId:id,action:'reset-password',password})}));
    let response=await api.GET(new Request('http://localhost/api/parent-app-accounts?parentId='+id));
    assert.equal(response.status,200);
    let body=await response.json();
    assert.equal(body.accounts.find(row=>row.id===id).hasPassword,false);
    assert.ok(!JSON.stringify(body).includes('password_hash'));
    assert.equal((await mutate('short')).status,400);
    response=await mutate('First#2026');assert.equal(response.status,200,JSON.stringify(await response.json()));
    const login=load(path.resolve('src/app/api/auth/login/route.ts'));
    const mobile=load(path.resolve('src/app/api/auth/mobile-login/route.ts'));
    const signIn=(handler,password)=>handler.POST(new Request('http://localhost/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json','x-forwarded-for':'198.51.100.29'},body:JSON.stringify({email,password,role:'parent'})}));
    for(const handler of [login,mobile]){
      response=await signIn(handler,'First#2026');assert.equal(response.status,200);
      assert.equal((await response.json()).user.role,'parent');
    }
    assert.equal((await mutate('Second#2026')).status,200);
    assert.equal((await signIn(login,'First#2026')).status,401);
    assert.equal((await signIn(mobile,'Second#2026')).status,200);
    for(const status of ['Suspended','Inactive']){
      await db.query('UPDATE parent_accounts SET status=? WHERE id=?',[status,id]);
      response=await mutate('Third#2026');assert.equal(response.status,200);assert.equal((await response.json()).status,status);
      assert.notEqual((await signIn(mobile,'Third#2026')).status,200);
    }
    response=await api.GET(new Request('http://localhost/api/parent-app-accounts?parentId='+id));
    body=await response.json();
    assert.equal(body.accounts.find(row=>row.id===id).hasPassword,true);
    assert.ok(body.log.some(entry=>entry.action==='Password Set'));
    assert.ok(!JSON.stringify(body.log).includes('Third#2026'));
    response=await mutate('Fourth#2026',{cookie:'ef_campus=Unknown%20fixture%20campus'});assert.equal(response.status,404);
    actor={...actor,role:'parent'};
    assert.equal((await mutate('Fourth#2026')).status,403);
    assert.equal((await api.GET(new Request('http://localhost/api/parent-app-accounts'))).status,403);
    actor=null;
    assert.equal((await api.GET(new Request('http://localhost/api/parent-app-accounts'))).status,401);
  }finally{await db.rollback();await db.end();}
});
