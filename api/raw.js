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

    // 7. Step 1: Return hardened Lua loader (mobile/Delta safe)
    const expiresAt = Date.now() + 300 * 1000; // 5 min validity
    const signedToken = signToken(key, expiresAt);
    const payloadUrl = `${apiBase}/api/raw?key=${encodeURIComponent(key)}&payload=1&token=${encodeURIComponent(signedToken)}`;

    const loader = `
-- Luarix hardened loader (mobile/Delta safe)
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

-- Timeout-safe runner (prevents Delta mobile hang)
local function _runWithTimeout(fn, sec)
  local out, done = nil, false
  local spawnFn = (task and task.spawn) or spawn
  local waitFn  = (task and task.wait) or wait
  local clockFn = os.clock or tick

  if not spawnFn or not waitFn then
    local ok, res = _pcall(fn)
    if ok then return res end
    return nil
  end

  spawnFn(function()
    local ok, res = _pcall(fn)
    if ok then out = res end
    done = true
  end)

  local t0 = clockFn()
  while not done and (clockFn() - t0) < sec do
    waitFn(0.1)
  end
  return out
end

local function _fetch(url)
  -- 1) game:HttpGet first (fast & reliable on Delta)
  if game and game.HttpGet then
    local res = _runWithTimeout(function()
      return game:HttpGet(url)
    end, 20)
    if _type(res) == "string" and #res > 0 then
      return res
    end
  end

  -- 2) request / http_request (15s timeout)
  local reqFn = (syn and syn.request) or (http and http.request) or http_request or request
  if reqFn then
    local res = _runWithTimeout(function()
      local r = reqFn({ Url = url, Method = "GET" })
      if _type(r) == "table" then
        if r.StatusCode and r.StatusCode ~= 200 then
          warn("[Luarix] request HTTP " .. _tostr(r.StatusCode))
        end
        if r.Body and #_tostr(r.Body) > 0 then
          return r.Body
        end
      elseif _type(r) == "string" and #r > 0 then
        return r
      end
      return nil
    end, 15)
    if _type(res) == "string" and #res > 0 then
      return res
    end
  end

  -- 3) HttpService:GetAsync fallback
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
