// The verifier and state remain in this tab; authorization codes are never stored as sessions.
const portal='https://atpac-portal-s6r4.onrender.com';
const key='atpac_sso_pending';
function nonce(){
  const bytes=crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
}
async function challenge(verifier){
  const bytes=new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(verifier)));
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
}
export function isSsoFlow(){const params=new URLSearchParams(location.search);return params.has('sso_start')||params.has('sso_code')||params.has('sso_state');}
export async function runSso(clientId,exchangeUrl){
  const params=new URLSearchParams(location.search);
  const started=params.get('sso_start')==='1';
  const code=params.get('sso_code'),state=params.get('sso_state');
  // Remove authorization parameters from the URL immediately.
  for(const n of ['sso_start','sso_code','sso_state'])params.delete(n);
  history.replaceState(null,'',location.pathname+(params.size?'?'+params:'')+location.hash);
  if(started){
    const verifier=nonce(),state=nonce();
    sessionStorage.setItem(key,JSON.stringify({verifier,state,clientId,expires:Date.now()+10*60*1000}));
    localStorage.removeItem('token');localStorage.removeItem('user');
    const target=new URL('/api/sso/authorize',portal);
    target.searchParams.set('client_id',clientId);target.searchParams.set('state',state);target.searchParams.set('code_challenge',await challenge(verifier));target.searchParams.set('code_challenge_method','S256');
    location.replace(target.href);
    return null;
  }
  const pending=JSON.parse(sessionStorage.getItem(key)||'null');sessionStorage.removeItem(key);
  localStorage.removeItem('token');localStorage.removeItem('user');
  if(!pending||pending.clientId!==clientId||pending.expires<Date.now()||pending.state!==state||!code)throw new Error('Acceso único vencido. Vuelve al Portal AT-PAC.');
  const r=await fetch(exchangeUrl,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({code,code_verifier:pending.verifier}),cache:'no-store'});
  const d=await r.json().catch(()=>({}));
  if(!r.ok||!d.token||!d.user)throw new Error(d.error||'No se pudo vincular tu cuenta. Contacta al administrador.');
  return d;
}
