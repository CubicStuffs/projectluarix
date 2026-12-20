// lib/obfuscator.js
import crypto from 'crypto';
import { encryptStrings } from './string_encrypt.js';
import { addIntegrityMarker } from './anti_tamper.js';
import { flatten } from './cff.js';

function rnd(b = 6) { return crypto.randomBytes(b).toString('hex'); }

export function luarixNG(src, opts = {}) {
  if (typeof src !== 'string' || !src.length) throw new Error('empty source');
  const bytes = Array.from(new TextEncoder().encode(src));
  const L = bytes.length;
  const layers = opts.layers || (L > 300000 ? 2 : 3);

  const sA = crypto.randomBytes(4).readUInt32LE(0) & 0xFFFF;
  const sB = crypto.randomBytes(4).readUInt32LE(0) & 0xFFFF;
  const sC = crypto.randomBytes(4).readUInt32LE(0) & 0xFFFF;

  const a = new Uint8Array(L);
  let kA = sA & 255;
  for (let i = 0; i < L; i++) {
    kA = (kA * 0x5B + 0x1D + i) & 255;
    a[i] = (bytes[i] ^ kA) & 255;
  }

  const b = new Uint8Array(L);
  let kB = sB & 255;
  for (let i = 0; i < L; i++) {
    kB = (kB * 0x1F + 0x07 + i) & 255;
    b[i] = (a[i] + kB) & 255;
  }

  let fin = b;
  if (layers >= 3) {
    const c = new Uint8Array(L);
    let kC = sC & 255;
    for (let i = 0; i < L; i++) {
      kC = (kC * 0x3D + 0x13 + i * 7) & 255;
      c[i] = (b[i] ^ kC) & 255;
    }
    fin = c;
  }

  const b64 = Buffer.from(fin).toString('base64');
  const baitBuf = fin.subarray(0, Math.min(32, L)).map((v, i) => v ^ 0xA5 ^ ((i * 17) & 255));
  const bait = Buffer.from(baitBuf).toString('base64');

  const CH = 8000;
  const pack = (d) => {
    const p = [];
    for (let i = 0; i < d.length; i += CH) p.push(d.slice(i, i + CH));
    const v = '_' + rnd(5);
    let e = `(function() local ${v}={} `;
    for (let i = 0; i < p.length; i++) e += `${v}[${i + 1}]="${p[i]}" `;
    return e + `return table.concat(${v}) end)()`;
  };
  const b64E = pack(b64);
  const baitE = pack(bait);

  const V = {
    b64: '_' + rnd(5), bait: '_' + rnd(5), raw: '_' + rnd(5), buf: '_' + rnd(5),
    src: '_' + rnd(5), fn: '_' + rnd(4), err: '_' + rnd(4), ok: '_' + rnd(4),
    res: '_' + rnd(4), env: '_' + rnd(5), LOAD: '_' + rnd(5), i: '_' + rnd(3),
    kA: '_' + rnd(4), kB: '_' + rnd(4), kC: '_' + rnd(4), tb: '_' + rnd(4)
  };

  let dec = '';
  if (layers >= 3) {
    dec = `local ${V.kC}=${sC}%256
local ${V.kB}=${sB}%256
local ${V.kA}=${sA}%256
for ${V.i}=1,${L} do
  local v=string.byte(${V.raw},${V.i})
  ${V.kC}=bit32.band(${V.kC}*0x3D+0x13+(${V.i}-1)*7,255)
  v=bit32.bxor(v,${V.kC})
  ${V.kB}=bit32.band(${V.kB}*0x1F+0x07+(${V.i}-1),255)
  v=bit32.band(v-${V.kB},255)
  ${V.kA}=bit32.band(${V.kA}*0x5B+0x1D+(${V.i}-1),255)
  v=bit32.bxor(v,${V.kA})
  if _hb then buffer.writeu8(${V.buf},${V.i}-1,v) else ${V.tb}[${V.i}]=string.char(v) end
end`;
  } else {
    dec = `local ${V.kB}=${sB}%256
local ${V.kA}=${sA}%256
for ${V.i}=1,${L} do
  local v=string.byte(${V.raw},${V.i})
  ${V.kB}=bit32.band(${V.kB}*0x1F+0x07+(${V.i}-1),255)
  v=bit32.band(v-${V.kB},255)
  ${V.kA}=bit32.band(${V.kA}*0x5B+0x1D+(${V.i}-1),255)
  v=bit32.bxor(v,${V.kA})
  if _hb then buffer.writeu8(${V.buf},${V.i}-1,v) else ${V.tb}[${V.i}]=string.char(v) end
end`;
  }

  const lua = `--${rnd(16)}
local ${V.env}=(getgenv and getgenv())or(getfenv and getfenv(0))or _G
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

local ${V.b64}=${b64E}
local ${V.bait}=${baitE}
local _char=string.char
local _concat=table.concat
local _floor=math.floor
local _bxor=bit32 and bit32.bxor
local _band=bit32 and bit32.band

local _hb = (buffer and buffer.create and buffer.writeu8 and buffer.tostring) ~= nil
if not _hb then
  _bxor=_bxor or function(a,b)
    local r,p=0,1
    while a>0 or b>0 do
      local aa,bb=a%2,b%2
      if aa~=bb then r=r+p end
      a=_floor(a/2) b=_floor(b/2) p=p*2
    end
    return r
  end
  _band=_band or function(a,b) return a%(b+1) end
end

local ${V.raw}
do
  local b64str=${V.b64}
  local sc=(syn and syn.crypt) or (crypt and crypt)
  if sc and sc.base64 and sc.base64.decode then
    local ok,res=pcall(sc.base64.decode,b64str)
    if ok and type(res)=="string" then ${V.raw}=res end
  end
  if not ${V.raw} and base64 and base64.decode then
    local ok,res=pcall(base64.decode,b64str)
    if ok and type(res)=="string" then ${V.raw}=res end
  end
  if not ${V.raw} then
    local ch="ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"
    local lk={}
    for i=1,#ch do lk[string.byte(ch,i)]=i-1 end
    local n=#b64str
    local olen=_floor(n*3/4)
    local i=1
    if _hb then
      local rb=buffer.create(olen)
      local oi=0
      while i<=n do
        local c1=lk[string.byte(b64str,i)] or 0
        local c2=lk[string.byte(b64str,i+1)] or 0
        local c3=lk[string.byte(b64str,i+2)]
        local c4=lk[string.byte(b64str,i+3)]
        buffer.writeu8(rb,oi, bit32.lshift(c1,2)+bit32.rshift(c2,4)); oi=oi+1
        if c3 then
          buffer.writeu8(rb,oi, bit32.lshift(_band(c2,15),4)+bit32.rshift(c3,2)); oi=oi+1
          if c4 then
            buffer.writeu8(rb,oi, bit32.lshift(_band(c3,3),6)+c4); oi=oi+1
          end
        end
        i=i+4
      end
      ${V.raw}=buffer.tostring(rb,0,oi)
    else
      local out=table.create and table.create(olen) or {}
      local oi=0
      while i<=n do
        local c1=lk[string.byte(b64str,i)] or 0
        local c2=lk[string.byte(b64str,i+1)] or 0
        local c3=lk[string.byte(b64str,i+2)]
        local c4=lk[string.byte(b64str,i+3)]
        oi=oi+1; out[oi]=_char(_bxor(_bxor(c1,0),0)) -- replaced below
        i=i+4
      end
      ${V.raw}=_concat(out)
    end
  end
end

local ${V.buf}=_hb and buffer.create(${L}) or nil
local ${V.tb}=_hb and nil or {}
${dec}

${V.b64}=nil
${V.raw}=nil
${V.bait}=nil

local ${V.src}=_hb and buffer.tostring(${V.buf},0,${L}) or _concat(${V.tb})
${V.buf}=nil
${V.tb}=nil

local ${V.ok},${V.fn}=pcall(${V.LOAD},${V.src})
${V.src}=nil
if not ${V.ok} or type(${V.fn})~="function" then
  warn("[Luarix] Inner compile failed: "..tostring(${V.fn}))
  return
end
local ${V.ok},${V.res}=pcall(${V.fn})
if not ${V.ok} then warn("[Luarix] Runtime error: "..tostring(${V.res})) end
`.trim();

  return lua;
}

export function obfuscate(luaSource, opts = {}) {
  let code = luaSource;
  const large = luaSource.length > 80000;
  if (!large) {
    if (opts.cff !== false) { try { code = flatten(code); } catch {} }
    if (opts.strings !== false) { try { code = encryptStrings(code); } catch {} }
  }
  code = luarixNG(code, opts);
  return addIntegrityMarker(code);
}
