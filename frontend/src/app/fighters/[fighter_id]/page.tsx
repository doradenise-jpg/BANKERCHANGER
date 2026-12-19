// ============================================================
// BANKERCHANGER — Fighter Profile Page (/fighters/[fighter_id])
// ============================================================

import { ErrorBoundary } from '../../../components/ui/ErrorBoundary';
import { FighterProfileContent } from './FighterProfileContent';

interface FighterProfilePageProps {
  params: { fighter_id: string };
}

export default function FighterProfilePage({ params }: FighterProfilePageProps): JSX.Element {
  return (
    <ErrorBoundary>
      <FighterProfileContent fighter_id={params.fighter_id} />
    </ErrorBoundary>
  );
}
