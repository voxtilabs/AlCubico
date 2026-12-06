import { useEffect, useId, useRef, useState } from 'react';
import { ChevronDown, CircleAlert, CircleUserRound, LogOut, Moon, Sun } from 'lucide-react';
import type { SessionActions } from './Access';
import { brandName } from './AlcubicoBrand';
import './oficina-header.css';

type OficinaHeaderProps = {
  mode: 'dia' | 'noche';
  onMode: () => void;
  accountName?: string;
  accountLabel?: string;
  workspaceTitle?: string;
  sessionActions: SessionActions;
};

export function OficinaHeader({ mode, onMode, accountName, accountLabel = 'Cuenta de servicio', workspaceTitle, sessionActions }: OficinaHeaderProps) {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const account = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const { onSignOut, signOutPending, sessionError } = sessionActions;
  const modeLabel = mode === 'dia' ? 'Modo noche' : 'Modo día';

  useEffect(() => {
    if (!open) return;
    const closeOutside = (event: PointerEvent) => {
      if (event.target instanceof Node && !account.current?.contains(event.target)) setOpen(false);
    };
    document.addEventListener('pointerdown', closeOutside);
    return () => document.removeEventListener('pointerdown', closeOutside);
  }, [open]);

  return <>
    <header className="oc-masthead">
      <div className="oc-container oc-masthead-inner">
        {workspaceTitle ? <p className="admin-workspace-title">{workspaceTitle}</p> : (
          <span className="oc-masthead-brand">
            <img className="oc-masthead-logo" src={`${import.meta.env.BASE_URL}marca-orilla.png`} width="100" height="40" alt={brandName} />
          </span>
        )}
        <div className="oc-masthead-tools">
          <button className="oc-masthead-control oc-theme-toggle" type="button" onClick={onMode} title={modeLabel}>
            {mode === 'dia' ? <Moon size={19} aria-hidden="true" /> : <Sun size={19} aria-hidden="true" />}
            <span>{modeLabel}</span>
          </button>
          <div className="oc-profile" ref={account}
            onBlur={event => {
              if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false);
            }}
            onKeyDown={event => {
              if (event.key === 'Escape' && open) {
                event.preventDefault();
                setOpen(false);
                trigger.current?.focus();
              }
            }}>
            <button className="oc-masthead-control oc-profile-trigger" ref={trigger} type="button"
              aria-expanded={open} aria-controls={panelId} aria-label={workspaceTitle ? accountLabel : 'Opciones de la cuenta'}
              aria-disabled={signOutPending || undefined}
              title={signOutPending ? 'Cerrando sesión…' : 'Opciones de la cuenta'}
              onClick={() => { if (!signOutPending) setOpen(value => !value); }}>
              {workspaceTitle ? <span className="oc-profile-label">{accountLabel}</span> : <CircleUserRound size={23} strokeWidth={1.65} aria-hidden="true" />}
              <ChevronDown size={14} aria-hidden="true" />
            </button>
            <div className="oc-profile-panel" id={panelId} hidden={!open}>
              <div className="oc-profile-title">
                <p>{accountLabel}</p>
                {accountName && <strong>{accountName}</strong>}
              </div>
              <button className="oc-signout" type="button" disabled={signOutPending} onClick={() => {
                setOpen(false);
                trigger.current?.focus();
                void onSignOut();
              }}>
                <LogOut size={17} aria-hidden="true" />
                {signOutPending ? 'Cerrando sesión…' : 'Cerrar sesión'}
              </button>
            </div>
          </div>
          <span className="sr-only" role="status">{signOutPending ? 'Cerrando sesión…' : ''}</span>
        </div>
      </div>
    </header>
    {sessionError && <div className="oc-container">
      <p className="oc-session-error" role="alert"><CircleAlert size={17} aria-hidden="true" />{sessionError}</p>
    </div>}
  </>;
}
