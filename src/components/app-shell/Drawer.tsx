import Icon, { IconName } from './Icon';

export type DrawerAction =
  | 'profile' | 'subscription' | 'billing'
  | 'raise-query' | 'help'
  | 'settings' | 'notifications' | 'search';

const SECTIONS: { title: string; items: { icon: IconName; title: string; action: DrawerAction }[] }[] = [
  {
    title: 'Account',
    items: [
      { icon: 'user', title: 'Profile', action: 'profile' },
      { icon: 'crown', title: 'Plans and payments', action: 'subscription' },
    ],
  },
  {
    title: 'App',
    items: [
      { icon: 'gear', title: 'Settings', action: 'settings' },
      { icon: 'bell', title: 'Notifications', action: 'notifications' },
      { icon: 'search', title: 'Search', action: 'search' },
    ],
  },
];

export default function Drawer({
  open,
  onClose,
  onAction,
  onLogout,
  nickname,
  email,
  plan,
}: {
  open: boolean;
  onClose: () => void;
  onAction: (action: DrawerAction) => void;
  onLogout: () => void;
  nickname: string;
  email: string;
  /** Basic / Premium / Business, once known. */
  plan?: string;
}) {
  return (
    <div className={`oli-drawer-root${open ? ' open' : ''}`} aria-hidden={!open}>
      <div className="oli-drawer-overlay" onClick={onClose} />

      <aside className="oli-drawer" aria-label="Account and settings">
        <div className="oli-drawer-profile">
          <span className="oli-avatar" aria-hidden="true">{(nickname || 'U').slice(0, 1).toUpperCase()}</span>
          <span className="oli-drawer-who">
            <span className="oli-drawer-name">{nickname || 'User'}</span>
            <span className="oli-drawer-member">{plan ? `${plan} plan` : 'Member'}</span>
            {email && <span className="oli-drawer-email">{email}</span>}
          </span>
          <button type="button" className="oli-header-btn" onClick={onClose} aria-label="Close menu"><Icon name="x" size={18} /></button>
        </div>

        {SECTIONS.map((section) => (
          <div key={section.title} className="oli-drawer-group">
            <div className="oli-drawer-section">{section.title}</div>
            {section.items.map((item) => (
              <button key={item.title} className="oli-drawer-item" onClick={() => { onClose(); onAction(item.action); }}>
                <Icon name={item.icon} size={18} strokeWidth={1.8} />
                <span>{item.title}</span>
              </button>
            ))}
          </div>
        ))}

        <div className="oli-drawer-group">
          <button className="oli-drawer-item danger" onClick={() => { onClose(); onLogout(); }}>
            <Icon name="logout" size={18} strokeWidth={1.8} />
            <span>Sign out</span>
          </button>
        </div>
      </aside>
    </div>
  );
}
