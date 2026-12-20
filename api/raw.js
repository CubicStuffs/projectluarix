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
  const expected = crypto
    .createHmac('sha256', SECRET)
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

  // 1. Missing key
  if (!key) {
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    return res.status(400).send(luaError('Missing script key.'));
  }

  // 2. Strict browser detection (only real browser tab gets HTML)
  const isBrowserNav =
    browser === '1' ||
    (secFetchMode === 'navigate' &&
      accept.includes('text/html') &&
      !payload &&
      !token);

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

  // 3. Supabase setup
  try {
    const supabaseUrl = process.env.SUPABASE_URL;
    const supabaseKey =
      process.env.SUPABASE_SERVICE_KEY ||
      process.env.SUPABASE_SERVICE_ROLE_KEY ||
      process.env.SUPABASE_ANON_KEY;

    if (!supabaseUrl || !supabaseKey) {
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      return res.status(500).send(luaError('Server config missing (Supabase env vars).'));
    }

    const supabase = createClient(supabaseUrl, supabaseKey);

    // 4. Fetch script metadata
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

    // 5. Kill Switch check
    if (script.is_disabled) {
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      return res.status(403).send(luaError('Script is Disabled by owner (Kill Switch ON).'));
    }

    // 6. Payload delivery (Step 2)
    if (payload === '1') {
      if (!verifyToken(key, token)) {
        res.setHeader('Content-Type', 'text/plain; charset=utf-8');
        return res.status(403).send(luaError('Invalid or expired token. Re-run loader.'));
      }

      const code =
        script.lua_code ||
        script.obfuscated_code ||
        script.code ||
        script.source_code ||
        '';

      if (!code || typeof code !== 'string' || !code.trim()) {
        res.setHeader('Content-Type', 'text/plain; charset=utf-8');
        return res.status(404).send(luaError('Script code is empty in database. Update script in dashboard.'));
      }

      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.setHeader('Access-Control-Allow-Origin', '*');
      return res.status(200).send(code);
    }

    // 7. Step 1: Return hardened Lua loader (Delta/mobile safe)
    const expiresAt = Date.now() + 300 * 1000; // 5 min validity
    const signedToken = signToken(key, expiresAt);

    const bypassSecret = process.env.VERCEL_AUTOMATION_BYPASS_SECRET || '';
    const bypassParam = bypassSecret ? `&x-vercel-protection-bypass=${encodeURIComponent(bypassSecret)}` : '';
    const payloadUrl = `${apiBase}/api/raw?key=${encodeURIComponent(key)}&payload=1&token=${encodeURIComponent(signedToken)}${bypassParam}`;

    const loader = `
-- Luarix hardened loader (Delta/mobile safe)
local _rawget = rawget
local _pcall  = pcall
local _type   = type
local _tostr  = tostring
local _g      = (getgenv and getgenv()) or (getfenv and getfenv()) or _G

local _ls = _rawget(_G, "loadstring") or _rawget(_G, "load") or _rawget(_g, "loadstring") or _rawget(_g, "load")
if _type(_ls) ~= "function" then
  warn("[Luarix] Executor loadstring/load missing.")
  return
end

-- ===== Delta mobile HTTP timeout patch =====
local HTTP_TIMEOUT = 6
local _httpFn = (syn and syn.request) or (http and http.request) or http_request or request
if _httpFn then
  local function safeRequest(opts)
    local result, finished = nil, false
    local spawnFn = (task and task.spawn) or spawn
    local waitFn  = (task and task.wait) or wait
    local clockFn = os.clock or tick
    if not spawnFn or not waitFn then
      local ok, res = _pcall(_httpFn, opts)
      if ok then return res end
      return nil
    end
    spawnFn(function()
      local ok, res = _pcall(_httpFn, opts)
      if ok then result = res end
      finished = true
    end)
    local t0 = clockFn()
    while not finished and (clockFn() - t0) < HTTP_TIMEOUT do
      waitFn(0.1)
    end
    if not finished then return { StatusCode = 0, Body = "" } end
    return result
  end
  if syn and syn.request then syn.request = function(o) return safeRequest(o) end end
  if http and http.request then http.request = function(o) return safeRequest(o) end end
  if http_request then http_request = function(o) return safeRequest(o) end end
  if request then request = function(o) return safeRequest(o) end end
end

-- ===== Fetch helper =====
local function _fetch(url)
  -- 1) game:HttpGet direct
  if game and game.HttpGet then
    local ok, res = _pcall(function()
      return game:HttpGet(url)
    end)
    if ok and _type(res) == "string" and #res > 0 then
      return res
    end
  end

  -- 2) patched request / http_request
  local reqFn = (syn and syn.request) or (http and http.request) or http_request or request
  if reqFn then
    local ok, r = _pcall(reqFn, { Url = url, Method = "GET" })
    if ok and _type(r) == "table" then
      if r.StatusCode and r.StatusCode ~= 200 and r.StatusCode ~= 0 then
        warn("[Luarix] request HTTP " .. _tostr(r.StatusCode))
      end
      if r.Body and #_tostr(r.Body) > 0 then
        return r.Body
      end
    elseif ok and _type(r) == "string" and #r > 0 then
      return r
    end
  end

  -- 3) HttpService:GetAsync
  local ok3, res3 = _pcall(function()
    return game:GetService("HttpService"):GetAsync(url, true)
  end)
  if ok3 and _type(res3) == "string" and #res3 > 0 then
    return res3
  end

  return nil
end

local _body = _fetch(${JSON.stringify(payloadUrl)})

if _type(_body) ~= "string" or #_body < 8 then
  warn("[Luarix] Failed to fetch payload (HTTP blocked or timed out).")
  return
end

if _body:find("<html") or _body:find("<!DOCTYPE") or _body:find("^{") then
  warn("[Luarix] Server returned HTML/JSON instead of Lua. Check deployment.")
  return
end

-- Server-side Lua error (Kill Switch / expired token / empty code)
if _body:find("^%-%- Error") then
  local _efn = _ls(_body)
  if _efn then _pcall(_efn) end
  return
end

-- ===== FIX: Correct pcall handling =====
local _ok, _fn = _pcall(_ls, _body)
if not _ok then
  warn("[Luarix] Payload compile failed: " .. _tostr(_fn))
  return
end
if _type(_fn) ~= "function" then
  warn("[Luarix] Payload compile failed: compiled result is not a function.")
  return
end

local _runOk, _runErr = _pcall(_fn)
if not _runOk then
  warn("[Luarix] Runtime error: " .. _tostr(_runErr))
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
