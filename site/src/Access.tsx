import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { Moon, Sun } from 'lucide-react';
import { AlcubicoBrand } from './AlcubicoBrand';
export type Session = { role: 'admin' | 'client'; accountId: string | null; manageUsers?: boolean };
export type SessionActions = {
  onSignOut: () => Promise<void>;
  signOutPending: boolean;
  sessionError: string;
};
const endpoint = (name: string) => `${import.meta.env.BASE_URL}api/auth/${name}`;
const accessModeKey = 'alcubico-access-mode';

export function Access({ children }: { children: (session: Session, actions: SessionActions) => ReactNode }) {
  const [session,setSession] = useState<Session|null>(null);
  const [busy,setBusy] = useState(true);
  const [error,setError] = useState('');
  const [mode, setMode] = useState<'dia' | 'noche'>(() => {
    try {
      if (localStorage.getItem(accessModeKey) === 'dia') return 'dia';
    } catch { /* Theme still works without storage. */ }
    return 'noche';
  });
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
  async function logout(){setBusy(true);setError('');try{const r=await fetch(endpoint('logout'),{method:'POST'});if(!r.ok)throw new Error();setSession(null);location.hash='';}catch{setError('No se pudo cerrar la sesión. Intenta otra vez.');}finally{setBusy(false);}}
  if (session) {
    return children(session, { onSignOut: logout, signOutPending: busy, sessionError: error });
  }

  const switchMode = () => {
    const next = mode === 'dia' ? 'noche' : 'dia';
    setMode(next);
    try { localStorage.setItem(accessModeKey, next); } catch { /* Theme still works in memory. */ }
  };
  const ModeIcon = mode === 'dia' ? Moon : Sun;
  const modeLabel = mode === 'dia' ? 'Modo noche' : 'Modo día';
  return <main className="al3-access" data-access-mode={mode}>
    <section className="al3-paper" aria-labelledby="access-title">
      <header className="al3-access-header">
        <AlcubicoBrand />
        <button className="al3-mode" type="button" onClick={switchMode} aria-label={modeLabel}>
          <ModeIcon size={19} strokeWidth={1.7} aria-hidden="true" />
        </button>
      </header>
      <form className="al3-form" onSubmit={login}>
        <header className="al3-form-heading">
          <h1 id="access-title">Tu historial<br />de agua</h1>
          <p>Ingresa a tu espacio de trabajo.</p>
        </header>
        <label>
          Correo electrónico
          <input name="email" type="email" placeholder="nombre@empresa.cl" required autoComplete="username" />
        </label>
        <label>
          Contraseña
          <input name="password" type="password" required autoComplete="current-password" />
        </label>
        {error && <p className="al3-form-error" role="alert">{error}</p>}
        <button type="submit" disabled={busy} aria-busy={busy}>
          <span>{busy ? 'Un momento…' : 'Iniciar sesión'}</span>
        </button>
      </form>
    </section>
    <aside className="al3-lente" aria-labelledby="access-hero-title">
      <img
        className="al3-shore"
        src={`${import.meta.env.BASE_URL}orilla.webp`}
        srcSet={`${import.meta.env.BASE_URL}orilla.webp 550w, ${import.meta.env.BASE_URL}orilla-portal.webp 1100w`}
        sizes="(max-width: 800px) 100vw, 58.2vw"
        width="550"
        height="587"
        fetchPriority="high"
        alt=""
      />
      <div className="al3-lente-caption">
        <h2 id="access-hero-title">En la orilla<br />del agua.</h2>
        <p>Consulta las lecturas de tu instalación.</p>
      </div>
    </aside>
  </main>;
}
