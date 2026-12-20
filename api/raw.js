// api/raw.js
import crypto from 'crypto';
import { createClient } from '@supabase/supabase-js';

const SECRET =
  process.env.LUARIX_SECRET ||
  process.env.SUPABASE_SERVICE_KEY ||
  process.env.SUPABASE_SERVICE_ROLE_KEY ||
  process.env.SUPABASE_ANON_KEY ||
  'luarix_fallback_secret_key';

function signToken(key, expiresAt) {
  const data = `${key}.${expiresAt}`;
  const sig = crypto.createHmac('sha256', SECRET).update(data).digest('hex');
  return `${expiresAt}.${sig}`;
}

function verifyToken(key, token) {
  if (!token || typeof token !== 'string') return false;
  const parts = token.split('.');
  if (parts.length !== 2) return false;
  const expiresAt = parseInt(parts[0], 10);
  const sig = parts[1];
  if (!Number.isFinite(expiresAt) || Date.now() > expiresAt) return false;
  const expected = crypto.createHmac('sha256', SECRET)
    .update(`${key}.${expiresAt}`)
    .digest('hex');
  try {
    return crypto.timingSafeEqual(Buffer.from(sig, 'hex'), Buffer.from(expected, 'hex'));
  } catch {
    return sig === expected;
  }
}

function luaError(msg) {
  return `-- Error\nwarn(${JSON.stringify('[Luarix] ' + msg)})\nreturn`;
}

