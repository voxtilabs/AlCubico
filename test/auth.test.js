const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { once } = require('node:events');
const { spawn } = require('node:child_process');
const path = require('node:path');

test('AlCubico enforces sessions and per-role access at the HTTP boundary', async t => {
  const users = { household: { role: 'client', account_id: 'WX-000002' }, operations: { role: 'admin' } };
  const signups = [];
  const auth = http.createServer(async (req,res) => {
    const reply = (status, obj) => {res.writeHead(status, {'Content-Type':'application/json'});res.end(JSON.stringify(obj));};
    if(req.headers.apikey !== 'test-public-key') return reply(401,{});
    if(req.url === '/auth/v1/signup') {
      let text=''; for await(const chunk of req)text+=chunk;
      const data=JSON.parse(text);signups.push(data);
      return signups.length===1 ? reply(200,{access_token:'fixture-only'}) : reply(422,{error_code:'user_already_exists'});
    }
    if(req.url === '/auth/v1/token?grant_type=password') {
      let body='';for await(const chunk of req)body+=chunk;
      const {email,password}=JSON.parse(body);return password==='fixture' ? reply(200,{access_token:email,expires_in:3600}) : reply(400,{});
    }
    if(req.url === '/auth/v1/user') {const id=(req.headers.authorization||'').slice(7);return reply(200,{id,app_metadata:{alcubico:users[id]},user_metadata:{alcubico:{role:'admin'}}});}
    return reply(404,{});
  });
  auth.listen(0,'127.0.0.1');await once(auth,'listening');t.after(()=>auth.close());
  const app=spawn(process.execPath,[path.join(__dirname,'../server.cjs')],{env:{...process.env,ALCUBICO_HOST:'127.0.0.1',ALCUBICO_PORT:'0',SUPABASE_URL:`http://127.0.0.1:${auth.address().port}`,SUPABASE_ANON_KEY:'test-public-key',ALCUBICO_PUBLIC_ORIGIN:'http://localhost:5173',ALCUBICO_PSQL:process.execPath},stdio:['ignore','pipe','pipe']});
  t.after(()=>app.kill());const [line]=await Promise.race([once(app.stdout,'data'),once(app,'exit').then(()=>{throw Error('server failed to start');})]);
  const base=String(line).match(/http:\/\/127\.0\.0\.1:\d+/)[0];
  const post=(path,body={},cookie='',origin='http://localhost:5173')=>fetch(base+path,{method:'POST',headers:{'Content-Type':'application/json',Origin:origin,Cookie:cookie},body:JSON.stringify(body)});
  assert.equal((await fetch(base+'/api/cases')).status,401);
  const signup={email:'persona@example.test',password:'clave-de-prueba-123'};
  assert.equal((await post('/api/auth/register',{...signup,password:'corta'})).status,400);
  assert.equal((await post('/api/auth/register',signup,'','https://other.invalid')).status,403);
  const created=await post('/api/auth/register',{...signup,role:'admin',account_id:'WX-000002'});
  assert.deepEqual(signups,[signup]);assert.equal(created.status,202);assert.equal(created.headers.get('set-cookie'),null);
  assert.deepEqual(await created.json(),{ok:true});
  const duplicate=await post('/api/auth/register',signup);assert.equal(duplicate.status,202);assert.deepEqual(await duplicate.json(),{ok:true});
  assert.equal((await post('/api/auth/login',{email:signup.email,password:'fixture'})).status,403);
  assert.equal((await post('/api/auth/login',{email:'household',password:'invalid'})).status,401);
  assert.equal((await post('/api/auth/login',{email:'unassigned',password:'fixture'})).status,403);
  const login=await post('/api/auth/login',{email:'household',password:'fixture'});assert.equal(login.status,200);assert.deepEqual(await login.json(),{role:'client',accountId:'WX-000002'});
  const header=login.headers.get('set-cookie');assert.match(header,/HttpOnly/);assert.match(header,/SameSite=Strict/);const cookie=header.split(';')[0];
  const get=p=>fetch(base+p,{headers:{Cookie:cookie}});
  assert.equal((await get('/api/cases')).status,403);assert.equal((await get('/api/accounts/WX-000003')).status,403);
  assert.equal((await post('/api/cases/C-202612-000001/reply',{note:'fixture'},cookie)).status,403);
  assert.equal((await post('/api/auth/logout',{},cookie,'https://other.invalid')).status,403);
  assert.equal((await get('/api/auth/me')).status,200);delete users.household;assert.equal((await get('/api/auth/me')).status,403);
  assert.equal((await post('/api/auth/logout',{},cookie)).status,200);assert.equal((await get('/api/auth/me')).status,401);
  const admin=await post('/api/auth/login',{email:'operations',password:'fixture'});assert.equal(admin.status,200);assert.deepEqual(await admin.json(),{role:'admin',accountId:null});
  assert.equal((await post('/api/cases/C-202612-000001/messages',{note:'fixture'},admin.headers.get('set-cookie').split(';')[0])).status,403);
});
