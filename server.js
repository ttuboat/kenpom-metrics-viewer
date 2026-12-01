const express = require('express');
const cors = require('cors');
const axios = require('axios');
require('dotenv').config();

const PORT = process.env.PORT || 10000;
const KENPOM_API_BASE = 'https://kenpom.com/api.php';
const API_KEY = process.env.KENPOM_API_KEY;

const UPSTREAM_TIMEOUT_MS = 10000;
const CACHE_TTL_PAST_MS = 24 * 60 * 60 * 1000;   // archive snapshots for past dates don't change
const CACHE_TTL_LIVE_MS = 15 * 60 * 1000;        // current ratings / today's archive
const CACHE_MAX_ENTRIES = 500;
const RATE_LIMIT_WINDOW_MS = 60 * 1000;
const RATE_LIMIT_MAX = 120;                      // a two-team season comparison is ~45 calls

const ALLOWED_ORIGINS = [
    'https://ttuboat.github.io',
    'http://localhost:3000',
    'http://localhost:5000'
];

const app = express();

// Render sits behind a proxy; without this every visitor shares one IP for rate limiting.
app.set('trust proxy', 1);

app.use(cors({
    // Requests with no Origin (curl, server-to-server) are allowed; browsers on other sites
    // get no CORS headers and are blocked client-side.
    origin: (origin, callback) => callback(null, !origin || ALLOWED_ORIGINS.includes(origin)),
    methods: ['GET', 'OPTIONS']
}));

// ---------------------------------------------------------------------------
// Rate limiting (fixed window, per client IP)
// ---------------------------------------------------------------------------
const rateBuckets = new Map();

function rateLimit(req, res, next) {
    const now = Date.now();
    const key = req.ip;
    let bucket = rateBuckets.get(key);
    if (!bucket || now >= bucket.resetAt) {
        bucket = { count: 0, resetAt: now + RATE_LIMIT_WINDOW_MS };
        rateBuckets.set(key, bucket);
    }
    bucket.count += 1;
    if (bucket.count > RATE_LIMIT_MAX) {
        res.set('Retry-After', String(Math.ceil((bucket.resetAt - now) / 1000)));
        return res.status(429).json({ error: 'Too many requests, slow down' });
    }
    next();
}

setInterval(() => {
    const now = Date.now();
    for (const [key, bucket] of rateBuckets) {
        if (now >= bucket.resetAt) rateBuckets.delete(key);
    }
}, RATE_LIMIT_WINDOW_MS).unref();

app.use('/api', rateLimit);

// ---------------------------------------------------------------------------
// KenPom client with in-memory TTL cache and in-flight de-duplication
// ---------------------------------------------------------------------------
const cache = new Map();

function todayISO() {
    return new Date().toISOString().slice(0, 10);
}

function ttlFor(params) {
    if (params.endpoint === 'archive' && params.d < todayISO()) return CACHE_TTL_PAST_MS;
    return CACHE_TTL_LIVE_MS;
}

function fetchKenPom(params) {
    const key = JSON.stringify(params);
    const hit = cache.get(key);
    if (hit && hit.expiresAt > Date.now()) return hit.promise;

    const promise = axios.get(KENPOM_API_BASE, {
        params,
        headers: { Authorization: `Bearer ${API_KEY}` },
        timeout: UPSTREAM_TIMEOUT_MS
    }).then(response => {
        if (!Array.isArray(response.data)) {
            const err = new Error('Unexpected response shape from KenPom');
            err.badShape = true;
            throw err;
        }
        return response.data;
    });

    cache.delete(key);
    cache.set(key, { promise, expiresAt: Date.now() + ttlFor(params) });
    if (cache.size > CACHE_MAX_ENTRIES) cache.delete(cache.keys().next().value);

    // Never keep failures around
    promise.catch(() => {
        if (cache.get(key)?.promise === promise) cache.delete(key);
    });

    return promise;
}

function findTeam(rows, teamName) {
    const target = String(teamName).trim().toLowerCase();
    return rows.find(t => t.TeamName && t.TeamName.trim().toLowerCase() === target);
}

function sendUpstreamError(res, error) {
    console.error('KenPom API error:', error.message);
    if (error.response) {
        return res.status(error.response.status).json({
            error: 'KenPom API error',
            details: error.response.data
        });
    }
    if (error.code === 'ECONNABORTED' || error.code === 'ETIMEDOUT') {
        return res.status(504).json({ error: 'KenPom API timed out' });
    }
    if (error.badShape) {
        return res.status(502).json({ error: error.message });
    }
    return res.status(500).json({ error: 'Server error' });
}

// Shared handler: fetch a KenPom dataset, optionally narrow it to one team.
async function respond(res, params, team, notFoundMessage) {
    try {
        const rows = await fetchKenPom(params);
        if (!team) return res.json(rows);
        const teamData = findTeam(rows, team);
        if (!teamData) return res.status(404).json({ error: notFoundMessage });
        return res.json(teamData);
    } catch (error) {
        return sendUpstreamError(res, error);
    }
}

// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------
app.get('/', (req, res) => {
    res.json({
        status: 'KenPom API Backend is running',
        version: '3.0',
        timestamp: new Date().toISOString()
    });
});

// Archive ratings for a specific date
app.get('/api/archive', (req, res) => {
    const { d, y, team } = req.query;
    if (!d || !y) {
        return res.status(400).json({ error: 'Date (d) and year (y) are required' });
    }
    return respond(res, { endpoint: 'archive', d, y }, team, 'Team not found');
});

// Current ratings
app.get('/api/ratings/current', (req, res) => {
    const { y, team } = req.query;
    if (!y) {
        return res.status(400).json({ error: 'Year (y) is required' });
    }
    return respond(res, { endpoint: 'ratings', y }, team, 'Team not found in current ratings');
});

// One team on a specific date (used by index.html and compare.html season trends)
app.get('/api/team/:teamName', (req, res) => {
    const { date, year } = req.query;
    if (!date || !year) {
        return res.status(400).json({ error: 'Date and year are required' });
    }
    return respond(res, { endpoint: 'archive', d: date, y: year }, req.params.teamName, 'Team not found');
});

if (require.main === module) {
    if (!API_KEY) {
        console.error('KENPOM_API_KEY is not set. Refusing to start.');
        process.exit(1);
    }
    app.listen(PORT, () => {
        console.log(`Server running on port ${PORT}`);
        console.log(`CORS allowed origins: ${ALLOWED_ORIGINS.join(', ')}`);
    });
}

module.exports = { app, fetchKenPom, findTeam, cache };
