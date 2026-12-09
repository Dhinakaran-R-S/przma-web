// Shared hook: works from a React web app and (once one exists) a
// React Native app the same way, since it only touches `react` and
// `urql`'s React bindings — no DOM, no browser-only API. This is the
// actual payoff of the React-for-code-sharing decision: this file
// should need zero changes when a React Native canvas app is built.
//
// Verify `urql`'s useQuery/useMutation/useSubscription hook shapes
// against your installed version — the subscription handler signature
// in particular has changed across urql major versions.
import { useQuery, useMutation, useSubscription } from 'urql';
import { useEffect, useState } from 'react';
import {
  CALENDAR_EVENTS_QUERY,
  CALENDAR_UPDATED_SUBSCRIPTION,
  CREATE_CALENDAR_EVENT_MUTATION,
} from '../graphql/calendar.queries';

export interface CalendarEvent {
  id: string;
  kind: string;
  status: string;
  title: string;
  description?: string;
  startsAt: string;
  endsAt?: string;
  tags: string[];
}

export function useCalendarEvents(circleId: string) {
  const [events, setEvents] = useState<CalendarEvent[]>([]);

  const [initialResult] = useQuery({
    query: CALENDAR_EVENTS_QUERY,
    variables: { circleId },
  });

  useEffect(() => {
    if (initialResult.data?.calendarEvents) {
      setEvents(initialResult.data.calendarEvents);
    }
  }, [initialResult.data]);

  useSubscription({ query: CALENDAR_UPDATED_SUBSCRIPTION, variables: { circleId } }, (_prev, result) => {
    const updated: CalendarEvent | undefined = result?.calendarUpdated;
    if (updated) {
      setEvents((current) => [...current.filter((e) => e.id !== updated.id), updated]);
    }
    return result;
  });

  const [, createEvent] = useMutation(CREATE_CALENDAR_EVENT_MUTATION);

  return {
    events,
    loading: initialResult.fetching,
    error: initialResult.error,
    createEvent: (input: Record<string, unknown>) => createEvent({ input }),
  };
}
