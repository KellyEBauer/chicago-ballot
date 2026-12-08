// Serverless endpoint: GET /api/ward?address=121+N+LaSalle+St,+Chicago,+IL
// Works on Vercel/Netlify-style hosts (Node 18+). Returns { ward, matchedAddress }.
// Privacy: addresses are never logged or stored.
const fs = require("fs");
const path = require("path");

// Download "Boundaries - Wards (2023-)" as GeoJSON from data.cityofchicago.org
// and save it as data/wards.geojson. Check the file and set the property name:
const WARD_PROP = "ward_id";

let wards; // cached between invocations
function loadWards() {
  if (!wards) {
    wards = JSON.parse(fs.readFileSync(path.join(__dirname, "../data/wards.geojson"), "utf8")).features;
  }
  return wards;
}

// Ray casting: is [x, y] inside one ring?
function inRing(x, y, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
// A polygon is an outer ring plus holes.
function inPolygon(x, y, poly) {
  if (!inRing(x, y, poly[0])) return false;
  for (let k = 1; k < poly.length; k++) if (inRing(x, y, poly[k])) return false;
  return true;
}
function findWard(lon, lat) {
  for (const f of loadWards()) {
    const g = f.geometry;
    const polys = g.type === "Polygon" ? [g.coordinates] : g.coordinates;
    if (polys.some((p) => inPolygon(lon, lat, p))) return Number(f.properties[WARD_PROP]);
  }
  return null;
}

module.exports = async (req, res) => {
  const address = String((req.query && req.query.address) || "").trim();
  if (!address) return res.status(400).json({ error: "Enter a street address." });

  const url =
    "https://geocoding.geo.census.gov/geocoder/locations/onelineaddress?benchmark=Public_AR_Current&format=json&address=" +
    encodeURIComponent(address);
  try {
    const r = await fetch(url);
    const data = await r.json();
    const match = data.result && data.result.addressMatches && data.result.addressMatches[0];
    if (!match) return res.status(404).json({ error: "We couldn’t find that address. Check the spelling and include the street number." });
    const { x: lon, y: lat } = match.coordinates;
    const ward = findWard(lon, lat);
    if (!ward) return res.status(404).json({ error: "That address doesn’t appear to be inside Chicago." });
    res.setHeader("Cache-Control", "no-store");
    return res.status(200).json({ ward, matchedAddress: match.matchedAddress });
  } catch (e) {
    return res.status(502).json({ error: "Address lookup is unavailable right now. Try again, or choose your ward." });
  }
};
module.exports.findWard = findWard; // exported for tests
