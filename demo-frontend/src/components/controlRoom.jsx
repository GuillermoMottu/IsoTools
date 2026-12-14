import { healthResponseIsOnline, comparisonPlot } from '../displayValues.js'
import { cloneElement, isValidElement, useId, useEffect, useState, createContext, useContext } from 'react'
import { AlertTriangle, ArrowLeft, Loader2, LogOut } from 'lucide-react'
import { setToolAccessToken } from '../api.js'

const SessionContext = createContext(null)
export function useToolSession () { return useContext(SessionContext) }

export function AppShell ({
  tool,
  clause,
  icon,
  tabs,
  children,
  healthPath = '/health',
  sessionPath = '/auth/me',
  dashboardUrl = import.meta.env.VITE_DASHBOARD_URL || 'https://api-events.orcalabs.mx'
}) {
  const online = useHealth(healthPath)
  const session = useSession(sessionPath)

  return (
    <div className="app-shell">
      <header className="app-topbar">
        <div className="app-topbar-inner">
          {dashboardUrl ? (
            <a className="back-link" href={dashboardUrl} title="Volver al inicio">
              <ArrowLeft size={16} aria-hidden="true" />
              <span className="sr-only">Volver al inicio</span>
            </a>
          ) : null}
          {icon ? <span className="tool-icon">{icon}</span> : null}
          <div className="tool-title">
            <h1>{tool}</h1>
            <p>ISO 9001:2015 · {clause}</p>
          </div>
          <HealthChip online={online} />
          <SessionChip session={session} />
        </div>
        {tabs ? <div className="tabs-bar">{tabs}</div> : null}
      </header>

      {online === false ? (
        <div className="service-alert">El servicio no responde. La información se actualizará cuando se restablezca la conexión.</div>
      ) : null}

      <main className="app-main"><SessionContext.Provider value={session}>{children}</SessionContext.Provider></main>
    </div>
  )
}

function useHealth (path) {
  const [online, setOnline] = useState(null)

  useEffect(() => {
    let alive = true
    const ping = () => {
      fetch(path, { credentials: 'include' })
        .then(healthResponseIsOnline)
        .then(healthy => {
          if (alive) setOnline(healthy)
        })
        .catch(() => {
          if (alive) setOnline(false)
        })
    }

    ping()
    const timer = window.setInterval(ping, 10000)
    return () => {
      alive = false
      window.clearInterval(timer)
    }
  }, [path])

  return online
}

function useSession (path) {
  const [session, setSession] = useState(null)

  useEffect(() => {
    let alive = true
    fetch(path, { credentials: 'include' })
      .then(response => response.ok ? response.json() : { authenticated: false })
      .then(data => {
        if (alive) {
          const { access_token: accessToken, ...publicSession } = data
          setToolAccessToken(accessToken)
          setSession(publicSession)
        }
      })
      .catch(() => {
        if (alive) setSession({ authenticated: false })
      })

    return () => {
      alive = false
      setToolAccessToken(undefined)
    }
  }, [path])

  return session
}

function HealthChip ({ online }) {
  const label = online === null ? 'conectando' : online ? 'en línea' : 'sin respuesta'
  const tone = online === null ? 'neutral' : online ? 'ok' : 'danger'
  return <StatusChip status={label} tone={tone} />
}

function SessionChip ({ session }) {
  if (!session) return null
  if (!session.authenticated) {
    if (session.mode !== 'open') return null
    return <Badge tone="warn">Modo abierto — sin autenticación</Badge>
  }

  const user = session.user || {}
  return (
    <span className="session-chip">
      <span>{user.displayName || 'Sesión'}</span>
      <Mono>{{ OperationsManager: 'Gerente de operaciones', Auditor: 'Auditor', 'platform.admin': 'Administrador de plataforma', 'platform.auditor': 'Auditor', 'quality.director': 'Director de calidad', 'quality.technical-authority': 'Autoridad técnica', 'quality.manager': 'Gerente de calidad', 'quality.engineer': 'Ingeniero de calidad', 'maintenance.manager': 'Gerente de mantenimiento', 'maintenance.technician': 'Técnico de mantenimiento', 'operations.manager': 'Gerente de operaciones', operator: 'Operador' }[user.role] || 'Rol no disponible'}</Mono>
      <a href="/auth/logout" title="Cerrar sesion">
        <LogOut size={14} aria-hidden="true" />
        <span className="sr-only">Cerrar sesion</span>
      </a>
    </span>
  )
}

export function Tab ({ active, children, ...props }) {
  return (
    <a {...props} className={`tab-link ${active ? 'active' : ''}`}>
      {children}
    </a>
  )
}

export function PageHeader ({ eyebrow, title, description, actions }) {
  return (
    <header className="page-header">
      <div>
        {eyebrow ? <p>{eyebrow}</p> : null}
        <h2>{title}</h2>
        {description ? <span>{description}</span> : null}
      </div>
      {actions ? <div className="page-actions">{actions}</div> : null}
    </header>
  )
}

