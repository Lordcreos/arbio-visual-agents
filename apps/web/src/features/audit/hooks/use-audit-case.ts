import { useEffect, useRef, useState } from 'react';
import type { z } from 'zod';
import type { AuditCaseResponse, Evidence } from '@arbio/contracts';
import { useAuth } from '../../../auth/AuthProvider';
import { parseStoredPhotoEvidenceData } from '../../../lib/media-types';
import { errorMessageKey, type LoadStatus } from './use-audit-board';
import { useAuditEvents } from './use-audit-events';

export type AuditCaseData = z.infer<typeof AuditCaseResponse>;

/** Debounce window when live events arrive in bursts for this case. */
const REFETCH_DEBOUNCE_MS = 350;
/** Poll cadence while any photo attachment still has `analysisStatus === 'pending'`. */
export const PENDING_ANALYSIS_POLL_MS = 2500;
/** Safety cap so a permanently stalled vision job never polls forever (~60 s). */
const MAX_PENDING_ANALYSIS_POLLS = 24;

/** True when any photo evidence item on the case is still awaiting AI visual analysis. */
export function hasPendingPhotoAnalysis(evidence: readonly Evidence[] | undefined): boolean {
  if (!evidence || evidence.length === 0) return false;
  for (const record of evidence) {
    if (record.kind !== 'photo') continue;
    const parsed = parseStoredPhotoEvidenceData(record.data);
    if (parsed?.analysisStatus === 'pending') return true;
  }
  return false;
}

/**
 * Loads `auditCase`, refreshes live when new case events arrive on the audit feed, and polls
 * cleanly while any photo attachment analysis is pending (stopping automatically once done, D-08).
 */
export function useAuditCase(caseId: string) {
  const { apiClient } = useAuth();
  const [data, setData] = useState<AuditCaseData | null>(null);
  const [status, setStatus] = useState<LoadStatus>('loading');
  const [errorKey, setErrorKey] = useState<string | null>(null);
  const [token, setToken] = useState(0);
  const [feedAfterSeq, setFeedAfterSeq] = useState<number | null>(null);
  const lastCaseEventSeqRef = useRef(0);
  const pollCountRef = useRef(0);

  const canSubscribeFeed = typeof apiClient.getAuditEvents === 'function';
  const feed = useAuditEvents(canSubscribeFeed && status === 'ready' ? feedAfterSeq : null);

  // Reset state cleanly when navigating to a different case.
  useEffect(() => {
    setData(null);
    setStatus('loading');
    setErrorKey(null);
    setFeedAfterSeq(null);
    lastCaseEventSeqRef.current = 0;
    pollCountRef.current = 0;
  }, [caseId]);

  useEffect(() => {
    const controller = new AbortController();
    Promise.resolve()
      .then(() => apiClient.getAuditCase(caseId, controller.signal))
      .then((next) => {
        setData(next);
        setStatus('ready');
        setErrorKey(null);
        const maxSeq = next.events.reduce((max, ev) => Math.max(max, ev.seq), 0);
        lastCaseEventSeqRef.current = Math.max(lastCaseEventSeqRef.current, maxSeq);
        setFeedAfterSeq((prev) => prev ?? maxSeq);
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setErrorKey(errorMessageKey(err));
        setStatus((s) => (s === 'ready' ? s : 'error'));
      });
    return () => controller.abort();
  }, [apiClient, caseId, token]);

  // Trigger a debounced silent refetch whenever a new live event arrives for this case.
  useEffect(() => {
    if (status !== 'ready') return;
    let newestForCase = lastCaseEventSeqRef.current;
    for (const ev of feed.items) {
      if (ev.caseId === caseId && ev.seq > newestForCase) {
        newestForCase = ev.seq;
      }
    }
    if (newestForCase <= lastCaseEventSeqRef.current) return;
    lastCaseEventSeqRef.current = newestForCase;
    const timer = setTimeout(() => setToken((n) => n + 1), REFETCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [caseId, feed.items, status]);

  // Poll while any photo evidence analysis is still pending, stopping automatically once settled.
  const pendingPhotoAnalysis = status === 'ready' && hasPendingPhotoAnalysis(data?.evidence);
  useEffect(() => {
    if (!pendingPhotoAnalysis) {
      pollCountRef.current = 0;
      return;
    }
    if (pollCountRef.current >= MAX_PENDING_ANALYSIS_POLLS) return;
    const timer = setInterval(() => {
      pollCountRef.current += 1;
      if (pollCountRef.current > MAX_PENDING_ANALYSIS_POLLS) {
        clearInterval(timer);
        return;
      }
      setToken((n) => n + 1);
    }, PENDING_ANALYSIS_POLL_MS);
    return () => clearInterval(timer);
  }, [pendingPhotoAnalysis]);

  return { data, status, errorKey, reload: () => setToken((n) => n + 1) };
}
