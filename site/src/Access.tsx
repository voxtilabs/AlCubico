import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
export type Session = { role: 'admin' | 'client'; accountId: string | null };
const endpoint = (name: string) => `${import.meta.env.BASE_URL}api/auth/${name}`;
export function Access({ children }: { children: (session:Session)=>ReactNode }) {
  const [session,setSession] = useState<Session|null>(null);
  const [busy,setBusy] = useState(true);
  const [error,setError] = useState('');
  const [passwordStep,setPasswordStep] = useState(false);
  useEffect(()=>{
    let live=true;
    const expired=()=>{setSession(null);setError('Tu sesión venció. Vuelve a ingresar.');};
    window.addEventListener('alcubico-session-expired',expired);
    fetch(endpoint('me'),{cache:'no-store'}).then(async r=>{if(!live)return; if(r.ok){const s=await r.json();if(live)setSession(s);} else if(r.status!==401)setError('No se pudo verificar el acceso.');}).catch(()=>{if(live)setError('No se pudo conectar con el servicio de acceso.');}).finally(()=>{if(live)setBusy(false);});
    return ()=>{live=false;window.removeEventListener('alcubico-session-expired',expired);};
  },[]);
  async function login(e:FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!passwordStep) { setPasswordStep(true); return; }
    const f=new FormData(e.currentTarget); setBusy(true);setError('');
    try {const r=await fetch(endpoint('login'),{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:f.get('email'),password:f.get('password')})}); const s=await r.json(); if(!r.ok)throw new Error(s.error||'No se pudo ingresar'); location.hash=s.role==='admin'?'#/admin':'#/cliente';setSession(s);}
    catch(e){setError(e instanceof Error?e.message:'No se pudo ingresar');}finally{setBusy(false);}
  }
  async function logout(){setBusy(true);try{const r=await fetch(endpoint('logout'),{method:'POST'});if(!r.ok)throw new Error();setSession(null);setError('');location.hash='';}catch{setError('No se pudo cerrar la sesión. Intenta otra vez.');}finally{setBusy(false);}}
  if(session)return <><div className="session-strip"><span>{session.role==='admin'?'Operaciones':'Mi cuenta'}</span><button type="button" disabled={busy} onClick={logout}>Cerrar sesión</button>{error&&<span role="alert">{error}</span>}</div>{children(session)}</>;
  return <main className="al3-access">
    <section className="al3-paper" aria-labelledby="access-title">
      <div className="al3-brand"><img src={`${import.meta.env.BASE_URL}marca-orilla.png`} width="100" height="40" alt="Al Cúbico" /></div>
      <form className="al3-form" onSubmit={login}>
        <h1 id="access-title">Tu historial<br/>de agua</h1><p>{passwordStep ? 'Ingresa tu contraseña para iniciar sesión.' : 'Escribe tu correo para acceder a las lecturas de tu instalación.'}</p>
        <label>Correo electrónico<input name="email" type="email" placeholder="nombre@empresa.cl" required autoComplete="username" /></label>
        {passwordStep && <label>Contraseña<input name="password" type="password" required autoComplete="current-password" autoFocus /></label>}
        {error && <p role="alert">{error}</p>}
        <button disabled={busy}>{passwordStep ? 'Iniciar sesión' : 'Continuar'} <span aria-hidden="true">→</span></button>
      </form>
      <small className="al3-credit">VoxTi</small>
    </section>
    <aside className="al3-lente" style={{backgroundImage:`url(${import.meta.env.BASE_URL}orilla.webp)`}} aria-labelledby="shore-title">
      <div><strong id="shore-title">En la orilla<br/>del agua.</strong><p>Consulta las lecturas de tu instalación.</p></div>
    </aside>
  </main>;
}
