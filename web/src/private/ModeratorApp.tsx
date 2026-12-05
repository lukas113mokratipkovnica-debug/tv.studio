import { IncidentQueue } from './IncidentQueue';
import { LiveCard } from './LiveCard';
import { PanelShell } from './PanelShell';
import { SyncHealthCard } from './syncShared';

/**
 * Moderator Panel: live viewer counts, the playback report queue, and read-only Catalog
 * Sync health with "flag a mismatch". The server only
 * returns the fields a moderator needs and refuses every owner route.
 */
export default function ModeratorApp() {
  return (
    <PanelShell role="moderator" title="Moderator Panel">
      {() => (
        <div className="panel-grid panel-grid--moderator" data-testid="moderator-panel">
          <LiveCard />
          <IncidentQueue role="moderator" />
          <SyncHealthCard />
        </div>
      )}
    </PanelShell>
  );
}
