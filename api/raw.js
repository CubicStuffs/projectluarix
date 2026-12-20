// api/raw.js
import crypto from 'crypto';
import { createClient } from '@supabase/supabase-js';
import { generateLoader } from './loader.js';

const SECRET = process.env.LUARIX_SECRET || process.env.SUPABASE_SERVICE_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || 'luarix_fallback_secret';

function signToken(key, expiresAt) {
  const data = `${key}.${expiresAt}`;
  const sig = crypto.createHmac('sha256', SECRET).update(data).digest('hex');
  return `${expiresAt}.${sig}`;
}

function verifyToken(key, token) {
  if (!token) return false;
  const parts = token.split('.');
  if (parts.length !== 2) return false;
  const expiresAt = parseInt(parts[0], 10);
  const sig = parts[1];
  if (!expiresAt || Date.now() > expiresAt) return false;
  const expected = crypto.createHmac('sha256', SECRET).update(`${key}.${expiresAt}`).digest('hex');
  return sig === expected;
}

export default async function handler(req, res) {
  const { key, payload, token } = req.query;
  if (!key) return res.status(400).type('text/plain').send('-- Error: Missing script key.');

  const ua = req.headers['user-agent'] || '';
  const isRoblox = ua.includes('Roblox') || ua.includes('WinInet') || req.query.payload === '1';
  const host = req.headers.host || 'getluarix.vercel.app';
  const apiBase = `https://${host}`;

  // Browser landing page
  if (!isRoblox) {
    const html = `<!DOCTYPE html><html><head><title>Luarix | Secure Loader</title>
<style>body{background:#0a0a0a;color:#fff;font-family:monospace;padding:2rem}
pre{background:#1a1a1a;padding:1rem;border-radius:6px;overflow-x:auto}
h1{color:#00ff88}.note{color:#888;margin-top:1.5rem}</style></head>
<body><h1>Luarix | Secure Loader</h1>
<p>Copy the code below and paste it in your executor:</p>
<pre>script_key="YOUR_KEY_HERE"; loadstring(game:HttpGet("${apiBase}/api/raw?key=${key}"))()</pre>
<p class="note">Protected By Luarix</p></body></html>`;
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    return res.status(200).send(html);
  }

  try {
    const supabaseUrl = process.env.SUPABASE_URL;
    const supabaseKey = process.env.SUPABASE_SERVICE_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_ANON_KEY;
    if (!supabaseUrl || !supabaseKey) return res.status(500).type('text/plain').send('-- Error: Server config missing.');

    const supabase = createClient(supabaseUrl, supabaseKey);

    // Payload delivery (second step, verified via HMAC)
    if (payload === '1') {
      if (!verifyToken(key, token)) {
        return res.status(403).type('text/plain').send('-- Error: Invalid or expired token.');
      }
      const { data: script, error } = await supabase.from('scripts').select('*').eq('id', key).single();
      if (error || !script) return res.status(404).type('text/plain').send('-- Error: Script not found.');
      if (script.is_disabled) return res.status(403).type('text/plain').send('-- Error: Script Disabled by owner.');

      const code = script.lua_code || script.obfuscated_code || script.code || '';
      if (!code) return res.status(404).type('text/plain').send('-- Error: Script empty.');

      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      return res.status(200).send(code);
    }

    // Step 1: Validate script exists & not disabled, generate signed token
    const { data: script, error } = await supabase.from('scripts').select('*').eq('id', key).single();
    if (error || !script) return res.status(404).type('text/plain').send('-- Error: Script not found.');
    if (script.is_disabled) return res.status(403).type('text/plain').send('-- Error: Script Disabled by owner.');

    const expiresAt = Date.now() + 60 * 1000; // 60 seconds validity
    const signedToken = signToken(key, expiresAt);
    const loader = generateLoader({ payloadId: key, token: signedToken, apiBase });

    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    return res.status(200).send(loader);
  } catch (e) {
    return res.status(500).type('text/plain').send('-- Error fetching script.');
  }
}