export function Panel ({ title, subtitle, actions, children, className = '' }) {
  return (
    <section className={`panel ${className}`}>
      {title || actions ? (
        <header className="panel-header">
          <div>
            {title ? <h3>{title}</h3> : null}
            {subtitle ? <p>{subtitle}</p> : null}
          </div>
          {actions ? <div className="panel-actions">{actions}</div> : null}
        </header>
      ) : null}
      <div className="panel-body">{children}</div>
    </section>
  )
}

export function Metric ({ label, value, hint, icon, tone = 'default' }) {
  return (
    <div className={`metric tone-${tone}`}>
      <div className="metric-top"><p>{label}</p>{icon ? <span className="metric-icon" aria-hidden="true">{icon}</span> : null}</div>
      <strong>{value}</strong>
      {hint ? <span>{hint}</span> : null}
    </div>
  )
}

export function StatusChip ({ status, tone = 'neutral' }) {
  return (
    <span className={`status-chip tone-${tone}`}>
      <i aria-hidden="true" />
      {status}
    </span>
  )
}

export function DataRing ({ value, label, display, tone = 'info' }) {
  const available = typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 100
  const visible = available ? display || `${value}%` : '—'
  return <div className={`data-ring tone-${tone}`} role="img" aria-label={`${label}: ${available ? visible : 'No disponible'}`}>
    <svg viewBox="0 0 120 120" aria-hidden="true">
      <circle className="ring-track" cx="60" cy="60" r="51" />
      {available ? <circle className="ring-value" cx="60" cy="60" r="51" pathLength="100" strokeDasharray={`${value} ${100 - value}`} transform="rotate(-90 60 60)" /> : null}
    </svg>
    <div className="ring-caption" aria-hidden="true"><strong>{visible}</strong><span>{label}</span></div>
  </div>
}

export function ComparisonBars ({ planned, actual, tone = 'info' }) {
  const plot = comparisonPlot(planned, actual)
  if (!plot) return null
  return <div className={`comparison-chart tone-${tone}`} role="img" aria-label={`Comparación en una misma escala: meta ${planned}, resultado ${actual}`}>
    {[['planned', 'Meta'], ['actual', 'Real']].map(([key, label]) => <div className="comparison-chart-row" key={key}>
      <span>{label}</span><div className={`comparison-track ${key}`}><i style={{ left: `${plot[key].start}%`, width: `${plot[key].width}%` }} /><span className="comparison-zero" style={{ left: `${plot.zero}%` }} /></div>
    </div>)}
  </div>
}

export function Badge ({ children, tone = 'neutral' }) {
  return <span className={`badge tone-${tone}`}>{children}</span>
}

export function Button ({ variant = 'ghost', loading = false, disabled, children, className = '', ...props }) {
  return (
    <button
      {...props}
      className={`button ${variant} ${className}`}
      disabled={disabled || loading}
    >
      {loading ? <Loader2 className="spin" size={14} aria-hidden="true" /> : null}
      {children}
    </button>
  )
}

export function Field ({ label, hint, error, required, children }) {
  const id = useId()
  const control = isValidElement(children) && children.type !== 'div'
    ? cloneElement(children, { id, 'aria-invalid': error ? true : undefined, 'aria-describedby': error || hint ? `${id}-help` : undefined })
    : children
  return (
    <label className="field">
      <span>
        {label}
        {required ? <b aria-hidden="true"> *</b> : null}
      </span>
      {control}
      {error ? <small id={`${id}-help`} className="field-error">{error}</small> : hint ? <small id={`${id}-help`}>{hint}</small> : null}
    </label>
  )
}

export function Input ({ className = '', error, ...props }) {
  const id = useId()
  if (!error) return <input {...props} className={`input ${className}`} />
  return <span className="cell-input"><input {...props} className={`input ${className}`} aria-invalid="true" aria-describedby={`${id}-error`} /><small id={`${id}-error`} className="field-error">{error}</small></span>
}

export function Table ({ columns, rows, getRowKey, empty }) {
  if (!rows.length) return empty || <EmptyState title="Sin registros" />
  return (
    <div className="table-wrap">
      <table>
        <thead>
          <tr>
            {columns.map(column => <th key={column.key}>{column.header}</th>)}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, rowIndex) => (
            <tr key={getRowKey(row, rowIndex)}>
              {columns.map(column => (
                <td className={column.className || ''} key={column.key}>{column.render(row, rowIndex)}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

export function Mono ({ children, className = '' }) {
  return <span className={`mono ${className}`}>{children}</span>
}

export function Loading ({ label = 'Cargando' }) {
  return (
    <div className="state-box" role="status">
      <Loader2 className="spin" size={16} aria-hidden="true" />
      <span>{label}</span>
    </div>
  )
}

export function ErrorState ({ title, detail }) {
  return (
    <div className="error-state" role="alert">
      <AlertTriangle size={16} aria-hidden="true" />
      <div>
        <p>{title}</p>
        {detail ? <Mono>{detail}</Mono> : null}
      </div>
    </div>
  )
}

export function EmptyState ({ title, detail }) {
  return (
    <div className="empty-state">
      <p>{title}</p>
      {detail ? <span>{detail}</span> : null}
    </div>
  )
}

export function formatTime (value) {
  if (!value) return 'No disponible'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return 'No disponible'
  return new Intl.DateTimeFormat('es-MX', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false
  }).format(date)
}
