// api/raw.js
import crypto from 'crypto';
import { createClient } from '@supabase/supabase-js';

const SECRET =
  process.env.LUARIX_SECRET ||
  process.env.SUPABASE_SERVICE_KEY ||
  process.env.SUPABASE_SERVICE_ROLE_KEY ||
  process.env.SUPABASE_ANON_KEY ||
  'luarix_fallback_secret_key';

const CHUNK_SIZE = 350000; // 350KB per chunk (safe for Vercel + mobile HttpGet)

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
  const { key, payload, token, browser, chunk } = req.query;

  const ua = (req.headers['user-agent'] || '').toLowerCase();
  const secFetchMode = (req.headers['sec-fetch-mode'] || '').toLowerCase();
  const accept = (req.headers['accept'] || '').toLowerCase();
  const host = req.headers.host || 'getluarix.vercel.app';
  const apiBase = `https://${host}`;

  if (!key) {
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    return res.status(400).send(luaError('Missing script key.'));
  }

  // Strict browser detection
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

    if (script.is_disabled) {
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      return res.status(403).send(luaError('Script is Disabled by owner (Kill Switch ON).'));
    }

    // ===== Step 2: Payload delivery (Chunked) =====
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

      const totalChunks = Math.max(1, Math.ceil(code.length / CHUNK_SIZE));
      const chunkIdx = parseInt(chunk || '0', 10);

      if (!Number.isFinite(chunkIdx) || chunkIdx < 0 || chunkIdx >= totalChunks) {
        res.setHeader('Content-Type', 'text/plain; charset=utf-8');
        return res.status(200).send('--EOF--');
      }

      const start = chunkIdx * CHUNK_SIZE;
      const piece = code.slice(start, start + CHUNK_SIZE);

      // Header tells loader: index/total + exact chunk body
      const body = `--CHUNK:${chunkIdx + 1}/${totalChunks}\n${piece}`;

      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.setHeader('Access-Control-Allow-Origin', '*');
      return res.status(200).send(body);
    }

    // ===== Step 1: Return hardened Lua loader =====
    const expiresAt = Date.now() + 15 * 60 * 1000; // 15 minutes (multi-chunk safe)
    const signedToken = signToken(key, expiresAt);

    const bypassSecret = process.env.VERCEL_AUTOMATION_BYPASS_SECRET || '';
    const bypassParam = bypassSecret ? `&x-vercel-protection-bypass=${encodeURIComponent(bypassSecret)}` : '';

    const payloadBase = `${apiBase}/api/raw?key=${encodeURIComponent(key)}&payload=1&token=${encodeURIComponent(signedToken)}${bypassParam}`;

    const loader = `
-- Luarix hardened loader (chunked + mobile safe)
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

-- Delta mobile HTTP timeout patch
local HTTP_TIMEOUT = 8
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

local function _fetch(url)
  -- 1) game:HttpGet (fast primary on Delta/Xeno)
  if game and game.HttpGet then
    local ok, res = _pcall(function() return game:HttpGet(url) end)
    if ok and _type(res) == "string" and #res > 0 then
      return res
    end
  end
  -- 2) patched request
  local reqFn = (syn and syn.request) or (http and http.request) or http_request or request
  if reqFn then
    local ok, r = _pcall(reqFn, { Url = url, Method = "GET" })
    if ok and _type(r) == "table" and r.Body and #_tostr(r.Body) > 0 then
      return r.Body
    elseif ok and _type(r) == "string" and #r > 0 then
      return r
    end
  end
  -- 3) HttpService
  local ok3, res3 = _pcall(function()
    return game:GetService("HttpService"):GetAsync(url, true)
  end)
  if ok3 and _type(res3) == "string" and #res3 > 0 then
    return res3
  end
  return nil
end

-- ===== Chunked payload fetch =====
local parts = {}
local totalChunks = nil
local idx = 0
local maxChunks = 200
local baseUrl = ${JSON.stringify(payloadBase)}

while idx < maxChunks do
  local url = baseUrl .. "&chunk=" .. _tostr(idx)
  local body = _fetch(url)
  if _type(body) ~= "string" or #body == 0 or body == "--EOF--" then
    break
  end

  -- Check server-side Lua error
  if body:find("^%-%- Error") then
    local _efn = _ls(body)
    if _efn then _pcall(_efn) end
    return
  end

  local cIdx, cTot, rest = body:match("^%-%-CHUNK:(%d+)/(%d+)\\n(.*)$")
  if cIdx and cTot then
    totalChunks = tonumber(cTot)
    parts[#parts + 1] = rest or ""
    idx = idx + 1
    if totalChunks and idx >= totalChunks then break end
  else
    -- Fallback: non-chunked single response
    parts[#parts + 1] = body
    break
  end
end

if #parts == 0 then
  warn("[Luarix] Failed to fetch payload chunks (HTTP blocked or timed out).")
  return
end

local _body = table.concat(parts)
parts = nil

if _type(_body) ~= "string" or #_body < 8 then
  warn("[Luarix] Empty payload after chunk concat.")
  return
end

if _body:find("<html") or _body:find("<!DOCTYPE") or _body:find("^{") then
  warn("[Luarix] Server returned HTML/JSON instead of Lua. Check deployment.")
  return
end

if _body:find("^%-%- Error") then
  local _efn = _ls(_body)
  if _efn then _pcall(_efn) end
  return
end

local _ok, _fn = _pcall(_ls, _body)
if not _ok then
  warn("[Luarix] Payload compile failed: " .. _tostr(_fn))
  return
end
if _type(_fn) ~= "function" then
  warn("[Luarix] Payload compile failed: not a function")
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