export default async function handler(req, res) {
  const { key, payload, token, browser } = req.query;

  const ua = (req.headers['user-agent'] || '').toLowerCase();
  const secFetchMode = (req.headers['sec-fetch-mode'] || '').toLowerCase();
  const accept = (req.headers['accept'] || '').toLowerCase();
  const host = req.headers.host || 'getluarix.vercel.app';
  const apiBase = `https://${host}`;

  // ---------- 1. Missing key ----------
  if (!key) {
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    return res.status(400).send(luaError('Missing script key.'));
  }

  // ---------- 2. Browser landing page detection ----------
  // Browser navigation tabhi maano jab sec-fetch-mode navigate ho ya ?browser=1 ho.
  // Executors (Delta, Xeno, etc.) ka UA alag hota hai ya hota hi nahi, isliye UA pe bharosa mat karo.
  const isBrowserNav =
    browser === '1' ||
    secFetchMode === 'navigate' ||
    (accept.includes('text/html') &&
      ua.includes('mozilla') &&
      !payload &&
      !token &&
      !ua.includes('roblox') &&
      !ua.includes('wininet'));

  if (isBrowserNav) {
    const html = `<!DOCTYPE html>
<html>
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Luarix | Secure Loader</title>
  <style>
    body { background:#0a0a0a; color:#fff; font-family:monospace; padding:2rem; }
    pre { background:#1a1a1a; padding:1rem; border-radius:6px; overflow-x:auto; color:#00ff88; }
    h1 { color:#00ff88; }
    .note { color:#888; margin-top:1.5rem; font-size:0.85rem; }
  </style>
</head>
<body>
  <h1>Luarix | Secure Loader</h1>
  <p>Copy the code below and paste it in your executor:</p>
  <pre>loadstring(game:HttpGet("${apiBase}/api/raw?key=${encodeURIComponent(key)}"))()</pre>
  <p class="note">Protected By Luarix</p>
</body>
</html>`;
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    return res.status(200).send(html);
  }

  // ---------- 3. Supabase setup ----------
  try {
    const supabaseUrl = process.env.SUPABASE_URL;
    const supabaseKey =
      process.env.SUPABASE_SERVICE_KEY ||
      process.env.SUPABASE_SERVICE_ROLE_KEY ||
      process.env.SUPABASE_ANON_KEY;

    if (!supabaseUrl || !supabaseKey) {
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      return res.status(500).send(luaError('Server configuration missing (Supabase env vars).'));
    }

    const supabase = createClient(supabaseUrl, supabaseKey);

    // ---------- 4. Fetch script metadata ----------
    const { data: script, error } = await supabase
      .from('scripts')
      .select('*')
      .eq('id', key)
      .maybeSingle();

    if (error) {
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      return res.status(500).send(luaError('Database error: ' + (error.message || 'unknown')));
    }

    if (!script) {
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      return res.status(404).send(luaError('Script not found for key: ' + key));
    }

    // ---------- 5. Kill Switch check ----------
    if (script.is_disabled) {
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      return res.status(403).send(luaError('Script is Disabled by owner (Kill Switch ON).'));
    }

    // ---------- 6. Payload delivery (Step 2) ----------
    if (payload === '1') {
      if (!verifyToken(key, token)) {
        res.setHeader('Content-Type', 'text/plain; charset=utf-8');
        return res.status(403).send(luaError('Invalid or expired token. Please re-run loader.'));
      }

      const code =
        script.lua_code ||
        script.obfuscated_code ||
        script.code ||
        script.source_code ||
        '';

      if (!code || typeof code !== 'string' || !code.trim()) {
        res.setHeader('Content-Type', 'text/plain; charset=utf-8');
        return res.status(404).send(luaError('Script code is empty in database.'));
      }

      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.setHeader('Access-Control-Allow-Origin', '*');
      return res.status(200).send(code);
    }

    // ---------- 7. Step 1: Return hardened Lua loader ----------
    const expiresAt = Date.now() + 60 * 1000; // 60 sec validity
    const signedToken = signToken(key, expiresAt);
    const payloadUrl = `${apiBase}/api/raw?key=${encodeURIComponent(key)}&payload=1&token=${encodeURIComponent(signedToken)}`;

    const loader = `
-- Luarix hardened loader (keyless/keyed compatible)
local _rawget = rawget
local _pcall  = pcall
local _type   = type
local _tostr  = tostring
local _g      = (getgenv and getgenv()) or (getfenv and getfenv()) or _G

-- Anti-dumper / anti-debugger check
if _g.visualizer or _g.saveinstance or _g.decompile or _g.dumpstring then
  warn("[Luarix] Blocked: Dumper/Decompiler detected.")
  return
end

-- Sanity: loadstring available
local _ls = _rawget(_G, "loadstring") or _rawget(_G, "load") or _rawget(_g, "loadstring") or _rawget(_g, "load")
if _type(_ls) ~= "function" then
  warn("[Luarix] loadstring/load is not available in this executor.")
  return
end

-- Fetch helper with multiple fallbacks
local function _fetch(url)
  local ok0, res0 = _pcall(function()
    if game.HttpGet then return game:HttpGet(url) end
  end)
  if ok0 and _type(res0) == "string" and #res0 > 0 then return res0 end

  local ok1, res1 = _pcall(function()
    return game:GetService("HttpService"):GetAsync(url, true)
  end)
  if ok1 and _type(res1) == "string" and #res1 > 0 then return res1 end

  local req = (syn and syn.request) or (http and http.request) or http_request or request
  if req then
    local ok2, r = _pcall(req, { Url = url, Method = "GET" })
    if ok2 and r and r.Body then return r.Body end
  end
  return nil
end

local _body = _fetch(${JSON.stringify(payloadUrl)})

if _type(_body) ~= "string" or #_body < 8 then
  warn("[Luarix] Failed to fetch payload from server.")
  return
end

if _body:find("<html") or _body:find("<!DOCTYPE") or _body:find("^{") then
  warn("[Luarix] Server returned HTML/JSON instead of Lua payload. Check API route/deployment.")
  return
end

-- If server returned our Lua error (starts with "-- Error"), execute it so warn() shows
if _body:find("^%-%- Error") then
  local _efn = _ls(_body)
  if _efn then _pcall(_efn) end
  return
end

local _fn, _err = _pcall(_ls, _body)
if not _fn or _type(_fn) ~= "function" then
  warn("[Luarix] Payload compile failed: " .. _tostr(_err))
  return
end

local _ok, _runerr = _pcall(_fn)
if not _ok then
  warn("[Luarix] Runtime error: " .. _tostr(_runerr))
end
`.trim();

    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('Access-Control-Allow-Origin', '*');
    return res.status(200).send(loader);
  } catch (e) {
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    return res.status(500).send(luaError('Server exception: ' + (e && e.message ? e.message : 'unknown')));
  }
}
