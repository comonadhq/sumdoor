import { logger } from "@trigger.dev/sdk";

// Node omits UTC from its list. Bun includes Etc/GMT offsets that Trigger rejects.
const SUPPORTED_TRIGGER_TIMEZONES: ReadonlySet<string> = new Set([
  "UTC",
  ...Intl.supportedValuesOf("timeZone").filter((zone) => !zone.startsWith("Etc/")),
]);

export type CronEnv = Readonly<Record<string, string | undefined>>;

export type SkippedCronOutput<Id extends string> = {
  readonly event: `${Id}.skipped`;
};

export type GatedCronOptions = {
  readonly readEnv?: () => CronEnv;
  readonly logSkip?: (message: string, data: Readonly<Record<string, string>>) => void;
};

type RunnableSchedule<Id extends string, Payload, Context, Output> = {
  readonly id: Id;
  readonly cron?: string | { readonly pattern: string; readonly timezone?: string };
  readonly run: (payload: Payload, params: Context) => Promise<Output>;
};

/** Returns true only when SUMDOOR_CRONS_ENABLED is literally "true" (ADR 0005 D4). */
export function isCronEnabled(env: CronEnv = process.env): boolean {
  return env.SUMDOOR_CRONS_ENABLED === "true";
}

function defaultLogSkip(message: string, data: Readonly<Record<string, string>>): void {
  logger.info(message, data);
}

/** Wraps a scheduled task config so runs skip unless SUMDOOR_CRONS_ENABLED === "true" per run (ADR 0005 D4). */
export function gatedCron<
  Id extends string,
  Payload,
  Context,
  Output,
  Config extends RunnableSchedule<Id, Payload, Context, Output>,
>(
  config: Config,
  options?: GatedCronOptions,
): Omit<Config, "run"> & {
  readonly run: (payload: Payload, params: Context) => Promise<Output | SkippedCronOutput<Id>>;
} {
  const timezone =
    config.cron !== null && typeof config.cron === "object" ? config.cron.timezone : undefined;
  if (timezone !== undefined && !SUPPORTED_TRIGGER_TIMEZONES.has(timezone)) {
    throw new Error(
      `${config.id} uses an unsupported Trigger timezone ${JSON.stringify(timezone)}. Use UTC or a supported region.`,
    );
  }
  const readEnv = options?.readEnv ?? (() => process.env);
  const logSkip = options?.logSkip ?? defaultLogSkip;
  return {
    ...config,
    run: async (payload, params) => {
      if (!isCronEnabled(readEnv())) {
        const event: `${Id}.skipped` = `${config.id}.skipped`;
        logSkip(event, { event });
        return { event };
      }
      return config.run(payload, params);
    },
  };
}

const SCHEDULES_TASK_CALL = /\bschedules\.task\s*\(/g;
const GATED_CRON_WRAP = /^gatedCron\s*\(/;

/** Verifies every schedules.task(...) in apps/jobs/src/tasks wraps gatedCron(...) (ADR 0005 D4). */
export function checkScheduledTaskFiles(
  files: ReadonlyArray<{ readonly path: string; readonly source: string }>,
): string[] {
  const problems: string[] = [];
  for (const file of files) {
    for (const match of file.source.matchAll(SCHEDULES_TASK_CALL)) {
      const start = (match.index ?? 0) + match[0].length;
      const tail = file.source.slice(start).trimStart();
      if (!GATED_CRON_WRAP.test(tail)) {
        problems.push(`${file.path}: schedules.task must wrap gatedCron(...) (ADR 0005 D4)`);
      }
    }
  }
  return problems;
}
