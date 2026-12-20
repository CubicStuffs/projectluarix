// api/loader.js
// Yeh sirf helper hai — koi route nahi banata.
// generateLoader() call karke Lua string user ko do.

function generateLoader({ payloadId, token, apiBase }) {
  const url = `${apiBase}/api/payload?id=${encodeURIComponent(payloadId)}`;
  return `
-- hardened loader
local _rawget = rawget
local _pcall  = pcall
local _type   = type
local _tostr  = tostring
local _env    = (getfenv and getfenv()) or _G

if _env.visualizer or _env.saveinstance or _env.decompile then return end

local function _fetch(u, h)
  local ok, res = _pcall(function()
    return game:GetService("HttpService"):GetAsync(u, true, h)
  end)
  if ok and _type(res) == "string" then return res end

  local req = (syn and syn.request) or (http and http.request) or http_request or request
  if req then
    local ok2, r = _pcall(req, { Url = u, Method = "GET", Headers = h })
    if ok2 and r and r.Body then return r.Body end
  end
  return nil
end

local _body = _fetch("${url}", {
  ["X-Token"] = "${token}",
  ["X-Exec"]  = _tostr((identifyexecutor and identifyexecutor()) or "unknown"),
})

if _type(_body) ~= "string" or #_body < 32 then return end
if not _body:find("--INTEG:", 1, true) then return end

local _ls = _rawget(_G, "loadstring") or _rawget(_G, "load")
if _type(_ls) ~= "function" then return end

local _fn = _pcall(_ls, _body)
if not _fn or _type(_fn) ~= "function" then return end
_pcall(_fn)
`.trim();
}

module.exports = { generateLoader };
