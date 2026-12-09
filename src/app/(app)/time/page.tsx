import Placeholder from '@/components/app-shell/Placeholder';

// Matches the real desktop app exactly — App.tsx's own case 'time' also just
// renders a "coming soon" Placeholder (confirmed by reading it directly).
// Nothing to port here, this isn't a gap.
export default function TimeRoute() {
  return <Placeholder icon="clock" title="Time" subtitle="Rituals, reminders & scheduling — coming soon." />;
}
