// lib/obfuscator.js
import crypto from 'crypto';
import { encryptStrings } from './string_encrypt.js';
import { addIntegrityMarker } from './anti_tamper.js';
import { flatten } from './cff.js';

function rnd(bytes = 6) {
  return crypto.randomBytes(bytes).toString('hex');
}

export function luarixNG(luaSource, opts = {}) {
  if (typeof luaSource !== 'string' || luaSource.length === 0) {
    throw new Error('luaSource must be a non-empty string');
  }
  const maxSize = opts.maxSize || 210_000_000;
  if (luaSource.length > maxSize) {
    throw new Error(`Source too large (${luaSource.length} > ${maxSize})`);
  }

  const srcBytes = Array.from(new TextEncoder().encode(luaSource));
  const L = srcBytes.length;
  const seedA = crypto.randomBytes(4).readUInt32LE(0) & 0xFFFF;
  const seedB = crypto.randomBytes(4).readUInt32LE(0) & 0xFFFF;
  const seedC = crypto.randomBytes(4).readUInt32LE(0) & 0xFFFF;
  const seedD = crypto.randomBytes(4).readUInt32LE(0) & 0xFFFF;
  const seedE = crypto.randomBytes(4).readUInt32LE(0) & 0xFFFF;

  const s1 = new Uint8Array(L);
  let kA = seedA & 0xFF;
  for (let i = 0; i < L; i++) {
    kA = ((kA * 0x5B) + 0x1D + i) & 0xFF;
    s1[i] = (srcBytes[i] ^ kA) & 0xFF;
  }
  const s2 = new Uint8Array(L);
  let kB = seedB & 0xFF;
  for (let i = 0; i < L; i++) {
    kB = ((kB * 0x1F) + 0x07 + i) & 0xFF;
    s2[i] = (s1[i] + kB) & 0xFF;
  }
  const s3 = new Uint8Array(L);
  let kC = seedC & 0xFF;
  for (let i = 0; i < L; i++) {
    kC = ((kC * 0x3D) + 0x13 + (i * 7)) & 0xFF;
    s3[i] = (s2[i] ^ kC) & 0xFF;
  }
  const s4 = new Uint8Array(L);
  let kD = seedD & 0xFF;
  for (let i = 0; i < L; i++) {
    kD = ((kD * 0x2B) + 0x11 + (i * 3)) & 0xFF;
    s4[i] = ((s3[i] + kD) ^ (kD >> 1)) & 0xFF;
  }
  const s5 = new Uint8Array(L);
  let kE = seedE & 0xFF;
  for (let i = 0; i < L; i++) {
    kE = ((kE * 0x41) + 0x2F + (i * 5)) & 0xFF;
    s5[i] = (s4[i] ^ kE) & 0xFF;
  }

  // Base64 instead of hex -> ~1.33x size instead of 2x
  const b64Data = Buffer.from(s5).toString('base64');

  // Fake bait (small)
  const baitBytes = s5.subarray(0, Math.min(48, L)).map((b, i) => b ^ 0xa5 ^ ((i * 17) & 0xff));
  const baitB64 = Buffer.from(baitBytes).toString('base64');

  const CHUNK = 4000;
  const buildConcat = (data) => {
    const chunks = [];
    for (let i = 0; i < data.length; i += CHUNK) chunks.push(data.slice(i, i + CHUNK));
    const arrVar = '_' + rnd(5);
    let expr = `(function() local ${arrVar}={} `;
    for (let i = 0; i < chunks.length; i++) expr += `${arrVar}[${i + 1}]="${chunks[i]}" `;
    expr += `return table.concat(${arrVar}) end)()`;
    return expr;
  };
  const b64Expr = buildConcat(b64Data);
  const baitExpr = buildConcat(baitB64);

  const V = {
    b64: '_' + rnd(5), bait: '_' + rnd(5), L: '_' + rnd(4),
    raw: '_' + rnd(5), bytes: '_' + rnd(5), src: '_' + rnd(5),
    fn: '_' + rnd(4), err: '_' + rnd(4), ok: '_' + rnd(4), res: '_' + rnd(4),
    kA: '_' + rnd(4), kB: '_' + rnd(4), kC: '_' + rnd(4),
    kD: '_' + rnd(4), kE: '_' + rnd(4), i: '_' + rnd(3),
    v0: '_' + rnd(3), v1: '_' + rnd(3), v2: '_' + rnd(3),
    v3: '_' + rnd(3), v4: '_' + rnd(3), state: '_' + rnd(5),
    env: '_' + rnd(5), LOAD: '_' + rnd(5),
    gate: '_' + rnd(5), trap: '_' + rnd(5), path: '_' + rnd(5)
  };

  const lua = `-- Luarix NG v9.1 Base64 Fast ${rnd(8)}
local ${V.env}=(getgenv and getgenv())or(getfenv and getfenv(0))or _G
local ${V.trap}=0
for _i=1,60 do
  ${V.trap}=${V.trap}+math.sin(_i)*math.cos(_i*1.3)
  if ${V.trap}~=${V.trap} then ${V.trap}=0 break end
end
local ${V.gate}=0
for x=1,32 do
  ${V.gate}=(${V.gate}*33+x*x)%10007
end
local ${V.path}=(${V.gate}%2)==(${V.gate}%2)
if ${V.trap}>1e12 then
  local _fake=${baitExpr}
  error("trap")
end

local _ls=string.char(108,111,97,100,115,116,114,105,110,103)
local _ld=string.char(108,111,97,100)
local ${V.LOAD}=rawget(${V.env},_ls)or rawget(${V.env},_ld)or loadstring or load
if not ${V.LOAD} then warn("[Luarix] loader missing") return end
pcall(function()
  if iscclosure and not iscclosure(${V.LOAD}) then
    local alt=rawget(${V.env},_ls)or rawget(${V.env},_ld)
    if alt then ${V.LOAD}=alt end
  end
end)
if not ${V.path} then return end

local ${V.b64}=${b64Expr}
local ${V.bait}=${baitExpr}

-- Fast Base64 decode (native first, then pure Lua fallback)
local ${V.raw}
do
  local b64str = ${V.b64}
  local synCrypt = (syn and syn.crypt) or (crypt and crypt)
  if synCrypt and synCrypt.base64 and synCrypt.base64.decode then
    local okD, resD = pcall(synCrypt.base64.decode, b64str)
    if okD and type(resD) == "string" then ${V.raw} = resD end
  end
  if not ${V.raw} and base64 and base64.decode then
    local okD, resD = pcall(base64.decode, b64str)
    if okD and type(resD) == "string" then ${V.raw} = resD end
  end
  if not ${V.raw} then
    -- Pure Lua fast base64 decode
    local chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"
    local lookup = {}
    for idx = 1, #chars do lookup[string.byte(chars, idx)] = idx - 1 end
    local out = table.create and table.create(math.floor(#b64str * 3 / 4)) or {}
    local oi = 0
    local sbyte = string.byte
    local schar = string.char
    local bxor = (bit32 and bit32.bxor) or (bit and bit.bxor)
    local lshift = (bit32 and bit32.lshift) or (bit and bit.lshift) or function(a,b) return a * (2^b) end
    local rshift = (bit32 and bit32.rshift) or (bit and bit.rshift) or function(a,b) return math.floor(a / (2^b)) end
    local band = (bit32 and bit32.band) or (bit and bit.band) or function(a,b) return a % (b+1) end
    if not bxor then
      bxor = function(a,b)
        local r,p=0,1
        while a>0 or b>0 do
          local aa,bb=a%2,b%2
          if aa~=bb then r=r+p end
          a=math.floor(a/2) b=math.floor(b/2) p=p*2
        end
        return r
      end
    end
    local i = 1
    local n = #b64str
    while i <= n do
      local c1 = lookup[sbyte(b64str, i)] or 0
      local c2 = lookup[sbyte(b64str, i+1)] or 0
      local c3 = lookup[sbyte(b64str, i+2)]
      local c4 = lookup[sbyte(b64str, i+3)]
      local v1 = lshift(c1, 2) + rshift(c2, 4)
      oi = oi + 1; out[oi] = schar(v1)
      if c3 then
        local v2 = lshift(band(c2, 15), 4) + rshift(c3, 2)
        oi = oi + 1; out[oi] = schar(v2)
        if c4 then
          local v3 = lshift(band(c3, 3), 6) + c4
          oi = oi + 1; out[oi] = schar(v3)
        end
      end
      i = i + 4
    end
    ${V.raw} = table.concat(out)
  end
end

local ${V.L}=#${V.raw}
local ${V.bytes}=table.create and table.create(${V.L}) or {}
local _floor=math.floor
local _char=string.char
local _concat=table.concat
local _bxor=(bit32 and bit32.bxor) or (bit and bit.bxor)
if not _bxor then
  _bxor=function(a,b)
    local r,p=0,1
    while a>0 or b>0 do
      local aa,bb=a%2,b%2
      if aa~=bb then r=r+p end
      a=_floor(a/2) b=_floor(b/2) p=p*2
    end
    return r
  end
end
local _rshift=(bit32 and bit32.rshift) or (bit and bit.rshift) or function(a,b) return _floor(a/(2^b)) end

${V.kE}=${seedE}%256
${V.kD}=${seedD}%256
${V.kC}=${seedC}%256
${V.kB}=${seedB}%256
${V.kA}=${seedA}%256

for ${V.i}=1, ${V.L} do
  local hb = string.byte(${V.raw}, ${V.i})
  ${V.kE}=(${V.kE}*0x41+0x2F+((${V.i}-1)*5))%256
  ${V.v4}=_bxor(hb,${V.kE})
  ${V.kD}=(${V.kD}*0x2B+0x11+((${V.i}-1)*3))%256
  ${V.v3}=_bxor(${V.v4},_rshift(${V.kD},1))
  ${V.v3}=(${V.v3}-${V.kD})%256
  ${V.kC}=(${V.kC}*0x3D+0x13+((${V.i}-1)*7))%256
  ${V.v2}=_bxor(${V.v3},${V.kC})
  ${V.kB}=(${V.kB}*0x1F+0x07+(${V.i}-1))%256
  ${V.v1}=(${V.v2}-${V.kB})%256
  ${V.kA}=(${V.kA}*0x5B+0x1D+(${V.i}-1))%256
  ${V.v0}=_bxor(${V.v1},${V.kA})
  ${V.bytes}[${V.i}]=_char(${V.v0})
end

${V.b64}=nil
${V.raw}=nil
${V.bait}=nil

local ${V.src}=_concat(${V.bytes})
for i=1,#${V.bytes} do ${V.bytes}[i]=nil end
${V.bytes}=nil

local ${V.ok},${V.fn}=pcall(${V.LOAD}, ${V.src})
${V.src}=nil
if not ${V.ok} then
  warn("[Luarix] Inner compile failed: "..tostring(${V.fn}))
  return
end
if type(${V.fn}) ~= "function" then
  warn("[Luarix] Inner compile not a function")
  return
end
local ${V.ok},${V.res}=pcall(${V.fn})
if not ${V.ok} then
  warn("[Luarix] Runtime error: "..tostring(${V.res}))
end
`.trim();

  return lua;
}

export function obfuscate(luaSource, opts = {}) {
  let code = luaSource;

  // Bade scripts (>80KB) ke liye string-encrypt aur CFF skip karo
  // (luarixNG pehle hi poori source ko encrypt karta hai; extra layers sirf bloat/slow karte hain)
  const isLarge = luaSource.length > 80_000;

  if (!isLarge) {
    if (opts.cff !== false) { try { code = flatten(code); } catch {} }
    if (opts.strings !== false) { try { code = encryptStrings(code); } catch {} }
  }

  code = luarixNG(code, opts);
  code = addIntegrityMarker(code);
  return code;
}
