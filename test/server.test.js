// Smoke tests for server.js. Run with: npm test
// KenPom is never called: axios.get is stubbed before the server is loaded.
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const axios = require('axios');

const ROWS = [
    { TeamName: 'Houston', AdjEM: 30.1 },
    { TeamName: 'Texas Tech', AdjEM: 25.4 }
];
let upstreamCalls = 0;
axios.get = async () => {
    upstreamCalls += 1;
    return { data: ROWS };
};

const { app, cache } = require('../server');
let server;
let base;

before(async () => {
    server = app.listen(0);
    await new Promise(resolve => server.once('listening', resolve));
    base = `http://127.0.0.1:${server.address().port}`;
});

after(() => server.close());

test('health check responds', async () => {
    const res = await fetch(`${base}/`);
    assert.strictEqual(res.status, 200);
});

test('missing params return 400', async () => {
    assert.strictEqual((await fetch(`${base}/api/archive?d=2025-01-05`)).status, 400);
    assert.strictEqual((await fetch(`${base}/api/ratings/current`)).status, 400);
    assert.strictEqual((await fetch(`${base}/api/team/Houston?date=2025-01-05`)).status, 400);
});

test('team matching is case-insensitive on every route', async () => {
    const a = await fetch(`${base}/api/archive?d=2025-01-05&y=2025&team=texas%20tech`);
    const b = await fetch(`${base}/api/ratings/current?y=2025&team=TEXAS%20TECH`);
    const c = await fetch(`${base}/api/team/texas%20tech?date=2025-01-05&year=2025`);
    for (const res of [a, b, c]) {
        assert.strictEqual(res.status, 200);
        assert.strictEqual((await res.json()).TeamName, 'Texas Tech');
    }
});

test('unknown team returns 404', async () => {
    const res = await fetch(`${base}/api/team/Nowhere?date=2025-01-05&year=2025`);
    assert.strictEqual(res.status, 404);
});

test('repeat requests are served from cache', async () => {
    cache.clear();
    upstreamCalls = 0;
    await fetch(`${base}/api/team/Houston?date=2025-01-12&year=2025`);
    await fetch(`${base}/api/team/Texas%20Tech?date=2025-01-12&year=2025`);
    await fetch(`${base}/api/archive?d=2025-01-12&y=2025`);
    assert.strictEqual(upstreamCalls, 1);
});

test('CORS allows the site and nothing else', async () => {
    const ok = await fetch(`${base}/`, { headers: { Origin: 'https://ttuboat.github.io' } });
    assert.strictEqual(ok.headers.get('access-control-allow-origin'), 'https://ttuboat.github.io');
    const bad = await fetch(`${base}/`, { headers: { Origin: 'https://example.com' } });
    assert.strictEqual(bad.headers.get('access-control-allow-origin'), null);
});

test('rate limit kicks in', async () => {
    let last;
    for (let i = 0; i < 125; i++) {
        last = await fetch(`${base}/api/ratings/current?y=2025`);
    }
    assert.strictEqual(last.status, 429);
});
