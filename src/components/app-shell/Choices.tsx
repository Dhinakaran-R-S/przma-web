'use client';

/**
 * Options shown side by side as tappable boxes with a tick, in place of drop-down lists. Underneath they are ordinary
 * radio buttons (one answer) or checkboxes (several), so the keyboard and screen readers work as usual.
 */
import { useId } from 'react';

export interface Choice {
  value: string;
  label: string;
  icon?: string;
  /** A small colored dot, e.g. the calendar's color. */
  dot?: string;
}

interface Common {
  label: string;
  options: Choice[];
  disabled?: boolean;
  testId?: string;
  /** Keeps the label for screen readers only. */
  hideLabel?: boolean;
  /** Smaller, for a row in a list. */
  compact?: boolean;
  /** One joined bar with the chosen option lit, instead of separate boxes with ticks. Single answer only. */
  segmented?: boolean;
}

type Props = Common & ({ multiple?: false; value: string; onChange: (value: string) => void } | { multiple: true; value: string[]; onChange: (value: string[]) => void });

export default function Choices(props: Props) {
  const name = useId();
  const { label, options, disabled, testId, hideLabel, compact, segmented } = props;
  const picked = (v: string) => (props.multiple ? props.value.includes(v) : props.value === v);
  const pick = (v: string) => {
    if (props.multiple) props.onChange(props.value.includes(v) ? props.value.filter((x) => x !== v) : [...props.value, v]);
    else props.onChange(v);
  };

  return (
    <fieldset className={`cal-choices${compact ? ' is-compact' : ''}${segmented ? ' is-segmented' : ''}`} disabled={disabled} data-testid={testId}>
      <legend className={hideLabel ? 'cal-sr-only' : undefined}>{label}</legend>
      <div className="cal-choice-list">
        {options.map((o) => (
          <label key={o.value} className={`cal-choice${picked(o.value) ? ' is-on' : ''}`}>
            <input type={props.multiple ? 'checkbox' : 'radio'} name={name} value={o.value} checked={picked(o.value)} onChange={() => pick(o.value)} />
            <span className="cal-choice-tick" aria-hidden="true">✓</span>
            {o.dot && <span className="cal-choice-dot" style={{ background: o.dot }} aria-hidden="true" />}
            {o.icon && <span aria-hidden="true">{o.icon}</span>}
            <span>{o.label}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}
