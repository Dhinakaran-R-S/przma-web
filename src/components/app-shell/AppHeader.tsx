import Icon from './Icon';

/** The mark: a ring with a light in it. "Oli" is light, and gold is used nowhere else except for what is new or happening now. */
export function OliMark({ size = 24 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" style={{ display: 'block', flexShrink: 0 }}>
      <circle cx="12" cy="12" r="9" fill="none" stroke="var(--mark-ring, currentColor)" strokeWidth="3.4" />
      <circle cx="12" cy="12" r="3.6" fill="var(--light, #f2b632)" />
    </svg>
  );
}

export default function AppHeader({
  isDark,
  onToggleTheme,
  onOpenDrawer,
  onBack,
  onSearch,
  name,
  plan,
  planCode,
  onOpenPlans,
}: {
  /** The signed-in person's name, and their plan (Individual / Family / Business) once the backend has said. */
  name?: string;
  plan?: string;
  planCode?: string | null;
  onOpenPlans?: () => void;
  isDark: boolean;
  onToggleTheme: () => void;
  onOpenDrawer: () => void;
  onBack: () => void;
  /** Opens search everywhere (also Ctrl+K). */
  onSearch?: () => void;
}) {
  return (
    <header className="oli-header">
      <button className="oli-brand" onClick={onBack} title="Home" aria-label="Home">
        <OliMark />
        <span className="oli-logo">Oli</span>
      </button>

      {onSearch && (
        <button className="oli-search-launch" onClick={onSearch} title="Search (Ctrl+K)" aria-label="Search" data-testid="header-search">
          <Icon name="search" size={17} />
          <span className="oli-search-launch-text">Search people, files and schedules</span>
          <kbd>Ctrl K</kbd>
        </button>
      )}

      <div className="oli-header-right">
        <button className="oli-header-btn" onClick={onToggleTheme} title={isDark ? 'Light theme' : 'Dark theme'} aria-label="Toggle theme">
          <Icon name={isDark ? 'sun' : 'moon'} size={18} strokeWidth={1.8} />
        </button>
        {name && (
          <button className="oli-user-chip" onClick={onOpenPlans} title={plan ? `${name} · ${plan} plan` : name} aria-label={plan ? `${name}, ${plan} plan` : name} data-testid="user-chip">
            <span className="oli-user-initial" aria-hidden="true">{name.slice(0, 1).toUpperCase()}</span>
            <span className="oli-user-name" data-testid="user-chip-name">{name}</span>
            {plan && <span className={`oli-plan-pill plan-${planCode || 'individual'}`} data-testid="user-chip-plan">{plan}</span>}
          </button>
        )}
        <button className="oli-header-btn" onClick={onOpenDrawer} title="Account and settings" aria-label="Open menu">
          <Icon name="menu" size={19} strokeWidth={1.8} />
        </button>
      </div>
    </header>
  );
}
