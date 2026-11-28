import { useParams } from 'react-router';
import { GuestCaseView } from '../features/guest/case/GuestCaseView';

export function GuestCasePage() {
  const { id = '' } = useParams();
  return <GuestCaseView key={id} caseId={id} />;
}
