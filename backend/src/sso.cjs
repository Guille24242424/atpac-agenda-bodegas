'use strict';
const {randomBytes,createHash,timingSafeEqual}=require('node:crypto');
const PORTAL='https://atpac-portal-s6r4.onrender.com';
const pattern=/^[A-Za-z0-9_-]{43}$/;
const token=()=>randomBytes(32).toString('base64url');
const same=(left,right)=>typeof left==='string'&&typeof right==='string'&&pattern.test(left)&&pattern.test(right)&&timingSafeEqual(Buffer.from(left),Buffer.from(right));
const challenge=verifier=>createHash('sha256').update(verifier).digest('base64url');
const cookies=header=>Object.fromEntries(String(header||'').split(';').map(x=>x.trim().split(/=(.*)/s).slice(0,2)).filter(x=>x.length===2));
const cookie=(name,value,age)=>name+'='+value+'; Path=/api/sso; HttpOnly; SameSite=Lax; Max-Age='+age+'; Secure';
function appendCookies(res,values){const old=res.getHeader('Set-Cookie');res.setHeader('Set-Cookie',[...(Array.isArray(old)?old:old?[old]:[]),...values]);}
function safeHeaders(res){res.setHeader('Cache-Control','no-store');res.setHeader('Referrer-Policy','no-referrer');}
function fail(res,status=403){safeHeaders(res);res.writeHead(status,{'Content-Type':'text/html; charset=utf-8'});res.end('<!doctype html><html lang="es"><meta charset="utf-8"><title>AT-PAC · Acceso único</title><body><h1>No se pudo iniciar sesión en este módulo</h1><p>El acceso puede haber vencido o tu cuenta no está vinculada. Contacta al administrador si el problema continúa.</p><p><a href="'+PORTAL+'/">Volver al portal AT-PAC</a></p></body></html>');}
function createSso(clientId,{config=process.env,fetcher=globalThis.fetch}={}){
  const configured=()=>typeof config.ATPAC_SSO_SECRET==='string'&&config.ATPAC_SSO_SECRET.length>=32;
  async function exchange(code,verifier){
    if(!configured()||typeof code!=='string'||typeof verifier!=='string'||!pattern.test(code)||!pattern.test(verifier))throw new Error('SSO inválido');
    const res=await fetcher(PORTAL+'/api/sso/token',{method:'POST',headers:{'Content-Type':'application/json','X-ATPAC-SSO-Secret':config.ATPAC_SSO_SECRET},body:JSON.stringify({client_id:clientId,code,code_verifier:verifier}),redirect:'error',signal:AbortSignal.timeout(30000)});
    if(!res.ok)throw new Error('Acceso SSO rechazado');
    const result=await res.json();
    if(typeof result.account!=='string'||!result.account||result.account.length>254||typeof result.email!=='string')throw new Error('Respuesta SSO no válida');
    return result;
  }
  function start(req,res){
    if(!configured())return fail(res,503);
    const state=token(),verifier=token(),url=new URL('/api/sso/authorize',PORTAL);
    url.searchParams.set('client_id',clientId);url.searchParams.set('state',state);url.searchParams.set('code_challenge',challenge(verifier));url.searchParams.set('code_challenge_method','S256');
    appendCookies(res,[cookie('atpac_sso_state',state,600),cookie('atpac_sso_verifier',verifier,600)]);
    safeHeaders(res);res.writeHead(302,{Location:url.href});res.end();
  }
  async function finish(req,res){
    safeHeaders(res);
    const params=new URL(req.originalUrl||req.url,'https://sso.local').searchParams,c=cookies(req.headers.cookie);
    appendCookies(res,[cookie('atpac_sso_state','',0),cookie('atpac_sso_verifier','',0)]);
    if(!same(params.get('sso_state'),c.atpac_sso_state)||!pattern.test(c.atpac_sso_verifier||''))throw new Error('Estado SSO inválido');
    return exchange(params.get('sso_code'),c.atpac_sso_verifier);
  }
  return {start,finish,exchange,fail};
}
module.exports={createSso,appendCookies,safeHeaders};
