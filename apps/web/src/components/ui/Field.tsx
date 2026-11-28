import { useId, type ReactNode } from 'react';
import { cn } from '../../lib/cn';

const CONTROL_CLASSES =
  'w-full rounded-xl border border-border-strong/85 bg-surface-raised px-4 text-base text-text placeholder:text-text-subtle transition-[border-color,background-color,box-shadow] duration-150 ease-standard hover:border-border-strong focus:border-focus disabled:cursor-not-allowed disabled:opacity-55';

export interface TextFieldProps {
  readonly label: ReactNode;
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly hint?: ReactNode;
  readonly error?: ReactNode;
  readonly placeholder?: string;
  readonly maxLength?: number;
  readonly disabled?: boolean;
  /** Textarea when true (default), single-line input otherwise. */
  readonly multiline?: boolean;
  readonly rows?: number;
  readonly className?: string;
  readonly name?: string;
}

/** Labelled text input / textarea. Inputs never below 16px (no iOS zoom) and ≥ 48px tall. */
export function TextField({
  label,
  value,
  onChange,
  hint,
  error,
  placeholder,
  maxLength,
  disabled,
  multiline = true,
  rows = 3,
  className,
  name,
}: TextFieldProps) {
  const id = useId();
  const hintId = hint ? `${id}-hint` : undefined;
  const errorId = error ? `${id}-error` : undefined;
  const describedBy = [hintId, errorId].filter(Boolean).join(' ') || undefined;
  const shared = {
    id,
    name,
    value,
    placeholder,
    maxLength,
    disabled,
    'aria-invalid': error ? true : undefined,
    'aria-describedby': describedBy,
  } as const;

  return (
    <div className={cn('flex flex-col gap-1.5', className)}>
      <label htmlFor={id} className="text-sm font-medium tracking-[-0.01em] text-text">
        {label}
      </label>
      {hint && (
        <p id={hintId} className="text-sm leading-snug text-text-muted">
          {hint}
        </p>
      )}
      {multiline ? (
        <textarea
          {...shared}
          rows={rows}
          onChange={(event) => onChange(event.target.value)}
          className={cn(CONTROL_CLASSES, 'min-h-24 resize-y py-3 leading-normal')}
        />
      ) : (
        <input
          {...shared}
          type="text"
          autoComplete="off"
          onChange={(event) => onChange(event.target.value)}
          className={cn(CONTROL_CLASSES, 'min-h-12')}
        />
      )}
      {error && (
        <p id={errorId} role="alert" className="text-sm font-medium text-changed-text">
          {error}
        </p>
      )}
    </div>
  );
}
