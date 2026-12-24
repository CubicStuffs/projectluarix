// lib/obfuscator.js
import crypto from 'crypto';

function rnd(b = 6) {
  return crypto.randomBytes(b).toString('hex');
}

function addIntegrityMarker(luaCode) {
  const hash = crypto.createHash('sha256').update(luaCode).digest('hex');
  return `--INTEG:${hash}\n` + luaCode;
}

export function luarixNG(src, opts = {}) {
  if (typeof src !== 'string' || !src.length) {
    throw new Error('luaSource must be a non-empty string');
  }
  const maxSize = opts.maxSize || 210000000;
  if (src.length > maxSize) {
    throw new Error(`Source too large (${src.length} > ${maxSize})`);
  }

  const bytes = Array.from(new TextEncoder().encode(src));
  const L = bytes.length;
  // Bade scripts (>300KB) ke liye 2 layers, normal ke liye 3 layers
  const layers = opts.layers || (L > 300000 ? 2 : 3);

  const sA = crypto.randomBytes(4).readUInt32LE(0) & 0xFFFF;
  const sB = crypto.randomBytes(4).readUInt32LE(0) & 0xFFFF;
  const sC = crypto.randomBytes(4).readUInt32LE(0) & 0xFFFF;

  // Layer A: XOR
  const a = new Uint8Array(L);
  let kA = sA & 255;
  for (let i = 0; i < L; i++) {
    kA = (kA * 0x5B + 0x1D + i) & 255;
    a[i] = (bytes[i] ^ kA) & 255;
  }

  // Layer B: Add
  const b = new Uint8Array(L);
  let kB = sB & 255;
  for (let i = 0; i < L; i++) {
    kB = (kB * 0x1F + 0x07 + i) & 255;
    b[i] = (a[i] + kB) & 255;
  }

  // Layer C: XOR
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
  const baitBuf = fin
    .subarray(0, Math.min(32, L))
    .map((v, i) => v ^ 0xA5 ^ ((i * 17) & 255));
  const bait = Buffer.from(baitBuf).toString('base64');

  // Pack Base64 into chunks (8000 chars per chunk)
  const CH = 8000;
  const pack = (d) => {
    const parts = [];
    for (let i = 0; i < d.length; i += CH) parts.push(d.slice(i, i + CH));
    return `table.concat({${parts.map(s => JSON.stringify(s)).join(',')}})`;
  };
  const b64E = pack(b64);
  const baitE = pack(bait);

  const V = {
    b64: '_' + rnd(5), bait: '_' + rnd(5), raw: '_' + rnd(5),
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
  local v = _hb and buffer.readu8(_rbuf, ${V.i}-1) or _sbyte(${V.raw},${V.i})
  ${V.kC}=(${V.kC}*0x3D+0x13+(${V.i}-1)*7)%256
  v=_bxor(v,${V.kC})
  ${V.kB}=(${V.kB}*0x1F+0x07+(${V.i}-1))%256
  v=(v-${V.kB})%256
  ${V.kA}=(${V.kA}*0x5B+0x1D+(${V.i}-1))%256
  v=_bxor(v,${V.kA})
  if _hb then buffer.writeu8(_obuf, ${V.i}-1, v) else ${V.tb}[${V.i}]=_char(v) end
end`;
  } else {
    dec = `local ${V.kB}=${sB}%256
local ${V.kA}=${sA}%256
for ${V.i}=1,${L} do
  local v = _hb and buffer.readu8(_rbuf, ${V.i}-1) or _sbyte(${V.raw},${V.i})
  ${V.kB}=(${V.kB}*0x1F+0x07+(${V.i}-1))%256
  v=(v-${V.kB})%256
  ${V.kA}=(${V.kA}*0x5B+0x1D+(${V.i}-1))%256
  v=_bxor(v,${V.kA})
  if _hb then buffer.writeu8(_obuf, ${V.i}-1, v) else ${V.tb}[${V.i}]=_char(v) end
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

local _sbyte=string.byte
local _char=string.char
local _concat=table.concat
local _floor=math.floor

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

local _hb = (buffer and buffer.create and buffer.writeu8 and buffer.readu8 and buffer.tostring and buffer.fromstring) ~= nil

local ${V.raw}
local _rbuf = nil
local _obuf = nil
local ${V.tb} = nil

do
  local b64str=${V.b64}
  if _hb then
    local sc=(syn and syn.crypt) or (crypt and crypt)
    if sc and sc.base64 and sc.base64.decode then
      local ok,res=pcall(sc.base64.decode,b64str)
      if ok and type(res)=="string" and #res==${L} then
        _rbuf = buffer.fromstring(res)
      end
    end
    if not _rbuf and base64 and base64.decode then
      local ok,res=pcall(base64.decode,b64str)
      if ok and type(res)=="string" and #res==${L} then
        _rbuf = buffer.fromstring(res)
      end
    end
    if not _rbuf then
      local chars="ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"
      local lk={}
      for idx=1,64 do lk[_sbyte(chars,idx)]=idx-1 end
      local rb=buffer.create(${L})
      local n=#b64str
      local oi=0
      local i=1
      while i<=n and oi<${L} do
        local c1=lk[_sbyte(b64str,i)]
        local c2=lk[_sbyte(b64str,i+1)]
        if not c1 or not c2 then break end
        local c3=lk[_sbyte(b64str,i+2)]
        local c4=lk[_sbyte(b64str,i+3)]
        if oi<${L} then buffer.writeu8(rb,oi, c1*4+_floor(c2/16)); oi=oi+1 end
        if c3 and oi<${L} then buffer.writeu8(rb,oi, (c2%16)*16+_floor(c3/4)); oi=oi+1 end
        if c4 and oi<${L} then buffer.writeu8(rb,oi, (c3%4)*64+c4); oi=oi+1 end
        i=i+4
      end
      _rbuf = rb
    end
    _obuf = buffer.create(${L})
  else
    local sc=(syn and syn.crypt) or (crypt and crypt)
    if sc and sc.base64 and sc.base64.decode then
      local ok,res=pcall(sc.base64.decode,b64str)
      if ok and type(res)=="string" and #res==${L} then ${V.raw}=res end
    end
    if not ${V.raw} and base64 and base64.decode then
      local ok,res=pcall(base64.decode,b64str)
      if ok and type(res)=="string" and #res==${L} then ${V.raw}=res end
    end
    if not ${V.raw} then
      local chars="ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"
      local lk={}
      for idx=1,64 do lk[_sbyte(chars,idx)]=idx-1 end
      local n=#b64str
      local out=(table.create and table.create(${L})) or {}
      local oi=0
      local i=1
      while i<=n and oi<${L} do
        local c1=lk[_sbyte(b64str,i)]
        local c2=lk[_sbyte(b64str,i+1)]
        if not c1 or not c2 then break end
        local c3=lk[_sbyte(b64str,i+2)]
        local c4=lk[_sbyte(b64str,i+3)]
        if oi<${L} then oi=oi+1; out[oi]=_char(c1*4+_floor(c2/16)) end
        if c3 and oi<${L} then oi=oi+1; out[oi]=_char((c2%16)*16+_floor(c3/4)) end
        if c4 and oi<${L} then oi=oi+1; out[oi]=_char((c3%4)*64+c4) end
        i=i+4
      end
      ${V.raw}=_concat(out)
    end
    ${V.tb}=(table.create and table.create(${L})) or {}
  end
end

${dec}

${V.b64}=nil
${V.raw}=nil
${V.bait}=nil
_rbuf=nil

local ${V.src}=_hb and buffer.tostring(_obuf, 0, ${L}) or _concat(${V.tb})
_obuf=nil
${V.tb}=nil

local ${V.ok},${V.fn},${V.err}=pcall(${V.LOAD},${V.src})
${V.src}=nil
if not ${V.ok} then
  warn("[Luarix] Inner compile error: "..tostring(${V.fn}))
  return
end
if type(${V.fn})~="function" then
  warn("[Luarix] Inner compile failed: "..tostring(${V.err}))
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
  // string_encrypt aur CFF completely disabled taaki Lua comments/strings aur register limit na toote
  const code = luarixNG(luaSource, opts);
  return addIntegrityMarker(code);
}
