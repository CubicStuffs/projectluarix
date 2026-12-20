// api/raw.js
import crypto from 'crypto';
import { createClient } from '@supabase/supabase-js';
import { luarixNG } from '../lib/obfuscator.js';

const SECRET =
  process.env.LUARIX_SECRET ||
  process.env.SUPABASE_SERVICE_KEY ||
  process.env.SUPABASE_SERVICE_ROLE_KEY ||
  process.env.SUPABASE_ANON_KEY ||
  'luarix_fallback_secret_key';

const CHUNK_SIZE = 350000;
const CHALLENGE_TTL_MS = 60 * 1000;
const AUTH_CHALLENGE_TTL_MS = 180 * 1000;
const TOKEN_TTL_MS = 300 * 1000;

const SCRAPER_UA =
  /(discord|synct?rypt|devirtual|curl|wget|python|aiohttp|httpx|requests|urllib|node\.js|node-fetch|undici|axios|postman|insomnia|go-http|libwww|scrapy)/i;

function signChallenge(key, exp, nonce) {
  const sig = crypto.createHmac('sha256', SECRET).update(`${key}.${exp}.${nonce}`).digest('hex');
  return `${exp}.${nonce}.${sig}`;
}

function verifyChallenge(key, challenge) {
  if (!challenge || typeof challenge !== 'string') return false;
  const parts = challenge.split('.');
  if (parts.length !== 3) return false;
  const exp = parseInt(parts[0], 10);
  const nonce = parts[1];
  const sig = parts[2];
  if (!Number.isFinite(exp) || Date.now() > exp) return false;
  const expected = crypto.createHmac('sha256', SECRET).update(`${key}.${exp}.${nonce}`).digest('hex');
  try {
    return crypto.timingSafeEqual(Buffer.from(sig, 'hex'), Buffer.from(expected, 'hex'));
  } catch {
    return sig === expected;
  }
}

function signPayloadToken(key, exp, nonce, fp) {
  const sig = crypto.createHmac('sha256', SECRET).update(`${key}.${exp}.${nonce}.${fp}`).digest('hex');
  return `${exp}.${nonce}.${sig}`;
}

function verifyPayloadToken(key, token, fp) {
  if (!token || typeof token !== 'string') return false;
  const parts = token.split('.');
  if (parts.length !== 3) return false;
  const exp = parseInt(parts[0], 10);
  const nonce = parts[1];
  const sig = parts[2];
  if (!Number.isFinite(exp) || Date.now() > exp) return false;
  const expected = crypto.createHmac('sha256', SECRET).update(`${key}.${exp}.${nonce}.${fp}`).digest('hex');
  try {
    return crypto.timingSafeEqual(Buffer.from(sig, 'hex'), Buffer.from(expected, 'hex'));
  } catch {
    return sig === expected;
  }
}

function isValidFp(fp) {
  return typeof fp === 'string' && /^[0-9a-f]{16}$/.test(fp);
}

function isValidNonce(n) {
  return typeof n === 'string' && /^[0-9a-f]{6,32}$/i.test(n);
}

function luaError(msg) {
  return `-- Error\nwarn(${JSON.stringify('[Luarix] ' + msg)})\nreturn`;
}

function safeObfuscateLoader(src) {
  try {
    return luarixNG(src, { maxSize: 5_000_000, layers: 5 });
  } catch (e) {
    return src;
  }
}

