// Calendar-specific GraphQL documents. Plain template strings, no
// framework dependency — unchanged from the previous draft, since
// these never depended on Svelte in the first place. This is exactly
// the part of the frontend that was already shareable.

export const CALENDAR_EVENTS_QUERY = `
  query CalendarEvents($circleId: ID!, $from: DateTime, $to: DateTime) {
    calendarEvents(circleId: $circleId, from: $from, to: $to) {
      id
      kind
      status
      title
      description
      startsAt
      endsAt
      circle { id name visibility }
      attendeeIds
      tags
      agentJob { id status agentType }
    }
  }
`;

export const CALENDAR_UPDATED_SUBSCRIPTION = `
  subscription CalendarUpdated($circleId: ID!) {
    calendarUpdated(circleId: $circleId) {
      id
      kind
      status
      title
      startsAt
      endsAt
    }
  }
`;

export const CREATE_CALENDAR_EVENT_MUTATION = `
  mutation CreateCalendarEvent($input: CreateCalendarEventInput!) {
    createCalendarEvent(input: $input) {
      id
      title
      kind
      status
      startsAt
    }
  }
`;

export const UPDATE_CALENDAR_EVENT_MUTATION = `
  mutation UpdateCalendarEvent($id: ID!, $input: UpdateCalendarEventInput!) {
    updateCalendarEvent(id: $id, input: $input) {
      id
      status
      startsAt
      endsAt
    }
  }
`;

export const TRIGGER_AGENT_JOB_MUTATION = `
  mutation TriggerAgentJob($eventId: ID!, $agentType: String!, $input: String) {
    triggerAgentJob(eventId: $eventId, agentType: $agentType, input: $input) {
      id
      status
      agentType
    }
  }
`;
