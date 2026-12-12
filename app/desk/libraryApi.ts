export const libraryUrl = (id: string) =>
  "/api/library/papers/" + encodeURIComponent(id);
export async function action<T>(
  id: string,
  path: string,
  method = "GET",
  payload?: unknown,
): Promise<T> {
  const response = await fetch(libraryUrl(id) + path, {
    method,
    headers: { "Content-Type": "application/json", "X-Reader-Action": "1" },
    body: payload === undefined ? undefined : JSON.stringify(payload),
    cache: "no-store",
  });
  const data = (await response.json()) as T & { error?: string };
  if (!response.ok) throw Error(data.error || "文献服务未能完成操作");
  return data;
}

export function uploadPdf(id: string, file: Blob, signal?: AbortSignal) {
  return fetch(libraryUrl(id) + "/import", {
    method: "POST",
    headers: { "X-Reader-Action": "1", "Content-Type": "application/pdf" },
    body: file,
    signal,
  });
}
