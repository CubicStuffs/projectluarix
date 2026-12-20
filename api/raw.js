// api/raw.js — Luarix hardened loader
import crypto from 'crypto';

export default async function handler(req, res) {
  const { key } = req.query;
  if (!key) return res.status(400).type('text/plain').send('-- Error: Missing script key.');

  const userAgent = req.headers['user-agent'] || '';
  const isRoblox = userAgent.includes('Roblox') || userAgent.includes('WinInet');
  const host = req.headers.host || 'luarix.vercel.app';
  const apiBase = `https://${host}`;

  // ============ Browser landing page ============
  if (!isRoblox) {
    const html = `<!DOCTYPE html>
<html>
<head>
  <title>Luarix | Secure Loader</title>
  <style>
    body { background:#0a0a0a; color:#fff; font-family:monospace; padding:2rem; }
    pre { background:#1a1a1a; padding:1rem; border-radius:6px; overflow-x:auto; }
    h1 { color:#00ff88; }
    p.note { color:#888; margin-top:1.5rem; }
  </style>
</head>
<body>
  <h1>Luarix | Secure Loader</h1>
  <p>Copy the code below and paste it in your executor:</p>
  <pre>loadstring(game:HttpGet("${apiBase}/api/raw?key=${key}"))()</pre>
  <p class="note">Protected By Luarix</p>
</body>
</html>`;
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    return res.status(200).send(html);
  }

  // ============ Roblox executor path ============
  try {
    // Fetch the obfuscated payload from pastes.dev
    const response = await fetch(`https://api.pastes.dev/${key}`);
    if (!response.ok) {
      return res.status(404).type('text/plain').send('-- Error: Script not found.');
    }
    const scriptText = await response.text();

    // Sanity check
    if (!scriptText || scriptText.length < 32) {
      return res.status(500).type('text/plain').send('-- Error: Payload too small.');
    }

    // Generate one-time token
    const token = crypto.randomBytes(16).toString('hex');

    // Store payload + token in memory
    // NOTE: Vercel serverless me Map persist nahi hota between cold starts.
    // Production ke liye Vercel KV / Upstash Redis / Supabase use karo.
    const store = globalThis.__luarixPayloads || (globalThis.__luarixPayloads = new Map());
    store.set(key, {
      payload: scriptText,
      token,
      expires: Date.now() + 60 * 1000, // 60 seconds
    });

    // Build hardened loader Lua
    const payloadUrl = `${apiBase}/api/payload?id=${encodeURIComponent(key)}`;
    const loader = `
-- Luarix hardened loader
local _rawget = rawget
local _pcall  = pcall
local _type   = type
local _tostr  = tostring
local _env    = (getfenv and getfenv()) or _G

-- Anti-dumper env check
if _env.visualizer or _env.saveinstance or _env.decompile or _env.dumpstring then
  return
end

-- Fetch helper: HttpService first, then exploit request fallback
local function _fetch(url, headers)
  local ok, res = _pcall(function()
    return game:GetService("HttpService"):GetAsync(url, true, headers)
  end)
  if ok and _type(res) == "string" then return res end
  local req = (syn and syn.request) or (http and http.request) or http_request or request
  if req then
    local ok2, r = _pcall(req, { Url = url, Method = "GET", Headers = headers })
    if ok2 and r and r.Body then return r.Body end
  end
  return nil
end

local _body = _fetch("${payloadUrl}", {
  ["X-Token"] = "${token}",
  ["X-Exec"]  = _tostr((identifyexecutor and identifyexecutor()) or "unknown"),
})

-- Payload sanity
if _type(_body) ~= "string" or #_body < 32 then return end
if not _body:find("--INTEG:", 1, true) then return end

-- Raw loadstring (bypass hooks)
local _ls = _rawget(_G, "loadstring") or _rawget(_G, "load")
if _type(_ls) ~= "function" then return end

local _fn = _pcall(_ls, _body)
if not _fn or _type(_fn) ~= "function" then return end
_pcall(_fn)
`.trim();

    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('Access-Control-Allow-Origin', '*');
    return res.status(200).send(loader);
  } catch (error) {
    return res.status(500).type('text/plain').send('-- Error fetching script.');
  }
}
