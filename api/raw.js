// api/raw.js — PART 1/2
import crypto from 'crypto';
import { createClient } from '@supabase/supabase-js';

const SECRET =
  process.env.LUARIX_SECRET ||
  process.env.SUPABASE_SERVICE_KEY ||
  process.env.SUPABASE_SERVICE_ROLE_KEY ||
  process.env.SUPABASE_ANON_KEY ||
  'luarix_fallback_secret_key';

const CHUNK_SIZE = 850000;
const TOKEN_TTL_MS = 300000;

const SCRAPER_UA =
  /(discord|synct?rypt|devirtual|luraph|curl\/|wget\/|python|aiohttp|httpx|requests\/|urllib|node-fetch|node\.js|undici|axios|postman|insomnia|go-http-client|libwww|scrapy|headless|phantom|selenium|puppeteer|playwright)/i;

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
    return crypto.timingSafeEqual(Buffer.from(sig, 'hex'), Buffer.from(expected, 'hex'));
  } catch {
    return sig === expected;
  }
}

function luaError(msg) {
  return `-- Error\nwarn(${JSON.stringify('[Luarix] ' + msg)})\nreturn`;
}

// Lightweight string obfuscation (fast, hides URLs/keys from static scanners)
function luaObf(str, k = 0x5A) {
  const bytes = [...Buffer.from(String(str), 'utf8')].map(
    (v, i) => v ^ k ^ ((i * 7) & 0xFF)
  );
  return `_d({${bytes.join(',')}},${k})`;
}

function isScraper(ua) {
  return SCRAPER_UA.test((ua || '').toLowerCase());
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

// Fast DB fetch (avoids select('*') pulling 2MB when only lua_code needed)
async function fetchScript(supabase, key) {
  const { data, error } = await supabase
    .from('scripts')
    .select('*')
    .eq('id', key)
    .maybeSingle();

  if (error || !data) return { script: null, code: '' };

  const code =
    data.lua_code ||
    data.obfuscated_code ||
    data.code ||
    data.source_code ||
    '';

  return { script: data, code };
}

  res = await supabase
    .from('scripts')
    .select('is_disabled, obfuscated_code')
    .eq('id', key)
    .maybeSingle();
  if (!res.error && res.data && res.data.obfuscated_code) {
    return { script: res.data, code: res.data.obfuscated_code };
  }

  res = await supabase
    .from('scripts')
    .select('is_disabled, code')
    .eq('id', key)
    .maybeSingle();
  if (!res.error && res.data && res.data.code) {
    return { script: res.data, code: res.data.code };
  }

  res = await supabase.from('scripts').select('*').eq('id', key).maybeSingle();
  if (res.error || !res.data) return { script: null, code: '' };
  const s = res.data;
  const code = s.lua_code || s.obfuscated_code || s.code || s.source_code || '';
  return { script: s, code };
}

function buildStage1(apiBase, key) {
  return `-- Luarix Stage 1 (Mobile Fixed)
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
  -- 1) Live Roblox check (offline sandbox block, par mobile-safe)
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

  local function _fetch(url)
    if game and game.HttpGet then
      local ok, res = _pcall(function() return game:HttpGet(url) end)
      if ok and _type(res) == "string" and #res > 0 then return res end
    end
    local req = (syn and syn.request) or (http and http.request) or http_request or request
    if req then
      local ok, r = _pcall(req, { Url = url, Method = "GET" })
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

  local tok = body:match("^%-%-TOKEN:([^\\n]+)")
  local _, ct, rest = body:match("^%-%-TOKEN:[^\\n]+\\n%-%-CHUNK:(%d+)/(%d+)\\n(.*)$")
  if not tok or not ct then
    warn("[Luarix] Invalid chunk 0 header.")
    return
  end

  local total = tonumber(ct)
  local parts = { rest or "" }
  for i = 1, total - 1 do
    local url = API .. "/api/raw?key=" .. KEY .. "&stage=chunk&chunk=" .. i .. "&token=" .. tok .. "&fp=" .. fp
    local b = _fetch(url)
    if _type(b) ~= "string" or #b < 10 then
      warn("[Luarix] Failed to fetch chunk " .. i)
      break
    end
    local _, _, r = b:match("^%-%-CHUNK:(%d+)/(%d+)\\n(.*)$")
    if r then parts[#parts + 1] = r end
  end

  local code = table.concat(parts)
  parts = nil
  if _type(code) ~= "string" or code:sub(1, 8) ~= "--INTEG:" then
    warn("[Luarix] Payload integrity header missing.")
    return
  end

  local ok, fn = _pcall(_ls, code)
  if not ok or _type(fn) ~= "function" then
    warn("[Luarix] compile failed: " .. _tostr(fn))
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
}

// api/raw.js — PART 2/2 (Part 1 ke neeche paste karo)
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

  // Scraper / Discord bot / Deobfuscator UA block
  if (isScraper(ua)) {
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    return res.status(403).send(luaError('Blocked: automated script fetching detected.'));
  }

  // Browser landing page
  const isBrowserNav =
    browser === '1' ||
    (secFetchMode === 'navigate' && accept.includes('text/html') && !stage && !chunk);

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

    // ===== No stage: return lightweight Stage 1 Loader directly =====
    if (!stage) {
      // Quick existence check without pulling full code
      const { data: meta, error } = await supabase
        .from('scripts')
        .select('is_disabled')
        .eq('id', key)
        .maybeSingle();

      if (error) {
        res.setHeader('Content-Type', 'text/plain; charset=utf-8');
        return res.status(500).send(luaError('Database error: ' + (error.message || 'unknown')));
      }
      if (!meta) {
        res.setHeader('Content-Type', 'text/plain; charset=utf-8');
        return res.status(404).send(luaError('Script not found.'));
      }
      if (meta.is_disabled) {
        res.setHeader('Content-Type', 'text/plain; charset=utf-8');
        return res.status(403).send(luaError('Script is Disabled by owner (Kill Switch ON).'));
      }

      const loader = buildStage1(apiBase, key);
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.setHeader('Access-Control-Allow-Origin', '*');
      return res.status(200).send(loader);
    }

    // ===== Chunk stage =====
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

      const { script, code } = await fetchScript(supabase, key);
      if (!script) {
        res.setHeader('Content-Type', 'text/plain; charset=utf-8');
        return res.status(404).send(luaError('Script not found.'));
      }
      if (script.is_disabled) {
        res.setHeader('Content-Type', 'text/plain; charset=utf-8');
        return res.status(403).send(luaError('Script is Disabled by owner (Kill Switch ON).'));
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
    return res.status(500).send(luaError('Server exception: ' + (e && e.message ? e.message : 'unknown')));
  }
}
