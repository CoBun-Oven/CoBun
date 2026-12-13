import {
  FLEET_HTTP_PROTOCOL_VERSION,
  MAX_FLEET_CURSOR_LENGTH,
  MAX_FLEET_HTTP_RESPONSE_BYTES,
  FleetJobCursorSchema,
} from "./FleetHttpProtocol.js";
import {
  FleetJobPositionSchema,
  FleetJobStatusSchema,
  type FleetJobPosition,
  type FleetJobRecord,
  type FleetJobStatus,
} from "./FleetProtocol.js";

const RESPONSE_ENVELOPE_BYTES = Buffer.byteLength(JSON.stringify({
  schemaVersion: FLEET_HTTP_PROTOCOL_VERSION,
  ok: true,
  jobs: [],
  nextCursor: "x".repeat(MAX_FLEET_CURSOR_LENGTH),
}));

/** Identify a page boundary using fields that remain fixed across a job's attempts. */
export function encodeFleetJobCursor(position: FleetJobPosition): string {
  const createdAt = new Date(position.createdAt).toISOString();
  const { id } = position;
  return FleetJobCursorSchema.parse(
    Buffer.from(JSON.stringify({ createdAt, id })).toString("base64url"),
  );
}

export function decodeFleetJobCursor(cursor: string): FleetJobPosition {
  try {
    const token = FleetJobCursorSchema.parse(cursor);
    const position = FleetJobPositionSchema.parse(
      JSON.parse(Buffer.from(token, "base64url").toString()),
    );
    if (encodeFleetJobCursor(position) === token) return position;
  } catch {
    // A cursor must round-trip through the canonical encoding.
  }
  throw new Error("Invalid Fleet job cursor.");
}

/** Select a prefix that fits the wire limit, including JSON escaping and the cursor. */
export function fitFleetJobPage(records: FleetJobRecord[], limit: number): FleetJobStatus[] {
  const jobs: FleetJobStatus[] = [];
  let bytes = RESPONSE_ENVELOPE_BYTES;
  for (const record of records.slice(0, limit)) {
    const job = FleetJobStatusSchema.parse(record);
    bytes += Buffer.byteLength(JSON.stringify(job)) + Number(jobs.length > 0);
    if (bytes > MAX_FLEET_HTTP_RESPONSE_BYTES) break;
    jobs.push(job);
  }
  return jobs;
}
