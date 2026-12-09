/**
 * In-memory mock of the circle/commons GraphQL surface — the ONLY place
 * GraphQL is used in this app. `core` never calls this; it has no local
 * GraphQL execution path at all, by design — reads and writes for your
 * own data go straight through pzdb, no indirection. Same honesty rule
 * as mock-pzdb: a TEST DOUBLE for exercising real HTTP round trips, not
 * a real GraphQL engine.
 *
 * Dispatches on `operationName` rather than parsing the query AST — a
 * real server-side resolver would parse the full query; this mock
 * doesn't need to, since callers here always ask for the same fixed
 * field set per operation.
 *
 * State lives in a module-level Map — resets on dev-server restart.
 */
import { NextRequest, NextResponse } from "next/server";

interface MockFile {
  id: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
  contentCas: string;
  synced: boolean;
  owner: { did: string; nickname: string | null };
}

interface MockItem {
  id: string;
  space: "CIRCLE" | "COMMONS";
  circleId: string | null;
  fileId: string;
  x: number;
  y: number;
  width: number;
  height: number;
  trimStart: number | null;
  trimEnd: number | null;
  updatedAt: string;
}

const files = new Map<string, MockFile>([
  [
    "mock-file-1",
    {
      id: "mock-file-1",
      name: "team-offsite.jpg",
      mimeType: "image/jpeg",
      sizeBytes: 2_400_000,
      contentCas: "cas:mock1111111111111111111111111111111111111111111111111111111111",
      synced: true,
      owner: { did: "did:przma:alice", nickname: "alice" },
    },
  ],
]);

const items = new Map<string, MockItem>([
  [
    "mock-item-1",
    {
      id: "mock-item-1",
      space: "CIRCLE",
      circleId: "team-alpha",
      fileId: "mock-file-1",
      x: 60,
      y: 60,
      width: 200,
      height: 200,
      trimStart: null,
      trimEnd: null,
      updatedAt: new Date().toISOString(),
    },
  ],
]);

function toGqlItem(item: MockItem) {
  const file = files.get(item.fileId);
  return {
    id: item.id,
    space: item.space,
    x: item.x,
    y: item.y,
    width: item.width,
    height: item.height,
    trimStart: item.trimStart,
    trimEnd: item.trimEnd,
    updatedAt: item.updatedAt,
    file: file ? { ...file } : null,
  };
}

export async function POST(req: NextRequest) {
  const body = (await req.json()) as {
    operationName?: string;
    variables?: Record<string, unknown>;
  };
  const op = body.operationName;
  const vars = body.variables ?? {};

  try {
    switch (op) {
      case "Board":
      case "Canvas": {
        const space = vars.space as string;
        const circleId = (vars.circleId as string | null) ?? null;
        const result = Array.from(items.values())
          .filter((i) => i.space === space && (circleId === null || i.circleId === circleId))
          .map(toGqlItem);
        return NextResponse.json({ data: { canvas: result } });
      }

      case "PlaceItem": {
        const fileId = vars.fileId as string;
        if (!files.has(fileId)) {
          return NextResponse.json({ errors: [{ message: `unknown fileId "${fileId}"` }] });
        }
        const id = crypto.randomUUID();
        const item: MockItem = {
          id,
          space: (vars.space as "CIRCLE" | "COMMONS") ?? "CIRCLE",
          circleId: (vars.circleId as string | null) ?? null,
          fileId,
          x: vars.x as number,
          y: vars.y as number,
          width: (vars.width as number) ?? 200,
          height: (vars.height as number) ?? 200,
          trimStart: null,
          trimEnd: null,
          updatedAt: new Date().toISOString(),
        };
        items.set(id, item);
        return NextResponse.json({ data: { placeItem: toGqlItem(item) } });
      }

      case "MoveItem": {
        const id = vars.id as string;
        const item = items.get(id);
        if (!item) return NextResponse.json({ errors: [{ message: "not_found" }] });
        item.x = vars.x as number;
        item.y = vars.y as number;
        item.updatedAt = new Date().toISOString();
        return NextResponse.json({ data: { moveItem: toGqlItem(item) } });
      }

      case "RemoveItem": {
        const id = vars.id as string;
        const removed = items.delete(id);
        return NextResponse.json({ data: { removeItem: removed } });
      }

      default:
        return NextResponse.json(
          { errors: [{ message: `mock-graphql: unknown operationName "${op}"` }] },
          { status: 200 }
        );
    }
  } catch (e) {
    return NextResponse.json(
      { errors: [{ message: e instanceof Error ? e.message : String(e) }] },
      { status: 200 }
    );
  }
}
