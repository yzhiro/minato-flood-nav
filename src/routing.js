// 前作の routing.js をもとに、距離と所要時間も返すようにしたもの
const token = import.meta.env.VITE_MAPBOX_TOKEN;
export const hasRouting = Boolean(token);

export async function getRoute(from, to) {
  const url =
    `https://api.mapbox.com/directions/v5/mapbox/walking/${from.lon},${from.lat};${to.lon},${to.lat}` +
    `?geometries=geojson&overview=full&access_token=${token}`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`経路検索: ${res.status}`);
  const r = (await res.json()).routes?.[0];
  return r ? { coords: r.geometry.coordinates, distance: r.distance, duration: r.duration } : null;
}