export default async function handler(req, res) {
  const { key, payload, token, browser, chunk, stage, challenge, nonce, fp, t } = req.query;

  const ua = (req.headers['user-agent'] || '').toLowerCase();
  const secFetchMode = (req.headers['sec-fetch-mode'] || '').toLowerCase();
  const accept = (req.headers['accept'] || '').toLowerCase();
  const host = req.headers.host || 'getluarix.vercel.app';
  const apiBase = `https://${host}`;

  if (!key) {
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    return res.status(400).send(luaError('Missing script key.'));
  }

  // Known Discord/CLI scraper block (mobile executors ka UA aisa nahi hota)
  const isScraper = SCRAPER_UA.test(ua);
  if (isScraper && !browser && !payload && !stage) {
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    return res.status(403).send(luaError('Automated script fetching is blocked.'));
  }

  // Browser landing page
  const isBrowserNav =
    browser === '1' ||
    (secFetchMode === 'navigate' && accept.includes('text/html') && !payload && !token && !stage);

  if (isBrowserNav) {
    const html = `<!DOCTYPE html><html><head><meta charset="UTF-8"/><meta name="viewport" content="width=device-width, initial-scale=1.0"/><title>Luarix | Secure Loader</title><style>body{background:#0a0a0a;color:#fff;font-family:monospace;padding:2rem}pre{background:#1a1a1a;padding:1rem;border-radius:6px;overflow-x:auto;color:#00ff88}h1{color:#00ff88}.note{color:#888;margin-top:1.5rem;font-size:0.85rem}</style></head><body><h1>Luarix | Secure Loader</h1><p>Copy the code below and paste it in your executor:</p><pre>loadstring(game:HttpGet("${apiBase}/api/raw?key=${encodeURIComponent(key)}"))()</pre><p class="note">Protected By Luarix</p></body></html>`;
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

    // ========== STEP 0: BOOTSTRAP (direct ?key= fetch) ==========
    if (!stage && !payload) {
      const chExp = Date.now() + CHALLENGE_TTL_MS;
      const chNonce = crypto.randomBytes(6).toString('hex');
      const chStr = signChallenge(key, chExp, chNonce);

      const bootstrapRaw = `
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

-- Require real Roblox executor runtime
if not (game and game.PlaceId and _type(game.PlaceId) == "number" and game.PlaceId > 0) then
  warn("[Luarix] Blocked: Not a live Roblox game session.")
  return
end
if not (game.JobId and #_tostr(game.JobId) >= 8) then
  warn("[Luarix] Blocked: Invalid Roblox JobId.")
  return
end

local execName = ""
_pcall(function() if identifyexecutor then execName = _tostr(identifyexecutor()) end end)
if execName == "" or #execName < 2 then
  warn("[Luarix] Blocked: Unknown executor environment.")
  return
end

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
  if game and game.HttpGet then
    local ok, res = _pcall(function() return game:HttpGet(url) end)
    if ok and _type(res) == "string" and #res > 0 then return res end
  end
  local reqFn = (syn and syn.request) or (http and http.request) or http_request or request
  if reqFn then
    local ok, r = _pcall(reqFn, { Url = url, Method = "GET" })
    if ok and _type(r) == "table" and r.Body and #_tostr(r.Body) > 0 then return r.Body
    elseif ok and _type(r) == "string" and #r > 0 then return r end
  end
  local ok3, res3 = _pcall(function()
    return game:GetService("HttpService"):GetAsync(url, true)
  end)
  if ok3 and _type(res3) == "string" and #res3 > 0 then return res3 end
  return nil
end

local function _calcFp()
  local place = "0"
  local job = ""
  local hwid = ""
  _pcall(function() place = _tostr(game.PlaceId) end)
  _pcall(function() job = _tostr(game.JobId) end)
  _pcall(function()
    if syn and syn.get_hwid then hwid = _tostr(syn.get_hwid())
    elseif gethwid then hwid = _tostr(gethwid()) end
  end)
  local raw = execName .. "|" .. place .. "|" .. job .. "|" .. hwid
  local bxor = (bit32 and bit32.bxor) or (bit and bit.bxor)
  if not bxor then
    bxor = function(a, b)
      local r, p = 0, 1
      while a > 0 or b > 0 do
        local aa, bb = a % 2, b % 2
        if aa ~= bb then r = r + p end
        a = math.floor(a / 2) b = math.floor(b / 2) p = p * 2
      end
      return r
    end
  end
  local mul32 = (bit32 and bit32.mul) or (bit and bit.mul) or function(a, b)
    a, b = a % 4294967296, b % 4294967296
    local alo, ahi = a % 65536, math.floor(a / 65536)
    local blo, bhi = b % 65536, math.floor(b / 65536)
    local lo = alo * blo
    local mid = (alo * bhi + ahi * blo) % 65536
    return (lo + mid * 65536) % 4294967296
  end
  local function fnv(str, seed)
    local h = seed
    for i = 1, #str do
      h = bxor(h, string.byte(str, i))
      h = mul32(h, 16777619)
    end
    return h
  end
  local function hex8(n)
    local hex = "0123456789abcdef"
    local s = ""
    for _ = 1, 8 do
      local b = n % 16
      s = string.sub(hex, b + 1, b + 1) .. s
      n = math.floor(n / 16)
    end
    return s
  end
  return hex8(fnv(raw, 2166136261)) .. hex8(fnv(raw .. "|2", 374761393))
end

local apiBase = ${JSON.stringify(apiBase)}
local scriptKey = ${JSON.stringify(key)}
local challenge = ${JSON.stringify(chStr)}
local fp = _calcFp()
local nonce = string.format("%x%x", math.random(100000, 999999), math.floor((tick() * 1000) % 0xFFFFFF))
local ts = _tostr(math.floor(os.time()))

local stageUrl = apiBase .. "/api/raw?key=" .. scriptKey .. "&stage=1&challenge=" .. challenge .. "&fp=" .. fp .. "&nonce=" .. nonce .. "&t=" .. ts
local body = _fetch(stageUrl)
if _type(body) ~= "string" or #body < 16 then
  warn("[Luarix] Failed to fetch stage 1 loader.")
  return
end
if body:find("^%-%- Error") then
  local efn = _ls(body)
  if efn then _pcall(efn) end
  return
end
if body:find("<html") or body:find("<!DOCTYPE") or body:find("^{") then
  warn("[Luarix] Invalid stage 1 response.")
  return
end
local fn, err = _pcall(_ls, body)
if not fn then
  warn("[Luarix] Stage 1 compile failed: " .. _tostr(err))
  return
end
_pcall(fn)
`.trim();

      const out = safeObfuscateLoader(bootstrapRaw);
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.setHeader('Access-Control-Allow-Origin', '*');
      return res.status(200).send(out);
    }

    // ========== STEP 1: STAGE 1 LOADER ==========
    if (stage === '1') {
      if (isScraper) {
        res.setHeader('Content-Type', 'text/plain; charset=utf-8');
        return res.status(403).send(luaError('Automated script fetching is blocked.'));
      }
      if (!verifyChallenge(key, challenge)) {
        res.setHeader('Content-Type', 'text/plain; charset=utf-8');
        return res.status(403).send(luaError('Invalid or expired challenge.'));
      }
      if (!isValidFp(fp)) {
        res.setHeader('Content-Type', 'text/plain; charset=utf-8');
        return res.status(403).send(luaError('Invalid runtime fingerprint.'));
      }
      if (!isValidNonce(nonce)) {
        res.setHeader('Content-Type', 'text/plain; charset=utf-8');
        return res.status(400).send(luaError('Invalid nonce.'));
      }
      if (t) {
        const diff = Math.abs(Math.floor(Date.now() / 1000) - parseInt(t, 10));
        if (!Number.isFinite(diff) || diff > 120) {
          res.setHeader('Content-Type', 'text/plain; charset=utf-8');
          return res.status(403).send(luaError('Request timestamp expired.'));
        }
      }

      const authExp = Date.now() + AUTH_CHALLENGE_TTL_MS;
      const authNonce = crypto.randomBytes(6).toString('hex');
      const authChallenge = signChallenge(key, authExp, authNonce);
      const bypassSecret = process.env.VERCEL_AUTOMATION_BYPASS_SECRET || '';
      const bypassParam = bypassSecret ? `&x-vercel-protection-bypass=${encodeURIComponent(bypassSecret)}` : '';

      const stage1Raw = `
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
  if game and game.HttpGet then
    local ok, res = _pcall(function() return game:HttpGet(url) end)
    if ok and _type(res) == "string" and #res > 0 then return res end
  end
  local reqFn = (syn and syn.request) or (http and http.request) or http_request or request
  if reqFn then
    local ok, r = _pcall(reqFn, { Url = url, Method = "GET" })
    if ok and _type(r) == "table" and r.Body and #_tostr(r.Body) > 0 then return r.Body
    elseif ok and _type(r) == "string" and #r > 0 then return r end
  end
  local ok3, res3 = _pcall(function()
    return game:GetService("HttpService"):GetAsync(url, true)
  end)
  if ok3 and _type(res3) == "string" and #res3 > 0 then return res3 end
  return nil
end

local function _calcFp()
  local execName = ""
  local place = "0"
  local job = ""
  local hwid = ""
  _pcall(function() if identifyexecutor then execName = _tostr(identifyexecutor()) end end)
  _pcall(function() place = _tostr(game.PlaceId) end)
  _pcall(function() job = _tostr(game.JobId) end)
  _pcall(function()
    if syn and syn.get_hwid then hwid = _tostr(syn.get_hwid())
    elseif gethwid then hwid = _tostr(gethwid()) end
  end)
  local raw = execName .. "|" .. place .. "|" .. job .. "|" .. hwid
  local bxor = (bit32 and bit32.bxor) or (bit and bit.bxor)
  if not bxor then
    bxor = function(a, b)
      local r, p = 0, 1
      while a > 0 or b > 0 do
        local aa, bb = a % 2, b % 2
        if aa ~= bb then r = r + p end
        a = math.floor(a / 2) b = math.floor(b / 2) p = p * 2
      end
      return r
    end
  end
  local mul32 = (bit32 and bit32.mul) or (bit and bit.mul) or function(a, b)
    a, b = a % 4294967296, b % 4294967296
    local alo, ahi = a % 65536, math.floor(a / 65536)
    local blo, bhi = b % 65536, math.floor(b / 65536)
    local lo = alo * blo
    local mid = (alo * bhi + ahi * blo) % 65536
    return (lo + mid * 65536) % 4294967296
  end
  local function fnv(str, seed)
    local h = seed
    for i = 1, #str do
      h = bxor(h, string.byte(str, i))
      h = mul32(h, 16777619)
    end
    return h
  end
  local function hex8(n)
    local hex = "0123456789abcdef"
    local s = ""
    for _ = 1, 8 do
      local b = n % 16
      s = string.sub(hex, b + 1, b + 1) .. s
      n = math.floor(n / 16)
    end
    return s
  end
  return hex8(fnv(raw, 2166136261)) .. hex8(fnv(raw .. "|2", 374761393))
end

local apiBase = ${JSON.stringify(apiBase)}
local scriptKey = ${JSON.stringify(key)}
local authChallenge = ${JSON.stringify(authChallenge)}
local bypassParam = ${JSON.stringify(bypassParam)}
local fp = _calcFp()
local nonce = string.format("%x%x", math.random(100000, 999999), math.floor((tick() * 1000) % 0xFFFFFF))

local authUrl = apiBase .. "/api/raw?key=" .. scriptKey .. "&payload=auth&challenge=" .. authChallenge .. "&fp=" .. fp .. "&nonce=" .. nonce .. bypassParam
local tokenBody = _fetch(authUrl)
if _type(tokenBody) ~= "string" or #tokenBody < 4 then
  warn("[Luarix] Auth handshake failed.")
  return
end
if tokenBody:find("^%-%- Error") then
  local efn = _ls(tokenBody)
  if efn then _pcall(efn) end
  return
end
local signedToken = tokenBody:match("^%s*(.-)%s*$")
if not signedToken or signedToken == "" then
  warn("[Luarix] Auth token empty.")
  return
end

local parts = {}
local totalChunks = nil
local idx = 0
local maxChunks = 200
local chunkBase = apiBase .. "/api/raw?key=" .. scriptKey .. "&payload=1&token=" .. signedToken .. "&fp=" .. fp .. bypassParam

while idx < maxChunks do
  local url = chunkBase .. "&chunk=" .. _tostr(idx)
  local body = _fetch(url)
  if _type(body) ~= "string" or #body == 0 or body == "--EOF--" then break end
  if body:find("^%-%- Error") then
    local efn = _ls(body)
    if efn then _pcall(efn) end
    return
  end
  local cIdx, cTot, rest = body:match("^%-%-CHUNK:(%d+)/(%d+)\\n(.*)$")
  if cIdx and cTot then
    totalChunks = tonumber(cTot)
    parts[#parts + 1] = rest or ""
    idx = idx + 1
    if totalChunks and idx >= totalChunks then break end
  else
    parts[#parts + 1] = body
    break
  end
end

if #parts == 0 then
  warn("[Luarix] Failed to fetch payload chunks.")
  return
end
local _body = table.concat(parts)
parts = nil
if _type(_body) ~= "string" or #_body < 8 then
  warn("[Luarix] Empty payload after chunk concat.")
  return
end
if _body:sub(1, 8) ~= "--INTEG:" then
  warn("[Luarix] Payload integrity marker missing.")
  return
end
if _body:find("<html") or _body:find("<!DOCTYPE") or _body:find("^{") then
  warn("[Luarix] Server returned HTML/JSON instead of Lua.")
  return
end

local ok, fn = _pcall(_ls, _body)
if not ok then
  warn("[Luarix] Payload compile failed: " .. _tostr(fn))
  return
end
if _type(fn) ~= "function" then
  warn("[Luarix] Payload compile failed: not a function")
  return
end
local runOk, runErr = _pcall(fn)
if not runOk then
  warn("[Luarix] Runtime error: " .. _tostr(runErr))
end
`.trim();

      const out = safeObfuscateLoader(stage1Raw);
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.setHeader('Access-Control-Allow-Origin', '*');
      return res.status(200).send(out);
    }

    // ========== AUTH HANDSHAKE ==========
    if (payload === 'auth') {
      if (isScraper) {
        res.setHeader('Content-Type', 'text/plain; charset=utf-8');
        return res.status(403).send(luaError('Automated script fetching is blocked.'));
      }
      if (!verifyChallenge(key, challenge)) {
        res.setHeader('Content-Type', 'text/plain; charset=utf-8');
        return res.status(403).send(luaError('Invalid or expired auth challenge.'));
      }
      if (!isValidFp(fp) || !isValidNonce(nonce)) {
        res.setHeader('Content-Type', 'text/plain; charset=utf-8');
        return res.status(400).send(luaError('Invalid runtime fingerprint/nonce.'));
      }
      const tokenExp = Date.now() + TOKEN_TTL_MS;
      const signedToken = signPayloadToken(key, tokenExp, nonce, fp);
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      return res.status(200).send(signedToken);
    }

    // ========== CHUNK FETCH ==========
    if (payload === '1') {
      if (isScraper) {
        res.setHeader('Content-Type', 'text/plain; charset=utf-8');
        return res.status(403).send(luaError('Automated script fetching is blocked.'));
      }
      if (!isValidFp(fp)) {
        res.setHeader('Content-Type', 'text/plain; charset=utf-8');
        return res.status(403).send(luaError('Missing or invalid fingerprint.'));
      }
      if (!verifyPayloadToken(key, token, fp)) {
        res.setHeader('Content-Type', 'text/plain; charset=utf-8');
        return res.status(403).send(luaError('Invalid or expired payload token.'));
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
      const body = `--CHUNK:${chunkIdx + 1}/${totalChunks}\n${piece}`;

      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.setHeader('Access-Control-Allow-Origin', '*');
      return res.status(200).send(body);
    }

    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    return res.status(400).send(luaError('Unknown request state.'));
  } catch (e) {
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    return res.status(500).send(luaError('Server exception: ' + (e && e.message ? e.message : 'unknown')));
  }
}
