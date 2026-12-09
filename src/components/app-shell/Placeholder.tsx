import Icon, { IconName } from './Icon';

export default function Placeholder({
  icon,
  title,
  subtitle,
}: {
  icon: IconName;
  title: string;
  subtitle: string;
}) {
  return (
    <div className="oli-content-inner" style={{ flex: 1, display: 'flex' }}>
      <div className="oli-placeholder">
        <span className="oli-ph-icon"><Icon name={icon} size={44} /></span>
        <h2>{title}</h2>
        <p>{subtitle}</p>
      </div>
    </div>
  );
}
