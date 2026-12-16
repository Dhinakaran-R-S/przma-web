/** The kinds of schedule a person can choose. The backend keeps the kind as `scheduleType` and lists them in `scheduleTypes`. */
export interface ScheduleType {
  value: string;
  label: string;
  icon: string;
}

export const SCHEDULE_TYPES: ScheduleType[] = [
  { value: 'standard', label: 'General', icon: '📅' },
  { value: 'meeting', label: 'Meeting', icon: '👥' },
  { value: 'appointment', label: 'Appointment', icon: '🏥' },
  { value: 'birthday', label: 'Birthday', icon: '🎂' },
  { value: 'anniversary', label: 'Anniversary', icon: '💍' },
  { value: 'travel', label: 'Travel', icon: '✈️' },
  { value: 'task', label: 'Task', icon: '✅' },
  { value: 'personal', label: 'Personal', icon: '🙂' },
  { value: 'class', label: 'Class', icon: '🎓' },
  { value: 'exam', label: 'Exam', icon: '📝' },
  { value: 'reminder', label: 'Reminder', icon: '⏰' },
  { value: 'holiday', label: 'Holiday', icon: '🌴' },
];

/** Older schedules may use these; they still show, they are just not offered for new ones. */
export const LEGACY_TYPES: ScheduleType[] = [
  { value: 'scientific', label: 'Scientific', icon: '🔬' },
  { value: 'astrological', label: 'Astrological', icon: '✨' },
];

export const typeIcon = (value: string | null | undefined): string => [...SCHEDULE_TYPES, ...LEGACY_TYPES].find((t) => t.value === value)?.icon ?? '📅';
export const isKnownType = (value: string | null | undefined): boolean => [...SCHEDULE_TYPES, ...LEGACY_TYPES].some((t) => t.value === value && t.value !== 'standard');

let served: string[] = [];
/** The list the backend answered `scheduleTypes` with. */
export function setBackendTypes(list: (string | null | undefined)[]): void {
  served = list.filter((t): t is string => !!t);
}

/** What the form offers: General, then the backend's kinds in its order ("other" is General). The built-in list until it answers. */
export function scheduleChoices(): ScheduleType[] {
  if (served.length === 0) return SCHEDULE_TYPES;
  const rest = served
    .filter((v) => v !== 'other' && v !== 'standard')
    .map((v) => SCHEDULE_TYPES.find((t) => t.value === v) ?? { value: v, label: v.charAt(0).toUpperCase() + v.slice(1), icon: '📅' });
  return [SCHEDULE_TYPES[0], ...rest];
}

/** The `scheduleType` to store: the backend calls "General" `other`, and does not know the two old science kinds. */
export const toScheduleType = (value: string | null | undefined): string =>
  !value || value === 'standard' || LEGACY_TYPES.some((t) => t.value === value) ? 'other' : value;
