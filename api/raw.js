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

const CHUNK_SIZE = 850000;
const TOKEN_TTL_MS = 300000; // 5 min

const SCRAPER_UA =
  /(discord|synct?rypt|devirtual|luraph|curl\/|wget\/|python|aiohttp|httpx|requests\/|urllib|node-fetch|node\.js|undici|axios|postman|insomnia|go-http-client|libwww|scrapy|headless|phantom|selenium|puppeteer|playwright)/i;

function isScraper(ua) {
  return SCRAPER_UA.test((ua || '').toLowerCase());
}

function isPaidOwner(owner) {
  if (!owner) return false;
  const plan = (owner.plan || '').toLowerCase();
  const key = owner.api_key || '';
  if (plan === 'admin' || key.startsWith('LXR-ADMIN-')) return true;
  if (['basic', 'premium', 'pro'].includes(plan)) return true;
  if (
    key.startsWith('LXR-BASIC-') ||
    key.startsWith('LXR-PREMIUM-') ||
    key.startsWith('LXR-PRO-')
  ) {
    return true;
  }
  return false;
}

function isValidFp(fp) {
  return typeof fp === 'string' && /^[0-9a-f]{16}$/.test(fp);
}

function isValidNonce(n) {
  return typeof n === 'string' && /^[0-9a-f]{6,32}$/i.test(n);
}

function isFreshTs(t) {
  if (!t) return true;
  const diff = Math.abs(Math.floor(Date.now() / 1000) - parseInt(t, 10));
  return Number.isFinite(diff) && diff <= 120;
}

function signToken(key, exp, fp, nonce) {
  const sig = crypto
    .createHmac('sha256', SECRET)
    .update(`${key}.${exp}.${fp}.${nonce}`)
    .digest('hex');
  return `${exp}.${nonce}.${sig}`;
}

function verifyToken(key, token, fp) {
  if (!token || typeof token !== 'string') return false;
  const parts = token.split('.');
  if (parts.length !== 3) return false;
  const exp = parseInt(parts[0], 10);
  const nonce = parts[1];
  const sig = parts[2];
  if (!Number.isFinite(exp) || Date.now() > exp) return false;
  const expected = crypto
    .createHmac('sha256', SECRET)
    .update(`${key}.${exp}.${fp}.${nonce}`)
    .digest('hex');
  try {
    return crypto.timingSafeEqual(
      Buffer.from(sig, 'hex'),
      Buffer.from(expected, 'hex')
    );
  } catch {
    return sig === expected;
  }
}

function luaError(msg) {
  return `-- Error\nwarn(${JSON.stringify('[Luarix] ' + msg)})\nreturn`;
}

function luaObf(str, k = 0x5A) {
  const bytes = [...Buffer.from(String(str), 'utf8')].map(
    (v, i) => v ^ k ^ ((i * 7) & 0xFF)
  );
  return `_d({${bytes.join(',')}},${k})`;
}

async function getSupabase() {
  const url = process.env.SUPABASE_URL;
  const key =
    process.env.SUPABASE_SERVICE_KEY ||
    process.env.SUPABASE_SERVICE_ROLE_KEY ||
    process.env.SUPABASE_ANON_KEY;
  if (!url || !key) return null;
  return createClient(url, key);
}

async function getMeta(supabase, key) {
  const { data, error } = await supabase
    .from('scripts')
    .select('is_disabled, api_key')
    .eq('id', key)
    .maybeSingle();

  if (error || !data) {
    return { error: error?.message || 'not found', data: null };
  }
  return { error: null, data };
}

async function getScriptCode(supabase, key) {
  const { data, error } = await supabase
    .from('scripts')
    .select('*')
    .eq('id', key)
    .maybeSingle();

  if (error || !data) {
    return { error: error?.message || 'not found', script: null, code: '' };
  }

  const code =
    data.lua_code ||
    data.obfuscated_code ||
    data.code ||
    data.source_code ||
    '';

  return { error: null, script: data, code };
}

