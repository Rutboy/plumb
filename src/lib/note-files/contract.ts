import { z } from "zod";

export function parseNoteFileName(name: string) {
  const label = name.trim();
  return label ? { extension: /\.([^.]+)$/.exec(label)?.[1] ?? "" } : null;
}

export const noteFileResponseSchema = z.strictObject({
  assetId: z.uuid(),
  name: z.string(),
  byteSize: z.number().int().positive(),
});

export type NoteFileResponse = z.infer<typeof noteFileResponseSchema>;
