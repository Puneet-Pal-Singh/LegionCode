import { z } from "zod";

export const MAX_WEB_SEARCH_RESULTS = 8;

// The same values reach model context, lifecycle replay and clickable citations.
export const WebSearchResultSchema = z
  .object({
    title: z.string().trim().min(1).max(240),
    url: z
      .string()
      .max(2048)
      .url()
      .refine((value) => {
        if (!URL.canParse(value)) return false;
        const url = new URL(value);
        return (
          (url.protocol === "https:" || url.protocol === "http:") &&
          !url.username &&
          !url.password &&
          url.href === value
        );
      }),
    published: z.string().datetime().nullable(),
    snippet: z.string().max(1600),
  })
  .strict();
export const WebSearchResultsSchema = z
  .array(WebSearchResultSchema)
  .max(MAX_WEB_SEARCH_RESULTS);
export type WebSearchResult = z.infer<typeof WebSearchResultSchema>;
