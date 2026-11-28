import { useEffect, useState } from 'react';
import type { z } from 'zod';
import type { AuditCaseResponse } from '@arbio/contracts';
import { useAuth } from '../../../auth/AuthProvider';
import { errorMessageKey, type LoadStatus } from './use-audit-board';

export type AuditCaseData = z.infer<typeof AuditCaseResponse>;

/** Loads `auditCase` and reloads on demand (after a decision, a conflict, takeover, …). */
export function useAuditCase(caseId: string) {
  const { apiClient } = useAuth();
  const [data, setData] = useState<AuditCaseData | null>(null);
  const [status, setStatus] = useState<LoadStatus>('loading');
  const [errorKey, setErrorKey] = useState<string | null>(null);
  const [token, setToken] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    Promise.resolve()
      .then(() => apiClient.getAuditCase(caseId, controller.signal))
      .then((next) => {
        setData(next);
        setStatus('ready');
        setErrorKey(null);
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setErrorKey(errorMessageKey(err));
        setStatus((s) => (s === 'ready' ? s : 'error'));
      });
    return () => controller.abort();
  }, [apiClient, caseId, token]);

  return { data, status, errorKey, reload: () => setToken((n) => n + 1) };
}
