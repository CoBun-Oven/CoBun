/** A retained submission key is already bound to different task inputs. */
export class DaemonSubmissionConflict extends Error {
  constructor() {
    super("The daemon submission key already belongs to a different request.");
  }
}

/** The task advanced between observation and control. */
export class DaemonAttemptConflict extends Error {
  constructor(expected: number, actual: number) {
    super(`Control requested for attempt ${expected}, but the task is on attempt ${actual}.`);
  }
}

export class DaemonStorageBusy extends Error {
  constructor() {
    super("Daemon storage is busy in another process.");
  }
}

/** The daemon attempted to persist admission and the caller needs the receipt to resolve it. */
export class DaemonAdmissionUnconfirmed extends Error {
  constructor(cause: unknown) {
    super("Daemon storage could not confirm the task admission.", { cause });
  }
}

export class DaemonTaskNotFound extends Error {
  constructor(id: string) {
    super(`Daemon task not found: ${id}`);
  }
}

export class DaemonClaimConflict extends Error {
  constructor(id: string) {
    super(`Daemon task ${id} is not queued.`);
  }
}

export class DaemonOwnershipEnded extends Error {
  constructor(id: string) {
    super(`Daemon task ${id} cannot be finished by a stale or missing ownership lease.`);
  }
}

/** Classify request failures without sending internal paths, stack traces, or provider payloads. */
export function daemonRequestError(error: unknown): {
  status: number;
  message: string;
  code?: string;
} {
  if (error instanceof DaemonSubmissionConflict || error instanceof DaemonAttemptConflict)
    return { status: 409, message: error.message };
  if (error instanceof DaemonStorageBusy) {
    return {
      status: 503,
      code: "storage_busy",
      message: "Daemon storage is temporarily busy. Retry the request.",
    };
  }
  if (error instanceof DaemonAdmissionUnconfirmed)
    return { status: 503, code: "admission_unconfirmed", message: error.message };
  const message = error instanceof Error ? error.message : String(error);
  if (/not found/i.test(message)) {
    return { status: 404, message: "Requested daemon resource was not found." };
  }
  if (/invalid|cannot|requires|not queued|already/i.test(message)) {
    return {
      status: 409,
      message: "Daemon request conflicts with the current task state.",
    };
  }
  return { status: 400, message: "Invalid daemon request." };
}