async function checkOwnerPaid(supabase, ownerKey) {
  if (!ownerKey) return { paid: true, expired: false };

  if (ownerKey.startsWith('LXR-ADMIN-')) {
    return { paid: true, expired: false };
  }

  const { data: owner } = await supabase
    .from('users')
    .select('plan, api_key, expires')
    .eq('api_key', ownerKey)
    .maybeSingle();

  if (!owner) {
    if (
      ownerKey.startsWith('LXR-BASIC-') ||
      ownerKey.startsWith('LXR-PREMIUM-') ||
      ownerKey.startsWith('LXR-PRO-')
    ) {
      return { paid: true, expired: false };
    }
    return { paid: false, expired: false };
  }

  const paid = isPaidOwner(owner);
  const expired = !!(owner.expires && new Date(owner.expires) < new Date());
  return { paid, expired, owner };
}

function buildStage1(apiBase, key) {
  const stage1Raw = `-- Luarix Stage 1
local function _d(t,k)
  local o,s={},string.char
  local bx=(bit32 and bit32.bxor) or function(a,b)
    local r,p=0,1
    while a>0 or b>0 do
      local aa,bb=a%2,b%2
      if aa~=bb then r=r+p end
      a=math.floor(a/2) b=math.floor(b/2) p=p*2
    end
    return r
  end
  local bd=(bit32 and bit32.band) or function(a,b) return a%(b+1) end
  for i=1,#t do
    o[i]=s(bx(bx(t[i],k), bd((i-1)*7,255)))
  end
  return table.concat(o)
end

local API = ${luaObf(apiBase)}
local KEY = ${luaObf(key)}

local _rawget = rawget
local _pcall = pcall
local _type = type
local _tostr = tostring

local function _run()
  if _type(typeof) ~= "function" or typeof(game) ~= "Instance" then
    warn("[Luarix] Blocked: Invalid game instance.")
    return
  end
  if not (game.PlaceId and _type(game.PlaceId) == "number" and game.PlaceId > 0) then
    warn("[Luarix] Blocked: Invalid PlaceId.")
    return
  end

  local _ls = _rawget(_G, "loadstring") or _rawget(_G, "load") or loadstring or load
  if _type(_ls) ~= "function" then
    warn("[Luarix] loadstring missing.")
    return
  end

  local execName = "Unknown"
  _pcall(function()
    if identifyexecutor then
      local e = identifyexecutor()
      if _type(e) == "string" and #e > 0 then execName = e end
    elseif getexecutorname then
      local e = getexecutorname()
      if _type(e) == "string" and #e > 0 then execName = e end
    end
  end)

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

  local function _fp()
    local place = _tostr(game.PlaceId or "0")
    local job = _tostr(game.JobId or "")
    local hwid = ""
    _pcall(function()
      if syn and syn.get_hwid then hwid = _tostr(syn.get_hwid())
      elseif gethwid then hwid = _tostr(gethwid()) end
    end)
    local raw = execName .. "|" .. place .. "|" .. job .. "|" .. hwid
    local h = 2166136261
    for i = 1, #raw do
      h = (h * 33 + string.byte(raw, i)) % 4294967296
    end
    local hex = "0123456789abcdef"
    local out = ""
    for _ = 1, 16 do
      local b = h % 16
      out = string.sub(hex, b + 1, b + 1) .. out
      h = math.floor(h / 16)
    end
    return out
  end

  local fp = _fp()
  local nonce = string.format("%x%x", math.random(100000, 999999), math.floor((tick() * 1000) % 0xFFFFFF))
  local ts = _tostr(math.floor(os.time()))

  local u0 = API .. "/api/raw?key=" .. KEY .. "&stage=chunk&chunk=0&fp=" .. fp .. "&nonce=" .. nonce .. "&t=" .. ts
  local body = _fetch(u0)
  if _type(body) ~= "string" or #body < 10 then
    warn("[Luarix] Failed to fetch chunk 0 (HTTP blocked/timeout).")
    return
  end
  if body:sub(1, 8) == "-- Error" then
    local f = _ls(body); if f then _pcall(f) end
    return
  end

  local tok = body:match("^%-%-TOKEN:([^\\r\\n]+)")
  local _, ct, rest = body:match("^%-%-TOKEN:[^\\r\\n]+\\n%-%-CHUNK:(%d+)/(%d+)\\n(.*)$")
  if not tok or not ct then
    warn("[Luarix] Invalid chunk 0 header.")
    return
  end

  local total = tonumber(ct)
  local parts = { rest or "" }
  local failedChunk = nil
  for i = 1, total - 1 do
    local url = API .. "/api/raw?key=" .. KEY .. "&stage=chunk&chunk=" .. i .. "&token=" .. tok .. "&fp=" .. fp
    local b = _fetch(url)
    if _type(b) ~= "string" or #b < 10 then
      failedChunk = i
      break
    end
    local _, _, r = b:match("^%-%-CHUNK:(%d+)/(%d+)\\n(.*)$")
    if not r then
      failedChunk = i
      break
    end
    parts[#parts + 1] = r
  end

  if failedChunk then
    warn("[Luarix] Failed to fetch chunk " .. failedChunk)
    return
  end

  local code = table.concat(parts)
  parts = nil
  if _type(code) ~= "string" or code:sub(1, 8) ~= "--INTEG:" then
    warn("[Luarix] Payload integrity header missing.")
    return
  end

  local ok, fn, cerr = _pcall(_ls, code)
  if not ok then
    warn("[Luarix] Inner compile error: " .. _tostr(fn))
    return
  end
  if _type(fn) ~= "function" then
    warn("[Luarix] Inner compile failed: " .. _tostr(cerr))
    return
  end
  local runOk, runErr = _pcall(fn)
  if not runOk then warn("[Luarix] runtime error: " .. _tostr(runErr)) end
end

local _ok, _err = _pcall(_run)
if not _ok then
  warn("[Luarix] Loader fatal error: " .. tostring(_err))
end
`.trim();

  try {
    return luarixNG(stage1Raw, { maxSize: 2_000_000, layers: 3 });
  } catch (e) {
    return stage1Raw;
  }
}

