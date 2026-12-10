export const API = process.env.NEXT_PUBLIC_API_URL || 'http://127.0.0.1:8000';

export async function api(path, opts) {
  const r = await fetch(API + path, opts);
  if (!r.ok) throw new Error(`${r.status} ${path}`);
  return r.json();
}
