import { createHash } from "node:crypto";
import { isAbsolute } from "node:path";
import { z } from "zod";

export const memberName = z.string().regex(/^[\p{L}\p{N}_-]{1,48}$/u);
const option = z.string().regex(/^[a-zA-Z0-9_][a-zA-Z0-9_.:/@+-]{0,191}$/);
export const wakeConfig = z
  .strictObject({
    resumeId: option.optional(),
    cwd: z
      .string()
      .max(4096)
      .refine((path) => isAbsolute(path) && !/[\x00-\x1f\x7f]/.test(path))
      .optional(),
    agent: option.optional(),
    model: option.optional(),
  })
  .refine((c) => c.resumeId || c.cwd, "Provide --resume-id or --cwd");
export type WakeConfig = z.infer<typeof wakeConfig>;

export function tokenHash(token: string) {
  return createHash("sha256").update(token).digest("hex");
}

export function codexThread(config: WakeConfig) {
  if (config.agent) throw Error("Codex does not support --agent");
  if (!config.resumeId || !z.uuid().safeParse(config.resumeId).success)
    throw Error("Codex requires an exact --resume-id thread UUID");
  return config.resumeId;
}
