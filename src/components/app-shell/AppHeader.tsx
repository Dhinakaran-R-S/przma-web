import Icon from './Icon';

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
  /** The signed-in person's name, and their plan (Basic / Premium / Business) once the backend has said. */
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
      <button className="oli-header-btn" onClick={onBack} title="Home" aria-label="Home">
        <Icon name="home" size={18} />
      </button>

      <span className="oli-logo oli-logo-font">Oli</span>

      <div className="oli-header-right">
        {onSearch && (
          <button className="oli-header-btn" onClick={onSearch} title="Search (Ctrl+K)" aria-label="Search" data-testid="header-search">
            <Icon name="search" size={18} />
          </button>
        )}
        {name && (
          <button className="oli-user-chip" onClick={onOpenPlans} title={plan ? `${name} · ${plan} plan` : name} aria-label={plan ? `${name}, ${plan} plan` : name} data-testid="user-chip">
            <span className="oli-user-initial" aria-hidden="true">{name.slice(0, 1)}</span>
            <span className="oli-user-name" data-testid="user-chip-name">{name}</span>
            {plan && <span className={`oli-plan-pill plan-${planCode || 'individual'}`} data-testid="user-chip-plan">{plan}</span>}
          </button>
        )}
        <button className="oli-header-btn" onClick={onToggleTheme} title="Toggle theme" aria-label="Toggle theme">
          {isDark ? (
            <Icon name="sun" size={20} color="#D4AF37" strokeWidth={2.2} />
          ) : (
            <Icon name="moon" size={20} color="#666" strokeWidth={2.2} />
          )}
        </button>

        <button className="oli-header-btn" onClick={onOpenDrawer} title="Menu" aria-label="Open menu">
          <Icon name="user-tie" size={17} />
        </button>
      </div>
    </header>
  );
}
