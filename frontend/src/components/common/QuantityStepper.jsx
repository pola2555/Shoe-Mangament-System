import './QuantityStepper.css';

/**
 * A quantity you can tap instead of type.
 *
 * Typing is faster for a box of twelve; tapping is faster and far more accurate for
 * the ones and twos, which is most of them, and it never raises the keyboard over the
 * list you are working down. Both are offered, which is why the number field stays.
 *
 * PRESENTATIONAL ON PURPOSE. It hands `onChange` the raw string from the field,
 * exactly as a bare <input> would, and the caller decides what an empty or zero value
 * means — the stock sheet deletes the entry, the box form treats it as incomplete.
 * Teaching this component those rules would mean teaching it both, and they disagree.
 *
 * What it does own is the arithmetic the two shared anyway: step by one, never below
 * `min`, never above `max`, and a minus that is dead at the floor rather than one that
 * goes somewhere invalid and reports it afterwards.
 */
export default function QuantityStepper({
  value,
  onChange,
  min = 0,
  max = 9999,
  addLabel,
  removeLabel,
  inputClassName = '',
  inputTestId,
  required = false,
  compact = false,
}) {
  const parsed = parseInt(value, 10);
  const current = Number.isFinite(parsed) ? parsed : 0;

  const bump = (delta) => {
    const next = Math.min(max, Math.max(min, current + delta));
    onChange(String(next));
  };

  return (
    <span className={`qty-step${compact ? ' qty-step--compact' : ''}`}>
      <button
        type="button"
        className="qty-step__btn"
        disabled={current <= min}
        aria-label={removeLabel}
        onClick={() => bump(-1)}
      >
        −
      </button>
      <input
        type="number"
        // The phone keypad, not the full keyboard. `type=number` alone is
        // inconsistent across Android browsers; inputMode is what actually
        // decides it, and these fields take nothing but digits.
        inputMode="numeric"
        pattern="[0-9]*"
        min={min}
        required={required}
        className={`form-input qty-step__input ${inputClassName}`.trim()}
        data-testid={inputTestId}
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
      <button
        type="button"
        className="qty-step__btn"
        aria-label={addLabel}
        onClick={() => bump(1)}
      >
        +
      </button>
    </span>
  );
}
