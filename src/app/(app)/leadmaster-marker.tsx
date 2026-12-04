import { Badge, type BadgeTone } from "@/components/ui/badge";
import {
  activityText,
  activityTone,
  type ActivityTone,
  type LeadMasterActivity,
} from "@/modules/access-route/leadmaster-activity";

const TONE: Record<ActivityTone, BadgeTone> = { active: "info", won: "success", lost: "neutral" };

function entered(value: string): string {
  return new Date(value).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "America/New_York" });
}

/** Shows that this phone number is already a record in AllSeason's LeadMaster CRM. */
export function LeadMasterMarker({ activity }: { activity: LeadMasterActivity | null }) {
  if (!activity) return null;
  const detail = [activity.campaign ? `Campaign ${activity.campaign}` : null, `entered ${entered(activity.enteredAt)}`]
    .filter(Boolean)
    .join(", ");
  return (
    <span className="mt-1 inline-flex" title={`LeadMaster: ${detail}`} data-testid="leadmaster-marker">
      <Badge tone={TONE[activityTone(activity)]}>{activityText(activity)}</Badge>
    </span>
  );
}
