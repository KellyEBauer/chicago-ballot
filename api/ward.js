// Serverless endpoint: GET /api/ward?address=121+N+LaSalle+St
// Returns { ward, matchedAddress, nearBorder, alternatives }.
// Privacy: addresses are never logged or stored.
const fs = require("fs");
const path = require("path");

const WARD_PROP = "ward_id";

let wards;
function loadWards() {
  if (!wards) {
    wards = JSON.parse(fs.readFileSync(path.join(__dirname, "../data/wards.geojson"), "utf8")).features;
  }
  return wards;
}

function inRing(x, y, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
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

// Check the point and four nearby points (about 15 meters away).
// Ward lines often run down the middle of a street, and geocoders put
// addresses right on the street line, so one exact point can miss.
function locate(lon, lat, dLon = 0.0002, dLat = 0.00015) {
  const pts = [[lon, lat], [lon + dLon, lat], [lon - dLon, lat], [lon, lat + dLat], [lon, lat - dLat]];
  const found = pts.map(([x, y]) => findWard(x, y)).filter((w) => w !== null);
  if (!found.length) return null;
  const counts = {};
  found.forEach((w) => (counts[w] = (counts[w] || 0) + 1));
  const ordered = Object.keys(counts).map(Number).sort((a, b) => counts[b] - counts[a]);
  const center = findWard(lon, lat);
  return {
    ward: center !== null ? center : ordered[0],
    nearBorder: ordered.length > 1 || center === null,
    alternatives: ordered,
  };
}

// Remove apartment/unit numbers and make sure the city and state are present.
function cleanAddress(raw) {
  let a = raw
    .replace(/\b(apt|apartment|unit|suite|ste|fl|floor|rm|room)\.?\s*#?\s*[\w-]+/gi, "")
    .replace(/#\s*[\w-]+/g, "")
    .replace(/\s+/g, " ")
    .replace(/[\s,]+$/, "")
    .trim();
  if (!/chicago/i.test(a)) a += ", Chicago";
  if (!/\b(il|illinois)\b/i.test(a)) a += ", IL";
  return a;
}

async function censusGeocode(address) {
  const url =
    "https://geocoding.geo.census.gov/geocoder/locations/onelineaddress?benchmark=Public_AR_Current&format=json&address=" +
    encodeURIComponent(address);
  const r = await fetch(url);
  const data = await r.json();
  const m = data.result && data.result.addressMatches && data.result.addressMatches[0];
  return m ? { lon: m.coordinates.x, lat: m.coordinates.y, matchedAddress: m.matchedAddress } : null;
}

// Backup geocoder (OpenStreetMap), limited to the Chicago area.
async function osmGeocode(address) {
  const url =
    "https://nominatim.openstreetmap.org/search?format=json&limit=1&countrycodes=us&bounded=1" +
    "&viewbox=-87.95,42.03,-87.52,41.64&q=" + encodeURIComponent(address);
  const r = await fetch(url, { headers: { "User-Agent": "chicago-sample-ballot/1.0" } });
  const data = await r.json();
  const m = data && data[0];
  return m ? { lon: parseFloat(m.lon), lat: parseFloat(m.lat), matchedAddress: m.display_name } : null;
}

module.exports = async (req, res) => {
  const raw = String((req.query && req.query.address) || "").trim();
  if (!raw) return res.status(400).json({ error: "Enter a street address." });
  const address = cleanAddress(raw);

  try {
    let hit = null, geo = null;
    for (const geocoder of [censusGeocode, osmGeocode]) {
      try { geo = await geocoder(address); } catch (e) { geo = null; }
      if (geo) {
        hit = locate(geo.lon, geo.lat);
        if (hit) break;
      }
    }
    res.setHeader("Cache-Control", "no-store");
    if (!geo) return res.status(404).json({ error: "We couldn’t find that address. Try just the street number and name, like 121 N LaSalle St, or choose your ward below." });
    if (!hit) return res.status(404).json({ error: "That address doesn’t appear to be inside Chicago’s ward boundaries. If you live in Chicago, choose your ward below." });
    return res.status(200).json({
      ward: hit.ward,
      matchedAddress: geo.matchedAddress,
      nearBorder: hit.nearBorder,
      alternatives: hit.alternatives,
    });
  } catch (e) {
    return res.status(502).json({ error: "Address lookup is unavailable right now. Try again, or choose your ward." });
  }
};
module.exports.locate = locate;
module.exports.cleanAddress = cleanAddress;
