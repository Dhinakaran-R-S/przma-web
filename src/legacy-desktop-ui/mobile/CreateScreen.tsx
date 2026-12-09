import Icon, { IconName } from './Icon';

const ACTIONS: { key: string; icon: IconName; title: string; desc: string }[] = [
  { key: 'upload', icon: 'upload', title: 'Upload to Vault', desc: 'Add files to your private, encrypted Core vault' },
  { key: 'circle', icon: 'users', title: 'New Circle', desc: 'Start a group to collaborate and share' },
  { key: 'commons', icon: 'globe', title: 'Publish to Commons', desc: 'Share a file publicly with everyone' },
  { key: 'chat', icon: 'comments', title: 'Share & Send', desc: 'Send a file to someone via your outbox' },
];

export default function CreateScreen({
  onAction,
}: {
  onAction: (key: string) => void;
}) {
  return (
    <div className="oli-content-inner">
      <div className="oli-screen-head">
        <h1>Create</h1>
        <p>Add something new to your sovereign space</p>
      </div>

      <div className="oli-create-grid">
        {ACTIONS.map((a) => (
          <button key={a.key} className="oli-create-card" onClick={() => onAction(a.key)}>
            <span className="oli-create-icon"><Icon name={a.icon} size={22} /></span>
            <span className="oli-create-title">{a.title}</span>
            <span className="oli-create-desc">{a.desc}</span>
          </button>
        ))}
      </div>
    </div>
  );
}
