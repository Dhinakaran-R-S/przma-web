import Icon from './Icon';

export default function AppHeader({
  isDark,
  onToggleTheme,
  onOpenDrawer,
  onBack,
}: {
  isDark: boolean;
  onToggleTheme: () => void;
  onOpenDrawer: () => void;
  onBack: () => void;
}) {
  return (
    <header className="oli-header">
      <button className="oli-header-btn" onClick={onBack} title="Home" aria-label="Home">
        <Icon name="arrow-left" size={15} />
      </button>

      <span className="oli-logo oli-logo-font">Oli</span>

      <div className="oli-header-right">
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
