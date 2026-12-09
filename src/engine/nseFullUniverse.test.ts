import assert from 'node:assert/strict';
import test from 'node:test';
import {
  assembleNseFullUniverse,
  filterAndSortNseUniverse,
  isValidNseSymbolFormat,
  mapIndustryToSectorName,
  parseCsvLine,
  parseNseBhavcopyCsv,
  parseNseEquityCsv,
  parseNseEtfCsv,
  parseNseIndustryCsv,
} from './nseFullUniverse';

test('parseCsvLine handles quoted commas and trimmed values', () => {
  const cols = parseCsvLine('20MICRONS, "20 Microns, Limited", EQ, 06-OCT-2008, 5, 1, INE144J01027, 5');
  assert.equal(cols[0], '20MICRONS');
  assert.equal(cols[1], '20 Microns, Limited');
  assert.equal(cols[2], 'EQ');
  assert.equal(cols[6], 'INE144J01027');
});

test('isValidNseSymbolFormat allows valid NSE tickers and blocks traversal/injection', () => {
  assert.equal(isValidNseSymbolFormat('M&M'), true);
  assert.equal(isValidNseSymbolFormat('BAJAJ-AUTO'), true);
  assert.equal(isValidNseSymbolFormat('20MICRONS'), true);
  assert.equal(isValidNseSymbolFormat('../etc/passwd'), false);
  assert.equal(isValidNseSymbolFormat('RELIANCE?foo=bar'), false);
  assert.equal(isValidNseSymbolFormat(''), false);
});

test('parseNseEquityCsv, parseNseEtfCsv, parseNseIndustryCsv, and parseNseBhavcopyCsv assemble cleanly', () => {
  const eqCsv = [
    'SYMBOL,NAME OF COMPANY, SERIES, DATE OF LISTING, PAID UP VALUE, MARKET LOT, ISIN NUMBER, FACE VALUE',
    'DIXON,Dixon Technologies (India) Limited,EQ,18-SEP-2017,2,1,INE935N01020,2',
    '20MICRONS,20 Microns Limited,EQ,06-OCT-2008,5,1,INE144J01027,5',
  ].join('\n');

  const etfCsv = [
    'Symbol,Underlying Asset,SecurityName,DateofListing,MarketLot,ISINNumber,FaceValue',
    'NIFTYBEES,Nifty 50,NIPINDETFNIFTYBEES,08-Jan-02,1,INF204KB14I2,1',
  ].join('\n');

  const indCsv = [
    'Company Name,Industry,Symbol,Series,ISIN Code',
    'Dixon Technologies (India) Ltd.,Consumer Durables,DIXON,EQ,INE935N01020',
  ].join('\n');

  const bhavCsv = [
    'SYMBOL, SERIES, DATE1, PREV_CLOSE, OPEN_PRICE, HIGH_PRICE, LOW_PRICE, LAST_PRICE, CLOSE_PRICE, AVG_PRICE, TTL_TRD_QNTY, TURNOVER_LACS, NO_OF_TRADES, DELIV_QTY, DELIV_PER',
    'DIXON, EQ, 04-Dec-2026, 12500.00, 12600.00, 13000.00, 12450.00, 12950.00, 12950.00, 12800.00, 412000, 52736.00, 42100, 250000, 60.68',
    '20MICRONS, EQ, 04-Dec-2026, 176.67, 177.93, 178.99, 174.41, 178.72, 175.71, 176.61, 48014, 84.80, 1362, 20125, 41.91',
    'NIFTYBEES, EQ, 04-Dec-2026, 278.50, 279.00, 281.20, 278.00, 280.40, 280.40, 279.80, 3100000, 8673.80, 15000, 2100000, 67.74',
  ].join('\n');

  const equities = parseNseEquityCsv(eqCsv);
  const etfs = parseNseEtfCsv(etfCsv);
  const industryMap = parseNseIndustryCsv(indCsv);
  const { bhavcopyDate, rows } = parseNseBhavcopyCsv(bhavCsv);

  assert.equal(bhavcopyDate, '04-Dec-2026');
  assert.equal(equities.length, 2);
  assert.equal(etfs.length, 1);

  const payload = assembleNseFullUniverse({
    equities,
    etfs,
    industryMap,
    bhavcopyRows: rows,
    bhavcopyDate,
    source: 'NSE_ARCHIVES_LIVE',
  });

  assert.equal(payload.bhavcopyDate, '04-Dec-2026');
  assert.ok(payload.totalCount >= 53, 'Should include parsed securities plus core F&O instruments');

  const dixon = payload.securities.find((s) => s.symbol === 'DIXON');
  assert.ok(dixon);
  assert.equal(dixon.yahooSymbol, 'DIXON.NS');
  assert.equal(dixon.ltp, 12950);
  assert.equal(dixon.changePct, 3.6);
  assert.equal(dixon.deliveryPct, 60.68);
  assert.equal(dixon.sector, 'FMCG');

  const etf = payload.securities.find((s) => s.symbol === 'NIFTYBEES');
  assert.ok(etf);
  assert.equal(etf.securityType, 'ETF');
  assert.equal(etf.ltp, 280.4);
});

test('filterAndSortNseUniverse filters by search, quickFilter, and bubbles exact symbol matches first', () => {
  const payload = assembleNseFullUniverse({
    equities: parseNseEquityCsv(
      [
        'SYMBOL,NAME OF COMPANY,SERIES,DATE OF LISTING,PAID UP VALUE,MARKET LOT,ISIN NUMBER,FACE VALUE',
        'TATAELXSI,Tata Elxsi Limited,EQ,01-JAN-1996,10,1,INE670A01012,10',
        'TATAPOWER,Tata Power Company Limited,EQ,01-JAN-1996,1,1,INE245A01021,1',
      ].join('\n')
    ),
    etfs: [],
    industryMap: new Map([['TATAELXSI', 'Information Technology']]),
    bhavcopyRows: parseNseBhavcopyCsv(
      [
        'SYMBOL, SERIES, DATE1, PREV_CLOSE, OPEN_PRICE, HIGH_PRICE, LOW_PRICE, LAST_PRICE, CLOSE_PRICE, AVG_PRICE, TTL_TRD_QNTY, TURNOVER_LACS, NO_OF_TRADES, DELIV_QTY, DELIV_PER',
        'TATAELXSI, EQ, 04-Dec-2026, 7000, 7050, 7250, 6990, 7210, 7210, 7120, 120000, 8544.00, 18000, 82000, 68.33',
        'TATAPOWER, EQ, 04-Dec-2026, 440, 439, 441, 428, 430, 430, 434, 8000000, 34720.00, 50000, 2400000, 30.00',
      ].join('\n')
    ).rows,
    bhavcopyDate: '04-Dec-2026',
    source: 'NSE_ARCHIVES_LIVE',
  });

  const searchRes = filterAndSortNseUniverse(payload.securities, { search: 'TATAELXSI' });
  assert.equal(searchRes[0]?.symbol, 'TATAELXSI');

  const highDelivery = filterAndSortNseUniverse(payload.securities, {
    quickFilter: 'HIGH_DELIVERY',
  });
  assert.ok(highDelivery.some((s) => s.symbol === 'TATAELXSI'));
  assert.ok(!highDelivery.some((s) => s.symbol === 'TATAPOWER'));

  assert.equal(mapIndustryToSectorName('Information Technology'), 'IT');
  assert.equal(mapIndustryToSectorName('Healthcare'), 'Pharma');
});
