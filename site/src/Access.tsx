import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
export type Session = { role: 'admin' | 'client'; accountId: string | null };
const endpoint = (name: string) => `${import.meta.env.BASE_URL}api/auth/${name}`;
export function Access({ children }: { children: (session:Session)=>ReactNode }) {
  const [session,setSession] = useState<Session|null>(null);
  const [busy,setBusy] = useState(true);
  const [error,setError] = useState('');
  useEffect(()=>{
    let live=true;
    const expired=()=>{setSession(null);setError('Tu sesión venció. Vuelve a ingresar.');};
    window.addEventListener('alcubico-session-expired',expired);
    fetch(endpoint('me'),{cache:'no-store'}).then(async r=>{if(!live)return; if(r.ok){const s=await r.json();if(live)setSession(s);} else if(r.status!==401)setError('No se pudo verificar el acceso.');}).catch(()=>{if(live)setError('No se pudo conectar con el servicio de acceso.');}).finally(()=>{if(live)setBusy(false);});
    return ()=>{live=false;window.removeEventListener('alcubico-session-expired',expired);};
  },[]);
  async function login(e:FormEvent<HTMLFormElement>) {
    e.preventDefault(); const f=new FormData(e.currentTarget); setBusy(true);setError('');
    try {const r=await fetch(endpoint('login'),{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:f.get('email'),password:f.get('password')})}); const s=await r.json(); if(!r.ok)throw new Error(s.error||'No se pudo ingresar'); location.hash=s.role==='admin'?'#/admin':'#/cliente';setSession(s);}
    catch(e){setError(e instanceof Error?e.message:'No se pudo ingresar');}finally{setBusy(false);}
  }
  async function logout(){setBusy(true);try{const r=await fetch(endpoint('logout'),{method:'POST'});if(!r.ok)throw new Error();setSession(null);setError('');location.hash='';}catch{setError('No se pudo cerrar la sesión. Intenta otra vez.');}finally{setBusy(false);}}
  if(session)return <><div className="session-strip"><span>{session.role==='admin'?'Operaciones':'Mi cuenta'}</span><button type="button" disabled={busy} onClick={logout}>Cerrar sesión</button>{error&&<span role="alert">{error}</span>}</div>{children(session)}</>;
  return <main className="al3-access">
    <section className="al3-paper" aria-labelledby="access-title">
      <div className="al3-brand"><b>AL3</b><strong>Al Cúbico</strong></div>
      <form className="al3-form" onSubmit={login}>
        <h1 id="access-title">Iniciar sesión</h1><p>Ingresa a tu espacio de trabajo.</p>
        <label>Correo electrónico<input name="email" type="email" placeholder="nombre@empresa.cl" required autoComplete="username" /></label>
        <label>Contraseña<input name="password" type="password" required autoComplete="current-password" /></label>
        {error && <p role="alert">{error}</p>}
        <button disabled={busy}>Iniciar sesión</button>
      </form>
    </section>
    <aside className="al3-lente" aria-label="Sistema de lectura óptica del agua">
      <strong>Desde<br/>la lente.</strong><p>Una mirada a cada lectura de agua.<br/>Al Cúbico / Gestión hídrica</p>
      <div><img src={`${import.meta.env.BASE_URL}diafragma.svg`} width="160" height="160" alt=""/><small>AL3 / SISTEMA DE LECTURA<br/>ÓPTICA DEL AGUA</small></div>
    </aside>
  </main>;
}
