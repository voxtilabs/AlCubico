const test = require('node:test');
const assert = require('node:assert/strict');
const {makeOffice} = require('../client-office.mts');
const account = 'WX-000001';
const id = '01234567-0123-4567-89ab-0123456789ab';
async function request(role, suffix, result, method='GET') {
  let code, sql, data;
  const fn=makeOffice({query:async q=>{sql=q;return result;},send:(_,n,v)=>{code=n;data=v;}});
  await fn({method},{setHeader(){},writeHead(n){code=n;},end(v){data=v;}},`/api/admin/capturas/${suffix}`,{role,accountId:role==='client'?account:null});
  return {code,data,sql};
}
test('las capturas administrativas no se consultan como cliente, por cuenta inválida ni por POST', async()=>{
  for (const [role,path,method,status] of [['client',account,'GET',403],['client',`${account}/${id}`,'GET',403],['admin','invalido','GET',403],['admin',account,'POST',405]]) {
    const r=await request(role,path,'',method); assert.equal(r.code,status); assert.equal(r.sql,undefined);
  }
});
test('listado acotado al suministro y descarga vinculada a cuenta más ID',async()=>{
  const list=await request('admin',account,'[]');assert.equal(list.code,200);assert.deepEqual(list.data,{photos:[]});assert.match(list.sql,/WHERE account_id='WX-000001'/);
  const miss=await request('admin',`WX-000002/${id}`,'');assert.equal(miss.code,404);assert.match(miss.sql,new RegExp(`WHERE account_id='WX-000002' AND id='${id}'`));
  const photo=await request('admin',`${account}/${id}`,JSON.stringify({mime:'image/jpeg',bytes:'\/9j\/AA=='}));assert.equal(photo.code,200);assert.ok(Buffer.isBuffer(photo.data));
});
