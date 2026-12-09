// Canvas-wide activity-stream documents — the same cross-mode template
// described in ARCHITECTURE.md section 4a. Plain strings, no framework
// dependency.

export const RECORD_ACTIVITY_MUTATION = `
  mutation RecordActivity($input: RecordActivityInput!) {
    recordActivity(input: $input) {
      id
      mode
      verb
      objectType
      objectId
      summary
      occurredAt
    }
  }
`;

export const OBJECT_ACTIVITIES_QUERY = `
  query ObjectActivities($objectType: String!, $objectId: ID!) {
    objectActivities(objectType: $objectType, objectId: $objectId) {
      id
      mode
      verb
      summary
      occurredAt
      actorId
    }
  }
`;

export const CANVAS_ACTIVITIES_QUERY = `
  query CanvasActivities($circleId: ID!, $modes: [CanvasMode!]) {
    canvasActivities(circleId: $circleId, modes: $modes) {
      id
      mode
      verb
      objectType
      objectId
      summary
      occurredAt
      actorId
    }
  }
`;

export const CANVAS_ACTIVITY_STREAMED_SUBSCRIPTION = `
  subscription CanvasActivityStreamed($circleId: ID!) {
    canvasActivityStreamed(circleId: $circleId) {
      id
      mode
      verb
      objectType
      objectId
      summary
      occurredAt
      actorId
    }
  }
`;