export default async function handler(req, res) {
  const { key, stage, chunk, token, fp, nonce, t, browser } = req.query;

  const ua = req.headers['user-agent'] || '';
  const secFetchMode = (req.headers['sec-fetch-mode'] || '').toLowerCase();
  const accept = (req.headers['accept'] || '').toLowerCase();
  const host = req.headers.host || 'getluarix.vercel.app';
  const apiBase = `https://${host}`;

  if (!key) {
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    return res.status(400).send(luaError('Missing script key.'));
  }

  if (isScraper(ua)) {
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    return res.status(403).send(luaError('Blocked: automated script fetching detected.'));
  }

  const isBrowserNav =
    browser === '1' ||
    (secFetchMode === 'navigate' && accept.includes('text/html') && !stage && !chunk);

  if (isBrowserNav) {
    const html = `<!DOCTYPE html><html><head><meta charset="UTF-8"/><meta name="viewport" content="width=device-width, initial-scale=1.0"/><title>Luarix | Secure Loader</title><style>body{background:#0a0a0a;color:#fff;font-family:monospace;padding:2rem}pre{background:#1a1a1a;padding:1rem;border-radius:6px;overflow-x:auto;color:#00ff88}h1{color:#00ff88}.note{color:#888;margin-top:1.5rem;font-size:0.85rem}</style></head><body><h1>Luarix | Secure Loader</h1><p>Copy the code below and paste it in your executor:</p><pre>loadstring(game:HttpGet("${apiBase}/api/raw?key=${encodeURIComponent(key)}"))()</pre><p class="note">Protected By Luarix</p></body></html>`;
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    return res.status(200).send(html);
  }

  try {
    const supabase = await getSupabase();
    if (!supabase) {
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      return res.status(500).send(luaError('Server config missing (Supabase env vars).'));
    }

    if (!stage) {
      const meta = await getMeta(supabase, key);
      if (meta.error) {
        res.setHeader('Content-Type', 'text/plain; charset=utf-8');
        return res
          .status(meta.error === 'not found' ? 404 : 500)
          .send(luaError('Database error: ' + meta.error));
      }
      if (!meta.data) {
        res.setHeader('Content-Type', 'text/plain; charset=utf-8');
        return res.status(404).send(luaError('Script not found.'));
      }
      if (meta.data.is_disabled) {
        res.setHeader('Content-Type', 'text/plain; charset=utf-8');
        return res.status(403).send(luaError('Script is Disabled by owner (Kill Switch ON).'));
      }
      const ownerCheck = await checkOwnerPaid(supabase, meta.data.api_key);
      if (!ownerCheck.paid) {
        res.setHeader('Content-Type', 'text/plain; charset=utf-8');
        return res.status(403).send(luaError('Script owner free plan discontinued. Paid plan required.'));
      }
      if (ownerCheck.expired) {
        res.setHeader('Content-Type', 'text/plain; charset=utf-8');
        return res.status(403).send(luaError('Script owner subscription expired.'));
      }

      const loader = buildStage1(apiBase, key);
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.setHeader('Access-Control-Allow-Origin', '*');
      return res.status(200).send(loader);
    }

    if (stage === 'chunk') {
      if (!isValidFp(fp)) {
        res.setHeader('Content-Type', 'text/plain; charset=utf-8');
        return res.status(403).send(luaError('Invalid runtime fingerprint.'));
      }

      const chunkIdx = parseInt(chunk || '0', 10);
      let outToken = '';

      if (chunkIdx === 0) {
        if (!isValidNonce(nonce) || !isFreshTs(t)) {
          res.setHeader('Content-Type', 'text/plain; charset=utf-8');
          return res.status(400).send(luaError('Invalid nonce or expired timestamp.'));
        }
        const exp = Date.now() + TOKEN_TTL_MS;
        outToken = signToken(key, exp, fp, nonce);
      } else {
        if (!verifyToken(key, token, fp)) {
          res.setHeader('Content-Type', 'text/plain; charset=utf-8');
          return res.status(403).send(luaError('Invalid or expired payload token.'));
        }
      }

      const { script, code, error } = await getScriptCode(supabase, key);
      if (error || !script) {
        res.setHeader('Content-Type', 'text/plain; charset=utf-8');
        return res.status(404).send(luaError('Script not found.'));
      }
      if (script.is_disabled) {
        res.setHeader('Content-Type', 'text/plain; charset=utf-8');
        return res.status(403).send(luaError('Script is Disabled by owner (Kill Switch ON).'));
      }
      const ownerCheck = await checkOwnerPaid(supabase, script.api_key);
      if (!ownerCheck.paid) {
        res.setHeader('Content-Type', 'text/plain; charset=utf-8');
        return res.status(403).send(luaError('Script owner free plan discontinued. Paid plan required.'));
      }
      if (ownerCheck.expired) {
        res.setHeader('Content-Type', 'text/plain; charset=utf-8');
        return res.status(403).send(luaError('Script owner subscription expired.'));
      }

      if (!code || !code.trim()) {
        res.setHeader('Content-Type', 'text/plain; charset=utf-8');
        return res.status(404).send(luaError('Script code empty in DB. Re-save script in dashboard.'));
      }

      const total = Math.max(1, Math.ceil(code.length / CHUNK_SIZE));
      if (!Number.isFinite(chunkIdx) || chunkIdx < 0 || chunkIdx >= total) {
        res.setHeader('Content-Type', 'text/plain; charset=utf-8');
        return res.status(200).send('--EOF--');
      }

      const start = chunkIdx * CHUNK_SIZE;
      const piece = code.slice(start, start + CHUNK_SIZE);
      const body =
        chunkIdx === 0
          ? `--TOKEN:${outToken}\n--CHUNK:1/${total}\n${piece}`
          : `--CHUNK:${chunkIdx + 1}/${total}\n${piece}`;

      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.setHeader('Access-Control-Allow-Origin', '*');
      return res.status(200).send(body);
    }

    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    return res.status(400).send(luaError('Unknown request stage.'));
  } catch (e) {
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    return res
      .status(500)
      .send(luaError('Server exception: ' + (e && e.message ? e.message : 'unknown')));
  }
}
