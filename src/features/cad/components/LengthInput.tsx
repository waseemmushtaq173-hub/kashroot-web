'use client';

import { useRef, useState } from 'react';

import { formatNumber, parseAmount, parseAngle, parseLength, type AmountRules, type LengthRules, type Millimetres } from '@/features/cad/types/units';
import { cx } from '@/features/cad/utils/cx';

type Parsed = { ok: true; value: number } | { ok: false; error: string };

interface NumericProps {
  id: string;
  label: string;
  value: number;
  onCommit: (value: number) => void;
  parse: (text: string) => Parsed;
  unit: string;
  hint?: string;
  /** Told whenever the field turns invalid (a typed value was refused) or valid again. */
  onValidityChange?: (valid: boolean) => void;
}

/**
 * A number field with a unit. The value is applied on Enter or when the
 * field loses focus, and only if it passes the checks. Escape puts the last
 * good value back.
 */
function NumericInput({ id, label, value, onCommit, parse, unit, hint, onValidityChange }: NumericProps) {
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setErrorState] = useState<string | null>(null);
  // Escape blurs the field; this stops that blur from applying the text Escape just threw away.
  const discarding = useRef(false);
  const shown = draft ?? formatNumber(value);
  const describedBy = error ? `${id}-error` : hint ? `${id}-hint` : undefined;

  const setError = (message: string | null) => {
    setErrorState(message);
    onValidityChange?.(message === null);
  };

  const commit = () => {
    if (discarding.current) {
      discarding.current = false;
      return;
    }
    if (draft === null) return;
    const result = parse(draft);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    setError(null);
    setDraft(null);
    onCommit(result.value);
  };

  return (
    <div className="space-y-1">
      <label htmlFor={id} className="block text-xs font-medium text-ink">
        {label}
      </label>
      <div className="relative">
        <input
          id={id}
          type="text"
          inputMode="decimal"
          autoComplete="off"
          spellCheck={false}
          value={shown}
          aria-invalid={error ? true : undefined}
          aria-describedby={describedBy}
          onChange={(e) => {
            setDraft(e.target.value);
            if (error !== null) setError(null);
          }}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              commit();
            } else if (e.key === 'Escape') {
              discarding.current = true;
              setDraft(null);
              if (error !== null) setError(null);
              e.currentTarget.blur();
            }
          }}
          className={cx(
            'block w-full rounded-md border bg-white py-1.5 pl-2.5 pr-10 font-mono text-sm tabular-nums text-ink focus:outline-none focus:ring-2',
            error ? 'border-red-500 focus:ring-red-200' : 'border-forest-line focus:border-forest focus:ring-forest/20',
          )}
        />
        <span className="pointer-events-none absolute inset-y-0 right-2.5 flex items-center text-xs text-ink-soft">{unit}</span>
      </div>
      {error ? (
        <p id={`${id}-error`} role="alert" className="text-xs text-red-700">
          {error}
        </p>
      ) : hint ? (
        <p id={`${id}-hint`} className="text-xs text-ink-soft">
          {hint}
        </p>
      ) : null}
    </div>
  );
}

interface LengthProps {
  id: string;
  label: string;
  valueMm: Millimetres;
  onCommit: (mm: Millimetres) => void;
  rules?: LengthRules;
  hint?: string;
  onValidityChange?: (valid: boolean) => void;
}

/** A length in millimetres. Accepts "12000", "12,000", "12 m" or "250 cm". */
export function LengthInput({ valueMm, rules, ...rest }: LengthProps) {
  return (
    <NumericInput
      {...rest}
      value={valueMm}
      unit="mm"
      parse={(text) => {
        const r = parseLength(text, rules);
        return r.ok ? { ok: true, value: r.mm } : r;
      }}
    />
  );
}

interface AngleProps {
  id: string;
  label: string;
  valueDeg: number;
  onCommit: (deg: number) => void;
  minDeg?: number;
  maxDeg?: number;
  hint?: string;
  onValidityChange?: (valid: boolean) => void;
}

/** An angle in degrees. Accepts "90", "-45" or "22.5°". */
export function AngleInput({ valueDeg, minDeg, maxDeg, ...rest }: AngleProps) {
  return (
    <NumericInput
      {...rest}
      value={valueDeg}
      unit="°"
      parse={(text) => {
        const r = parseAngle(text, minDeg, maxDeg);
        return r.ok ? { ok: true, value: r.deg } : r;
      }}
    />
  );
}

interface AmountProps {
  id: string;
  label: string;
  value: number;
  onCommit: (value: number) => void;
  rules: AmountRules;
  /** Shown after the number: "bins", "kg". */
  unit: string;
  hint?: string;
  onValidityChange?: (valid: boolean) => void;
}

/** A count or a weight: "6", "1,200", "350 kg". */
export function AmountInput({ rules, ...rest }: AmountProps) {
  return <NumericInput {...rest} parse={(text) => parseAmount(text, rules)} />;
}
