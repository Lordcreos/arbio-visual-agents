import { useParams } from 'react-router';
import { AuditCaseScreen } from '../features/audit/AuditCaseScreen';

export function AuditCasePage() {
  const { id = '' } = useParams();
  return <AuditCaseScreen key={id} caseId={id} />;
}
