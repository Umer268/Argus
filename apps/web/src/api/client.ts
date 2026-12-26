export const apiBasePath = "/api/v1";

export function apiRequest(path: `/${string}`, options: RequestInit = {}) {
  return fetch(`${apiBasePath}${path}`, { credentials: "omit", ...options });
}
