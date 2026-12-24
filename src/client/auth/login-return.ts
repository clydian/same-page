export const createDriveHref = "/drives?create=1";

export type ReaderLoginIntent = {
  page?: number;
  panel?: "layers";
  action?: "annotate" | "open";
};

export function loginHref(returnTo: string, reader?: ReaderLoginIntent) {
  const params = new URLSearchParams({ returnTo });
  if (reader?.page) params.set("page", String(reader.page));
  if (reader?.panel) params.set("panel", reader.panel);
  if (reader?.action) params.set("action", reader.action);
  return `/login?${params}`;
}
