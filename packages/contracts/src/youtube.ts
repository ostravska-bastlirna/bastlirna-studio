import { z } from 'zod';

// YouTube-compatible metadata. Generated and edited in Studio; never uploaded by Studio.
export const youtubeMetadataSchema = z.strictObject({
  version: z.literal(1),
  title: z.string().trim().min(1).max(100),
  description: z.string().trim().max(5000),
  keywords: z.array(z.string().trim().min(1).max(30)).max(15),
});

export type YoutubeMetadata = z.infer<typeof youtubeMetadataSchema>;
