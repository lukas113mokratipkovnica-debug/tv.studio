import { IncidentQueue } from './IncidentQueue';
import { LiveCard } from './LiveCard';
import { PanelShell } from './PanelShell';

/**
 * Moderator Panel: live viewer counts and the playback report queue. The server only
 * returns the fields a moderator needs and refuses every owner route.
 */
export default function ModeratorApp() {
  return (
    <PanelShell role="moderator" title="Moderator Panel">
      {() => (
        <div className="panel-grid panel-grid--moderator" data-testid="moderator-panel">
          <LiveCard />
          <IncidentQueue role="moderator" />
        </div>
      )}
    </PanelShell>
  );
}
