import Icon, { IconName } from './Icon';

export type DrawerAction =
  | 'profile' | 'subscription' | 'billing'
  | 'raise-query' | 'help'
  | 'settings' | 'notifications' | 'search';

const SECTIONS: { title: string; items: { icon: IconName; title: string; action: DrawerAction }[] }[] = [
  {
    title: 'ACCOUNT',
    items: [
      { icon: 'user', title: 'Profile', action: 'profile' },
      { icon: 'crown', title: 'Plans', action: 'subscription' },
      { icon: 'sack-dollar', title: 'Billing History', action: 'billing' },
    ],
  },
  {
    title: 'SUPPORT',
    items: [
      { icon: 'circle-question', title: 'Raise Query', action: 'raise-query' },
      { icon: 'headset', title: 'Help Center', action: 'help' },
    ],
  },
  {
    title: 'APP',
    items: [
      { icon: 'book-open', title: 'Search', action: 'search' },
      { icon: 'gear', title: 'Settings', action: 'settings' },
      { icon: 'bell', title: 'Notifications', action: 'notifications' },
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
    <div className={`oli-drawer-root${open ? ' open' : ''}`}>
      <div className="oli-drawer-overlay" onClick={onClose} />

      <aside className="oli-drawer">
        {/* Profile header */}
        <div className="oli-drawer-profile">
          <div className="oli-avatar">
            <Icon name="user" size={32} color="#D4AF37" />
          </div>
          <span className="oli-drawer-name">{nickname || 'User'}</span>
          <span className="oli-drawer-member">
            <Icon name="crown" size={14} color="#D4AF37" />
            {plan ? `${plan} plan` : 'Member'}
          </span>
          <span className="oli-drawer-email">{email || '—'}</span>
        </div>

        {/* Sections */}
        {SECTIONS.map((section) => (
          <div key={section.title}>
            <div className="oli-drawer-section">
              <span className="oli-drawer-section-text">{section.title}</span>
            </div>
            {section.items.map((item) => (
              <button
                key={item.title}
                className="oli-drawer-item"
                onClick={() => { onClose(); onAction(item.action); }}
              >
                <span className="oli-drawer-item-icon">
                  <Icon name={item.icon} size={14} color="#D4AF37" />
                </span>
                <span className="oli-drawer-item-title">{item.title}</span>
              </button>
            ))}
          </div>
        ))}

        {/* Sign out */}
        <div className="oli-drawer-section" style={{ marginTop: 28 }}>
          <span className="oli-drawer-section-text">SESSION</span>
        </div>
        <button className="oli-drawer-item" onClick={() => { onClose(); onLogout(); }}>
          <span className="oli-drawer-item-icon">
            <Icon name="logout" size={14} color="#e06666" />
          </span>
          <span className="oli-drawer-item-title" style={{ color: '#e06666' }}>Sign out</span>
        </button>
      </aside>
    </div>
  );
}
