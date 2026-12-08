// Job closeouts stay off until JOB_CLOSEOUTS_ENABLED=true. The pages, the
// server actions and the worker all read tables that exist only after the
// job_closeouts migration is applied, so the code can be deployed first and
// switched on once the migration is in.
type Environment = Record<string, string | undefined>;

export function jobCloseoutsEnabled(environment: Environment = process.env): boolean {
  return environment.JOB_CLOSEOUTS_ENABLED === "true";
}
