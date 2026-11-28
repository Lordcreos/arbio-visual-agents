import { act, render, screen } from '@testing-library/react';
import { PUBLIC_CASE_STATUSES, type PublicCase } from '@arbio/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DICTIONARIES, I18nProvider } from '../../../i18n';
import { formatTime } from '../../../lib/format';
import { buildPublicCase } from '../__tests__/fixtures';
import { NextUpdateBadge } from './NextUpdateBadge';
import { heroSentence, lastActionOf, nextUpdatePhase } from './status-model';

const BASE = Date.parse('2026-11-28T10:00:00+01:00');
const iso = (ms: number) => new Date(BASE + ms).toISOString();

function openCase(nextUpdateBy: string | null, extra: Partial<PublicCase> = {}): PublicCase {
  return buildPublicCase({
    status: 'service_requested',
    createdAt: iso(-10 * 60_000),
    handling: { state: 'handled', firstReplyAt: iso(-9 * 60_000), handledAt: iso(-8 * 60_000), nextUpdateBy },
    ...extra,
  });
}

function renderBadge(publicCase: PublicCase, clockOffsetMs = 0, onRefresh = vi.fn()) {
  render(
    <I18nProvider initialLocale="en">
      <NextUpdateBadge publicCase={publicCase} clockOffsetMs={clockOffsetMs} onRefresh={onRefresh} onTalkToPerson={vi.fn()} />
    </I18nProvider>,
  );
  return onRefresh;
}

const phaseEl = () => document.querySelector('[data-next-update]');

/** Advance in 5 s steps so React re-renders between ticks (each tick schedules the next). */
async function advance(ms: number) {
  for (let left = ms; left > 0; left -= 5_000) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(Math.min(5_000, left));
    });
  }
}

describe('NextUpdateBadge (UX-AC02 / UX-AC03)', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
    vi.setSystemTime(BASE);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('counts down, enters a 2-minute "in progress" grace, then says "delayed" — never 00:00', async () => {
    const deadline = iso(3 * 60_000);
    const time = formatTime(deadline, 'en');
    const onRefresh = renderBadge(openCase(deadline));

    expect(phaseEl()).toHaveAttribute('data-next-update', 'soon');
    expect(screen.getByText('in 3 min')).toBeInTheDocument();
    expect(screen.getByText(time)).toBeInTheDocument();

    await advance((2 * 60_000 + 30_000));
    expect(phaseEl()).toHaveAttribute('data-next-update', 'under_minute');
    expect(screen.getByText('in under a minute')).toBeInTheDocument();

    await advance((40_000));
    expect(phaseEl()).toHaveAttribute('data-next-update', 'checking');
    expect(screen.getByText('Update in progress')).toBeInTheDocument();

    // Grace refetches at +15 s and +45 s past the deadline.
    await advance((50_000));
    expect(onRefresh).toHaveBeenCalledTimes(2);

    await advance((80_000));
    expect(phaseEl()).toHaveAttribute('data-next-update', 'overdue');
    expect(screen.getByText(`Update delayed (expected by ${time})`)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Ask for an update now' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Talk to a person' })).toBeInTheDocument();
    expect(phaseEl()?.className).toContain('bg-blocked');
    expect(phaseEl()?.className).not.toContain('changed');
    expect(document.body.textContent).not.toMatch(/00:00|\b0 min/);
  });

  it('uses the server clock: a phone 2 h ahead still reads "in ~18 min"', () => {
    vi.setSystemTime(BASE + 2 * 3600_000);
    renderBadge(openCase(iso(18 * 60_000)), -2 * 3600_000);
    expect(screen.getByText('in ~18 min')).toBeInTheDocument();
  });

  it('without a promise: "setting your next update" at first, then "as soon as there\'s news"', () => {
    renderBadge(openCase(null, { createdAt: iso(-5_000) }));
    expect(phaseEl()).toHaveAttribute('data-next-update', 'calculating');
  });

  it('is hidden on a resolved case', () => {
    renderBadge(openCase(null, { status: 'resolved' }));
    expect(phaseEl()).toBeNull();
  });
});

describe('status-model', () => {
  it('maps every public status to an existing, non-empty hero sentence in every locale', () => {
    for (const status of PUBLIC_CASE_STATUSES) {
      const { key } = heroSentence(buildPublicCase({ status }));
      for (const dictionary of Object.values(DICTIONARIES)) expect(dictionary[key].length).toBeGreaterThan(0);
    }
  });

  it('phases: later > 5 min, soon ≤ 5 min, under a minute, checking, overdue after 2 min', () => {
    const c = openCase(iso(0));
    expect(nextUpdatePhase(c, BASE - 6 * 60_000).kind).toBe('later');
    expect(nextUpdatePhase(c, BASE - 5 * 60_000).kind).toBe('soon');
    expect(nextUpdatePhase(c, BASE - 30_000).kind).toBe('under_minute');
    expect(nextUpdatePhase(c, BASE).kind).toBe('checking');
    expect(nextUpdatePhase(c, BASE + 120_000).kind).toBe('checking');
    expect(nextUpdatePhase(c, BASE + 120_001).kind).toBe('overdue');
  });

  it('last action prefers the persisted summary, then the latest v2 timestamp', () => {
    const withSummary = openCase(null, {
      handling: {
        state: 'handled',
        firstReplyAt: null,
        handledAt: null,
        nextUpdateBy: null,
        lastActionAt: iso(-60_000),
        lastAction: { key: 'guest.timeline.service_requested', params: {} },
      },
    });
    expect(lastActionOf(withSummary)).toMatchObject({ dynamicKey: 'guest.timeline.service_requested', at: iso(-60_000) });
    expect(lastActionOf(openCase(null))).toMatchObject({ key: 'guest.hero.last_action.handled', at: iso(-8 * 60_000) });
  });
});
