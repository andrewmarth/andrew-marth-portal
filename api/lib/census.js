// A property's census designation (its census tract's income level: Low, Moderate, Middle or Upper), for new properties.
// The Census Bureau's free geocoder finds the address's 2020 census tract; FFIEC's tract list gives that tract's income level
// (the same answer as FFIEC's map, geomap.ffiec.gov).
//
// census-tracts.json holds Arizona's tracts from FFIEC's Census Tract List (ffiec.gov/data/census/tract-list), one year's:
// { year, source, levels: { FIPS code: level } }. FFIEC posts a new list each year; every July 15 after its year, admins get a
// task to update it (censusReminder_ in portal.js). To update: download the new list, keep the Arizona rows (state code 04) of
// the current years' sheet, and save them here the same way.
import { readFileSync } from 'node:fs';

const TRACTS = JSON.parse(readFileSync(new URL('./census-tracts.json', import.meta.url)));
export const TRACT_LIST_YEAR = TRACTS.year;

// '' when the address isn't found, its tract has no income level, or the geocoder doesn't answer. Never throws.
export async function censusDesignation({ street, city, state, zip }) {
  // (the geocoder matches the building; a unit number can keep it from matching)
  const building = String(street || '').replace(/[\s,]*(#|\b(unit|apt|apartment|ste|suite|lot|spc|space)\b).*$/i, '');
  const q = new URLSearchParams({ address: building + ', ' + city + ', ' + state + ' ' + zip, benchmark: 'Public_AR_Current', vintage: 'Census2020_Current', layers: 'Census Tracts', format: 'json' });
  try {
    const res = await fetch('https://geocoding.geo.census.gov/geocoder/geographies/onelineaddress?' + q, { signal: AbortSignal.timeout(20000) });
    const match = ((await res.json()).result || {}).addressMatches || [];
    const tract = match.length ? ((match[0].geographies || {})['Census Tracts'] || [])[0] : null;
    return (tract && TRACTS.levels[tract.GEOID]) || '';
  } catch (err) {
    console.log('Census designation lookup failed: ' + err.message);
    return '';
  }
}
