// api/loader.js

function generateLoader({ payloadId, token, apiBase }) {
  const url = `${apiBase}/api/payload?id=${encodeURIComponent(payloadId)}`;
  return `
-- hardened loader
local _rawget = rawget
local _pcall  = pcall
local _type   = type
local _tostr  = tostring
local _env    = (getfenv and getfenv()) or _G

-- Abort if known dumper hooks present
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

local _fn, _err = _pcall(_ls, _body)
if not _fn or _type(_fn) ~= "function" then return end
_pcall(_fn)
`.trim();
}

// ---- Framework helpers ----

// Express handler factory: pass your db ({ get, set }) and API base URL
function createExpressHandler(db, apiBase) {
  return (req, res) => {
    const id = req.query && req.query.id;
    if (!id) return res.status(400).type('text/plain').send('missing id');

    const record = db.get(id);
    if (!record) return res.status(404).type('text/plain').send('not found');
    if (Date.now() > record.expires) {
      db.del && db.del(id);
      return res.status(410).type('text/plain').send('expired');
    }
    if (!record.token) return res.status(403).type('text/plain').send('used');

    // One-time token: null it out immediately
    const token = record.token;
    record.token = null;
    db.set(id, record);

    res.type('text/plain').send(
      generateLoader({ payloadId: id, token, apiBase })
    );
  };
}

// Next.js Pages API handler
function createNextHandler(db, apiBase) {
  return async (req, res) => {
    const id = req.query && req.query.id;
    if (!id) { res.statusCode = 400; return res.end('missing id'); }

    const record = db.get(id);
    if (!record) { res.statusCode = 404; return res.end('not found'); }
    if (Date.now() > record.expires) {
      db.del && db.del(id);
      res.statusCode = 410; return res.end('expired');
    }
    if (!record.token) { res.statusCode = 403; return res.end('used'); }

    const token = record.token;
    record.token = null;
    db.set(id, record);

    res.setHeader('Content-Type', 'text/plain');
    res.end(generateLoader({ payloadId: id, token, apiBase }));
  };
}

module.exports = { generateLoader, createExpressHandler, createNextHandler };
