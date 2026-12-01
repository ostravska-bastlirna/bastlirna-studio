/** Larger files are left to the download link so the browser never formats megabytes. */
export const JSON_PREVIEW_LIMIT = 2 * 1024 * 1024;

export const isJsonPreviewable = (item: {
  contentType: string;
  fileName: string;
  sizeBytes: number;
}): boolean =>
  (item.contentType.includes('json') || item.fileName.endsWith('.json')) &&
  item.sizeBytes <= JSON_PREVIEW_LIMIT;

/** Pretty-prints JSON; text that does not parse is shown as it is. */
export const formatJson = (text: string): string => {
  try {
    return JSON.stringify(JSON.parse(text), null, 2);
  } catch {
    return text;
  }
};
