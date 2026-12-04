/** Serialize parameters without requiring the newer URLSearchParams.size getter. */
export function queryString(params: Pick<URLSearchParams, 'toString'>): string {
  const search = params.toString();
  return search ? `?${search}` : '';
}
