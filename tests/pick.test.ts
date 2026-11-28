import { pickReading } from '../src/elevation/pick.ts';
const r = (u: number, t: number, o: number) => pickReading([{id:'usgs',rank:0,value:u},{id:'terr',rank:1,value:t},{id:'om',rank:2,value:o}]);
const cases: [string, any, string][] = [
  ['all agree -> usgs', r(150.2,151,153), 'usgs'],
  ['usgs spike, others agree -> terr', r(400,151,153), 'terr'],
  ['usgs agrees with terr, om off (trees) -> usgs', r(150,151,170), 'usgs'],
  ['no usgs -> terr', r(NaN,151,153), 'terr'],
  ['only om -> om', r(NaN,NaN,153), 'om'],
  ['all disagree -> usgs', r(150,170,190), 'usgs'],
  ['usgs spike on slope, others differ 8m -> terr', r(999,160,152), 'terr'],
  ['usgs 10m off, others 1m apart -> terr', r(140,150,151), 'terr'],
];
let fail = 0;
for (const [name, got, want] of cases) { const ok = got.sourceId === want; fail += ok?0:1; console.log(ok?'PASS':'FAIL', name, got); }
process.exit(fail);
