// Shared, mode-agnostic activity-stream hooks — see ARCHITECTURE.md
// section 4a. These work for any mode (vault/files/chat/calendar/ai/
// studio) and, like useCalendarEvents, have no DOM dependency so they
// should be directly reusable from a future React Native canvas app.
import { useQuery, useMutation, useSubscription } from 'urql';
import { useEffect, useState } from 'react';
import {
  CANVAS_ACTIVITIES_QUERY,
  CANVAS_ACTIVITY_STREAMED_SUBSCRIPTION,
  OBJECT_ACTIVITIES_QUERY,
  RECORD_ACTIVITY_MUTATION,
} from '../graphql/canvas.queries';

export interface CanvasActivity {
  id: string;
  mode: string;
  verb: string;
  objectType: string;
  objectId: string;
  summary?: string;
  occurredAt: string;
  actorId: string;
}

/** The canvas-wide live feed for a circle, optionally narrowed by mode. */
export function useCanvasActivities(circleId: string, modes?: string[]) {
  const [activities, setActivities] = useState<CanvasActivity[]>([]);

  const [initialResult] = useQuery({
    query: CANVAS_ACTIVITIES_QUERY,
    variables: { circleId, modes },
  });

  useEffect(() => {
    if (initialResult.data?.canvasActivities) {
      setActivities(initialResult.data.canvasActivities);
    }
  }, [initialResult.data]);

  useSubscription(
    { query: CANVAS_ACTIVITY_STREAMED_SUBSCRIPTION, variables: { circleId } },
    (_prev, result) => {
      const incoming: CanvasActivity | undefined = result?.canvasActivityStreamed;
      if (incoming && (!modes || modes.length === 0 || modes.includes(incoming.mode))) {
        setActivities((current) => [incoming, ...current].slice(0, 100));
      }
      return result;
    }
  );

  return { activities, loading: initialResult.fetching, error: initialResult.error };
}

/** The activity trail for one concrete entity — "tied to an event id". */
export function useObjectActivities(objectType: string, objectId: string | null) {
  const [result] = useQuery({
    query: OBJECT_ACTIVITIES_QUERY,
    variables: { objectType, objectId },
    pause: !objectId,
  });

  return {
    activities: (result.data?.objectActivities ?? []) as CanvasActivity[],
    loading: result.fetching,
    error: result.error,
  };
}

/**
 * The generic, mode-agnostic write path — for a mode that doesn't have
 * its own backend resources/resolvers yet (see ARCHITECTURE.md 4a).
 * Once a mode has real server-side resources, prefer having ITS OWN
 * mutations (or, for a LiveView-backed mode like Studio, the LiveView
 * itself — see ARCHITECTURE.md section 12) call
 * PrzmaWeb.CanvasActivity.record/1 directly (as Calendar's resolvers
 * do) rather than routing through this generic mutation from the
 * client.
 */
export function useRecordActivity() {
  const [, recordActivity] = useMutation(RECORD_ACTIVITY_MUTATION);

  return (input: {
    mode: 'VAULT' | 'FILES' | 'CHAT' | 'CALENDAR' | 'AI' | 'STUDIO';
    verb: string;
    objectType: string;
    objectId: string;
    circleId: string;
    canvasSessionId?: string;
    summary?: string;
    payload?: string;
  }) => recordActivity({ input });
}
